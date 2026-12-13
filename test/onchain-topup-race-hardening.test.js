import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const start=server.indexOf("app.post('/api/v1/customers/wallet/alternative-topups/tx'");
const end=server.indexOf("app.post('/api/v1/customers/wallet/paypal/capture'",start);
const route=server.slice(start,end);

test('on-chain EVM/TRON transaction references are normalized before verification and persistence',()=>{
 assert.match(route,/submittedTransactionReference=\['usdt_trc20','usdt_bep20'\]\.includes\(intent\.payment_method\)\?req\.body\.transactionReference\.toLowerCase\(\)/);
 assert.match(route,/verifyTrc20Payment\(submittedTransactionReference/);
 assert.match(route,/verifyBep20Payment\(submittedTransactionReference/);
 assert.match(route,/transaction_reference=\$1/);
 assert.match(route,/\[locked\.id,locked\.payment_method,submittedTransactionReference/);
 assert.match(route,/SET status='paid',transaction_reference=\$1/);
 assert.match(route,/verifySolanaPayment\(submittedTransactionReference/);
});

test('on-chain top-up rechecks expiry after locking the intent and sends late transfers to manual review',()=>{
 const lock=route.indexOf('FOR UPDATE');
 const expiry=route.indexOf('locked.expires_at');
 const ledger=route.indexOf('postBalancedTransaction');
 assert.ok(lock>=0&&expiry>lock&&ledger>expiry);
 assert.match(route,/status='manual_review'/);
 assert.match(route,/Payment arrived after intent expiry and requires manual review/);
});
