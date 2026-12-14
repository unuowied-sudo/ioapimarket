import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const paypalStart=server.indexOf("app.post('/api/v1/customers/wallet/paypal/capture'");
const nextRoute=server.indexOf("\napp.post(",paypalStart+10);
const paypal=server.slice(paypalStart,nextRoute);

test('PayPal duplicate capture must match the original provider order and cannot reuse a capture reference',()=>{
 assert.match(paypal,/intent\.provider_reference!==req\.body\.orderId/);
 assert.match(paypal,/WHERE transaction_reference=\$1/);
 assert.match(paypal,/duplicateCapture/);
});

test('retired Wise confirmation endpoint is not registered',()=>{
 assert.equal(server.includes('/api/v1/admin/wallet-payments/:id/confirm'),false);
 assert.doesNotMatch(server,/wise_transfer|wise_business|WISE_/i);
});
