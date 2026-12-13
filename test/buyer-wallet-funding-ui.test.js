import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const html=await readFile(new URL('../public/marketplace.html',import.meta.url),'utf8');
const js=await readFile(new URL('../public/marketplace.js',import.meta.url),'utf8');
const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');

test('Buyer workspace exposes wallet funding controls and recent deposit history',()=>{
 for(const id of ['wallet-topup-form','wallet-payment-method','wallet-topup-amount','wallet-topup-instructions','wallet-topup-history'])assert.match(html,new RegExp('id="'+id+'"'));
 assert.match(js,/loadWalletPaymentMethods/);
 assert.match(js,/renderWalletTopups\(wallet\.alternativeTopups\|\|\[\]\)/);
});

test('Buyer UI only offers methods returned as enabled by server and preserves currency-specific minimums',()=>{
 assert.match(js,/filter\(x=>x\.enabled\)/);
 assert.match(js,/currency==='IDR'\?'10000':'1000'/);
 assert.match(js,/wallet\/payment-methods/);
});

test('Buyer can continue provider checkout, submit on-chain proof and see Wise transfer instructions',()=>{
 assert.match(js,/result\.checkoutUrl/);
 assert.match(js,/result\.depositAddress/);
 assert.match(js,/wallet\/alternative-topups\/tx/);
 assert.match(js,/result\.bankTransfer/);
 assert.match(js,/rel="noopener noreferrer"/);
});

test('wallet history endpoint returns only the authenticated customer own safe payment-intent fields',()=>{
 const start=server.indexOf("app.get('/api/v1/customers/wallet'");
 const end=server.indexOf("app.get('/api/v1/customers/wallet/payment-methods'",start);
 const route=server.slice(start,end);
 assert.match(route,/WHERE customer_id=\$1/);
 assert.match(route,/alternativeTopups/);
 assert.match(route,/deposit_address,network,transaction_reference,status/);
 assert.doesNotMatch(route,/expected_asset_units|token_contract_or_mint|metadata/);
});
