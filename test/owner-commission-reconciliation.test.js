import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server = await readFile(new URL('../src/server.js', import.meta.url), 'utf8');
const adminHtml = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
const adminJs = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
const start = server.indexOf("app.get('/api/v1/admin/finance/owner-commission-reconciliation'");
const end = server.indexOf("app.get('/api/v1/admin/payouts'", start);
const routes = server.slice(start, end);
const preview = routes.slice(0, routes.indexOf("app.post('/api/v1/admin/finance/owner-commission-reconciliation'"));
const reconcile = routes.slice(routes.indexOf("app.post('/api/v1/admin/finance/owner-commission-reconciliation'"));

test('historical commission preview is admin-only and reports owner cardinality and per-currency balances', () => {
  assert.match(preview, /req\.user\.role!=='admin'/);
  assert.match(preview, /SELECT id FROM admin_users WHERE role='owner' ORDER BY id/);
  assert.match(preview, /SELECT id,currency,normal_balance FROM marketplace_billing_accounts WHERE account_type='platform_revenue'/);
  assert.match(preview, /platformRevenueBalanceMinor/);
  assert.match(preview, /ownerPayableBalanceMinor/);
  assert.match(preview, /requiresExactlyOneOwner:true/);
});

test('historical commission reconciliation requires explicit confirmation and a UUID idempotency key', () => {
  assert.match(reconcile, /req\.user\.role!=='admin'/);
  assert.match(reconcile, /required:\['confirm'\]/);
  assert.match(reconcile, /confirm:\{type:'boolean',const:true\}/);
  assert.match(reconcile, /req\.headers\['idempotency-key'\]/);
  assert.match(reconcile, /valid UUID Idempotency-Key header is required/);
});

test('reconciliation refuses zero or multiple owners and replays a completed batch safely', () => {
  assert.match(reconcile, /SELECT id FROM admin_users WHERE role='owner' ORDER BY id FOR UPDATE/);
  assert.match(reconcile, /owners\.length!==1/);
  assert.match(reconcile, /Exactly one owner account is required for commission reconciliation/);
  assert.match(reconcile, /idempotency_key LIKE \$1/);
  assert.match(reconcile, /replayed:true/);
  assert.match(reconcile, /platformAccounts\.length===0/);
});

test('reconciliation locks every ledger account in canonical order before reading balances', () => {
  const lock = reconcile.indexOf('await lockBillingAccounts(client,pairs.flatMap');
  const balance = reconcile.indexOf("getBillingBalance(client,{type:'platform_revenue'");
  assert.ok(lock >= 0 && balance > lock);
  assert.doesNotMatch(reconcile, /account_type='platform_revenue' ORDER BY currency FOR UPDATE/);
  assert.doesNotMatch(reconcile, /WHERE id=\$1 FOR UPDATE/);
});

test('reconciliation only transfers positive residual platform revenue and refuses negative balances', () => {
  assert.match(reconcile, /if\(amount<0n\)/);
  assert.match(reconcile, /Negative platform revenue balance requires manual accounting review/);
  assert.match(reconcile, /if\(amount===0n\)continue/);
  assert.match(reconcile, /debit:amount\.toString\(\)/);
  assert.match(reconcile, /credit:amount\.toString\(\)/);
  assert.match(reconcile, /purpose:'historical_owner_commission_reconciliation'/);
});

test('reconciliation writes an audit event in the same transaction and rolls back failures', () => {
  assert.match(reconcile, /BEGIN/);
  assert.match(reconcile, /billing\.owner_commission_reconciled/);
  assert.match(reconcile, /await client\.query\('COMMIT'\)/);
  assert.match(reconcile, /await client\.query\('ROLLBACK'\)/);
  assert.match(reconcile, /finally\{client\.release\(\);\}/);
});

test('admin finance UI previews balances before explicit reconciliation and explains it is not a payout', () => {
  assert.match(adminHtml, /id="owner-commission-preview"/);
  assert.match(adminHtml, /id="owner-commission-reconcile"/);
  assert.match(adminHtml, /does not initiate a bank or Payoneer transfer/);
  assert.match(adminJs, /loadOwnerCommissionReconciliation\(\)/);
  assert.match(adminJs, /window\.confirm\('Transfer all positive residual platform commission balances/);
  assert.match(adminJs, /body:JSON\.stringify\(\{confirm:true\}\)/);
  assert.match(adminJs, /headers:\{'Idempotency-Key':ownerReconciliationRetryKey\}/);
});

test('admin UI blocks reconciliation when owner cardinality is ambiguous or balances need review', () => {
  assert.match(adminJs, /button\.disabled=data\.ownerCount!==1\|\|!hasPositive\|\|hasNegative/);
  assert.match(adminJs, /ownerReconciliationRetryKey=ownerReconciliationRetryKey\|\|crypto\.randomUUID\(\)/);
  assert.match(adminJs, /same idempotency key will be reused/);
  assert.match(adminJs, /preview refresh failed\. Reload the admin page to verify the new balances/);
});

test('commission accrual and historical reconciliation serialize per currency',()=>{
 const purchaseStart=server.indexOf("app.post('/api/v1/customers/orders'");
 const purchaseEnd=server.indexOf("app.get('/api/v1/customers/entitlements'",purchaseStart);
 const purchase=server.slice(purchaseStart,purchaseEnd);
 const purchaseLock=purchase.indexOf("hashtext('owner-commission-allocation')");
 const purchasePosting=purchase.indexOf("idempotencyKey:'api-purchase:'");
 assert.ok(purchaseLock>=0&&purchasePosting>purchaseLock);
 const metered=server.slice(server.indexOf("const currency=ent.currency||'IDR'"),server.indexOf("app.get('/api/v1/publisher/overview'"));
 assert.match(metered,/hashtext\('owner-commission-allocation'\)/);
 const lock=reconcile.indexOf("hashtext('owner-commission-allocation')");
 const ownerLookup=reconcile.indexOf("SELECT id FROM admin_users WHERE role='owner'");
 const platformList=reconcile.indexOf("SELECT id,currency,normal_balance FROM marketplace_billing_accounts WHERE account_type='platform_revenue'");
 assert.ok(lock>=0&&ownerLookup>lock&&platformList>lock);
 assert.match(reconcile,/UNION SELECT 'IDR'::text UNION SELECT 'USD'::text ORDER BY currency/);
});
