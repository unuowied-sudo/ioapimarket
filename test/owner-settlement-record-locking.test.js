import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const migration=await readFile(new URL('../sql/migrations/043_owner_settlement_bank_reference_integrity.sql',import.meta.url),'utf8');
const feeMigration=await readFile(new URL('../sql/migrations/048_provider_fee_expense_account.sql',import.meta.url),'utf8');
const start=server.indexOf("app.post('/api/v1/admin/settlement-records',{");
const end=server.indexOf("\napp.post('/api/v1/admin/settlement-records/:id/reconcile'",start);
const route=server.slice(start,end);

test('settlement account eligibility is revalidated under a row lock before recording a settlement',()=>{
 assert.match(route,/BEGIN/);
 assert.match(route,/SELECT id,owner_user_id,provider,settlement_currency,eligibility_status,verification_status FROM marketplace_owner_settlement_accounts WHERE id=\$1 FOR UPDATE/);
 assert.ok(route.indexOf('FOR UPDATE')<route.indexOf("INSERT INTO marketplace_owner_settlement_records"));
});

test('settlement record and audit event commit atomically',()=>{
 assert.match(route,/INSERT INTO audit_events/);
 assert.ok(route.indexOf("INSERT INTO audit_events")<route.indexOf("COMMIT"));
 assert.match(route,/catch\(error\)\{await client\.query\('ROLLBACK'\)/);
 assert.match(route,/finally\{client\.release\(\);\}/);
});

test('duplicate settlement idempotency key rolls back without an orphan audit event',()=>{
 assert.match(route,/if\(!rows\[0\]\)\{await client\.query\('ROLLBACK'\);return reply\.code\(409\)/);
});


test('duplicate provider payout references return a conflict instead of an internal server error',()=>{
 assert.match(route,/error\.code==='23505'/);
 assert.match(route,/Settlement provider reference or idempotency key already exists/);
 assert.ok(route.indexOf("await client.query('ROLLBACK')")<route.indexOf("reply.code(409)"));
});


test('settlement amount inputs are bounded to JavaScript safe integer precision',()=>{
 assert.match(route,/grossAmountMinor:\{type:'integer',minimum:1,maximum:9007199254740991\}/);
 assert.match(route,/feeAmountMinor:\{type:'integer',minimum:0,maximum:9007199254740991\}/);
 assert.match(route,/netAmountMinor:\{type:'integer',minimum:1,maximum:9007199254740991\}/);
});

const reconcileStart=server.indexOf("app.post('/api/v1/admin/settlement-records/:id/reconcile'");
const reconcileEnd=server.indexOf("\napp.post('/api/v1/integrations/lemon-squeezy/buyer-webhook'",reconcileStart);
const reconcileRoute=server.slice(reconcileStart,reconcileEnd);

test('provider settlement can reconcile only against verified provider clearing and books fees separately',()=>{
 assert.match(reconcileRoute,/providerClearingOwnerRef\(record\.provider\)/);
 assert.match(reconcileRoute,/type:'psp_clearing',ownerRef:providerRef/);
 assert.match(reconcileRoute,/type:'provider_fee_expense',ownerRef:providerRef/);
 assert.match(reconcileRoute,/clearingBalance<gross/);
 assert.match(reconcileRoute,/source:'provider_settlement'/);
 assert.match(reconcileRoute,/debit:net/);
 assert.match(reconcileRoute,/credit:gross/);
 assert.match(reconcileRoute,/debit:fee/);
 assert.doesNotMatch(reconcileRoute,/type:'settlement_receivable'/);
 assert.doesNotMatch(reconcileRoute,/type:'owner_payable'|type:'platform_revenue'/);
 assert.ok(reconcileRoute.indexOf('lockBillingAccounts(client')<reconcileRoute.indexOf('getBillingBalance(client'));
 assert.ok(reconcileRoute.indexOf('getBillingBalance(client')<reconcileRoute.indexOf('clearingBalance<gross'));
 assert.ok(reconcileRoute.indexOf('clearingBalance<gross')<reconcileRoute.indexOf('postBalancedTransaction(client'));
});

test('all affected settlement ledger accounts are locked together before shared clearing balance validation',()=>{
 const lockAt=reconcileRoute.indexOf('lockBillingAccounts(client,[clearingId,bankId');
 const balanceAt=reconcileRoute.indexOf('getBillingBalance(client');
 const postAt=reconcileRoute.indexOf('postBalancedTransaction(client');
 assert.ok(lockAt>=0);
 assert.ok(lockAt<balanceAt);
 assert.ok(balanceAt<postAt);
 assert.match(reconcileRoute,/feeId=fee>0n\?await ensureBillingAccount/);
 assert.match(reconcileRoute,/lockBillingAccounts\\(client,\\[clearingId,bankId,\\.\\.\\.\\(feeId\\?\\[feeId\\]:\\[\\]\\)\\]\\)/);
});

test('recording a provider payout report alone does not credit owner payable',()=>{
 assert.doesNotMatch(route,/type:'owner_payable'/);
 assert.doesNotMatch(route,/postBalancedTransaction\(client/);
});

test('settlement reconciliation trims and rejects empty bank statement references',()=>{
 assert.match(reconcileRoute,/const bankReference=String\(req\.body\.bankStatementReference\|\|''\)\.trim\(\)/);
 assert.match(reconcileRoute,/if\(bankReference\.length<3\)/);
 assert.match(reconcileRoute,/bank_statement_reference=\$1/);
 assert.match(reconcileRoute,/\[bankReference,/);
 assert.match(reconcileRoute,/bankStatementReference:bankReference/);
});

test('settlement reconciliation enforces unique bank statement evidence at the database layer',()=>{
 assert.match(migration,/CREATE UNIQUE INDEX IF NOT EXISTS marketplace_owner_settlement_bank_reference_uq/);
 assert.match(migration,/ON marketplace_owner_settlement_records\(owner_user_id,currency,bank_statement_reference\)/);
 assert.match(reconcileRoute,/error\.code==='23505'/);
});

test('settlement account eligibility, provider and currency are revalidated under lock at reconciliation',()=>{
 assert.match(reconcileRoute,/FROM marketplace_owner_settlement_accounts WHERE id=\$1 FOR UPDATE/);
 assert.match(reconcileRoute,/account\.eligibility_status!=='eligible'/);
 assert.match(reconcileRoute,/account\.verification_status!=='verified'/);
 assert.match(reconcileRoute,/account\.provider!==record\.provider/);
 assert.match(reconcileRoute,/account\.settlement_currency!==record\.currency/);
 assert.ok(reconcileRoute.indexOf('FOR UPDATE')<reconcileRoute.indexOf('postBalancedTransaction(client'));
});

test('provider fee expense is a supported ledger account type',()=>{
 assert.match(feeMigration,/provider_fee_expense/);
 assert.match(reconcileRoute,/type:'provider_fee_expense'/);
});
