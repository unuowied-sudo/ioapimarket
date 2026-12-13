import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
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


test('provider settlement recording journals net receivable and owner payable atomically',()=>{
 assert.match(route,/type:'settlement_receivable',ownerRef:account\.owner_user_id,currency:req\.body\.currency,normalBalance:'debit'/);
 assert.match(route,/type:'owner_payable',ownerRef:account\.owner_user_id,currency:req\.body\.currency,normalBalance:'credit'/);
 assert.match(route,/idempotencyKey:'provider-settlement-reported:'\+rows\[0\]\.id/);
 assert.match(route,/source:'provider_settlement'/);
 assert.match(route,/postings:\[\{accountId:receivableId,debit:String\(req\.body\.netAmountMinor\)\},\{accountId:ownerPayableId,credit:String\(req\.body\.netAmountMinor\)\}\]/);
 assert.ok(route.indexOf("postBalancedTransaction(client")<route.indexOf("INSERT INTO audit_events"));
 assert.ok(route.indexOf("postBalancedTransaction(client")<route.indexOf("COMMIT"));
});
