import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const html=await readFile(new URL('../public/marketplace.html',import.meta.url),'utf8');
const ui=await readFile(new URL('../public/marketplace.js',import.meta.url),'utf8');
const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');

test('Buyer workspace exposes wallet funding, transaction verification and funding history',()=>{
 assert.match(html,/id="wallet-topup-form"/);
 assert.match(html,/id="wallet-topup-method"/);
 assert.match(html,/id="wallet-topup-amount"/);
 assert.match(html,/id="wallet-tx-form"/);
 assert.match(html,/id="wallet-topups-list"/);
});

test('Buyer UI loads enabled payment rails dynamically and submits amount-minor wallet intents',()=>{
 assert.match(ui,/api\('\/api\/v1\/customers\/wallet\/payment-methods'\)/);
 assert.match(ui,/api\('\/api\/v1\/customers\/wallet\/alternative-topups'/);
 assert.match(ui,/paymentMethod:method\.id,amountMinor/);
 assert.match(ui,/method\.id==='payoneer_transfer'/);
 assert.match(ui,/Only send if Payoneer has approved your payer account/);
 assert.doesNotMatch(ui,/wise_transfer|Wise bank transfer/);
 assert.match(server,/PAYONEER_RECEIVING_ACCOUNT_ENABLED==='true'/);
 for(const method of ['paypal','lemon_squeezy','usdt_trc20','usdt_bep20','usdc_solana','payoneer_transfer'])assert.ok(server.includes("id:'"+method+"'"));
});

test('Buyer UI captures PayPal return and supports resumable hosted and on-chain intents',()=>{
 assert.match(ui,/paypal==='return'/);
 assert.match(ui,/wallet\/paypal\/capture/);
 assert.match(ui,/data-resume-checkout/);
 assert.match(ui,/data-resume-topup/);
 assert.match(ui,/alternative-topups\/tx/);
});

test('wallet endpoint returns only the signed-in Buyer historical and alternative funding intents',()=>{
 assert.match(server,/FROM marketplace_alt_payment_intents WHERE customer_id=\$1/);
 assert.match(server,/FROM marketplace_payment_intents WHERE customer_id=\$1/);
 assert.match(server,/alternativeTopups/);
});
