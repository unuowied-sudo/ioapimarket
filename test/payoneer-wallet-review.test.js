import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const adminHtml=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
const adminUi=await readFile(new URL('../public/app.js',import.meta.url),'utf8');

test('Payoneer top-up review queue is admin-only, expires stale intents and returns no bank credentials',()=>{
 const start=server.indexOf("app.get('/api/v1/admin/wallet-payments'");
 const end=server.indexOf("app.post('/api/v1/admin/wallet-payments/:id/confirm'",start);
 const route=server.slice(start,end);
 assert.match(route,/req\.user\.role!=='admin'/);
 assert.match(route,/status='expired'.*expires_at<=now\(\)/);
 assert.match(route,/payment_method='payoneer_transfer' AND status='awaiting_payment'/);
 assert.match(route,/provider_reference/);
 assert.doesNotMatch(route,/PAYONEER_RECEIVING_ACCOUNT_NUMBER|PAYONEER_RECEIVING_BANK_NAME/);
});

test('Payoneer wallet credit requires payer approval evidence, statement reference, and an unexpired intent',()=>{
 const start=server.indexOf("app.post('/api/v1/admin/wallet-payments/:id/confirm'");
 const end=server.indexOf("app.post('/api/v1/",start+20);
 const route=server.slice(start,end);
 assert.match(route,/required:\['bankStatementReference','payerApprovalReference'\]/);
 assert.match(route,/payerApprovalReference/);
 assert.match(route,/intent\.expires_at/);
 assert.match(route,/late transfers require separate reconciliation/);
 assert.match(route,/PAYONEER_RECEIVING_ACCOUNT_ENABLED!=='true'/);
 assert.match(route,/billing\.payoneer_transfer_confirmed/);
});

test('Admin portal renders Payoneer manual review controls and only credits after explicit confirmation',()=>{
 assert.match(adminHtml,/id="payoneer-wallet-review-card"/);
 assert.match(adminHtml,/payer is approved by Payoneer/);
 assert.match(adminUi,/loadPayoneerWalletPaymentQueue/);
 assert.match(adminUi,/data-payoneer-bank-reference/);
 assert.match(adminUi,/data-payoneer-payer-proof/);
 assert.match(adminUi,/Confirm the exact IDR amount, bank reference and Payoneer-approved payer/);
 assert.match(adminUi,/payerApprovalReference/);
});

test('Payoneer statement reference is atomically reserved before ledger credit to prevent concurrent cross-intent double credit',()=>{
 const start=server.indexOf("app.post('/api/v1/admin/wallet-payments/:id/confirm'");
 const end=server.indexOf("app.post('/mcp/v1'",start);
 const route=server.slice(start,end);
 const lock=route.indexOf("pg_advisory_xact_lock(hashtext('payoneer-bank-statement-reference')");
 const reserve=route.indexOf("INSERT INTO marketplace_alt_payment_events");
 const guard=route.indexOf("if(!reservedEvent.rowCount)");
 const ledger=route.indexOf("postBalancedTransaction(client,{idempotencyKey:'alt-wallet-topup:'");
 assert.ok(lock>=0&&reserve>lock&&guard>reserve&&ledger>guard,'reference lock, unique reservation, conflict guard and ledger posting must occur in that order');
 assert.match(route,/ON CONFLICT\(provider,external_event_id\) DO NOTHING RETURNING payment_intent_id/);
 assert.doesNotMatch(route,/SELECT payment_intent_id FROM marketplace_alt_payment_events WHERE provider='payoneer_transfer'/);
});
