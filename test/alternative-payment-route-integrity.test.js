import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const start=server.indexOf("app.post('/api/v1/customers/wallet/alternative-topups/tx'");
const end=server.indexOf("app.post('/api/v1/customers/wallet/paypal/capture'",start);
const route=server.slice(start,end);

test('TRON and EVM transaction hashes are canonicalized before duplicate lookup and ledger posting',()=>{
 assert.match(route,/\['usdt_trc20','usdt_bep20'\]\.includes\(intent\.payment_method\)\?String\(req\.body\.transactionReference\)\.toLowerCase\(\)/);
 assert.match(route,/ownership_proof_reference=\$1 LIMIT 1",\[transactionReference\]/);
 assert.match(route,/transactionReference\},postings/);
 assert.match(route,/UPDATE marketplace_alt_payment_intents SET status='paid',transaction_reference=\$1[\s\S]*\[transactionReference,locked\.id\]/i);
});

test('on-chain wallet credit rechecks the same intent expiry under the row lock',()=>{
 assert.match(route,/const submittedAt=Date\.now\(\)/);
 assert.match(route,/intent\.expires_at\)\.getTime\(\)<=submittedAt/);
 assert.match(route,/locked\.expires_at\)\.getTime\(\)<=submittedAt/);
 assert.ok(route.indexOf('FOR UPDATE')<route.indexOf('locked.expires_at'));
 assert.ok(route.indexOf('locked.expires_at')<route.indexOf('postBalancedTransaction'));
});
