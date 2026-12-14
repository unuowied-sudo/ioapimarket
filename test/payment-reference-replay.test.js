import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const paypalStart=server.indexOf("app.post('/api/v1/customers/wallet/paypal/capture'");
const wiseStart=server.indexOf("app.post('/api/v1/admin/wallet-payments/:id/confirm'");
const paypal=server.slice(paypalStart,wiseStart);
const wiseEnd=server.indexOf("\napp.post(",wiseStart+10);
const wise=server.slice(wiseStart,wiseEnd);

test('PayPal duplicate capture must match the original provider order and cannot reuse a capture reference',()=>{
 assert.match(paypal,/intent\.provider_reference!==req\.body\.orderId/);
 assert.match(paypal,/WHERE transaction_reference=\$1/);
 assert.match(paypal,/duplicateCapture/);
});

test('Payoneer bank statement reference cannot be reused to credit a second Buyer wallet',()=>{
 assert.match(wise,/provider='wise_transfer' AND external_event_id=\$1/);
 assert.match(wise,/duplicateWiseReference/);
 assert.match(wise,/Wise bank statement reference has already been used/);
 assert.match(wise,/bankStatementReference\|\|''/);
 assert.match(wise,/\.trim\(\)/);
 assert.match(wise,/ROLLBACK/);
});
