import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const ownerJs=await readFile(new URL('../public/owner.js',import.meta.url),'utf8');
const ownerServer=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const marketplaceServer=ownerServer;

test('Payoneer is optional in Owner payout UI and hidden from selectable destinations when outgoing capability is off',()=>{
 assert.match(ownerJs,/payoneerOption\.disabled=!d\.payoneerOutgoingPayoutEnabled/);
 assert.match(ownerJs,/x\.destination_kind==='payoneer'&&d\.payoneerOutgoingPayoutEnabled/);
 assert.match(ownerJs,/settlementPayoneerOption\.disabled=!d\.payoneerReceivingAccountEnabled/);
});

test('Payoneer Owner payout and Buyer receiving routes fail closed unless explicitly enabled',()=>{
 assert.match(marketplaceServer,/PAYONEER_OUTGOING_PAYOUT_ENABLED!=='true'/);
 assert.match(marketplaceServer,/PAYONEER_RECEIVING_ACCOUNT_ENABLED!=='true'/);
 assert.match(marketplaceServer,/payoneerOutgoingPayoutEnabled:/);
 assert.match(marketplaceServer,/payoneerReceivingAccountEnabled:/);
});

test('Primary payment ecosystem remains separate from optional Payoneer and Lemon Squeezy',()=>{
 assert.match(marketplaceServer,/id:'polar',label:'Polar\.sh'/);
 assert.match(marketplaceServer,/id:'paypal',label:'PayPal'/);
 assert.match(marketplaceServer,/id:'usdt_trc20'/);
 assert.match(marketplaceServer,/id:'usdt_bep20'/);
 assert.match(marketplaceServer,/id:'usdc_solana'/);
 assert.match(marketplaceServer,/id:'payoneer_transfer'/);
 assert.match(marketplaceServer,/LEMON_SQUEEZY_ENABLED==='true'/);
});
