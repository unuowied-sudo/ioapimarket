import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PROVIDER_CLEARING_OWNER_REFS, providerClearingOwnerRef } from '../src/marketplace/billing.js';

const migration=await readFile(new URL('../sql/migrations/047_provider_specific_wallet_clearing.sql',import.meta.url),'utf8');
const retirement=await readFile(new URL('../sql/migrations/049_retire_xendit_and_wise.sql',import.meta.url),'utf8');
const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');

test('each approved Buyer payment rail has a stable and unique provider clearing identity',()=>{
 const providers=['polar','paypal','lemon_squeezy','usdt_trc20','usdt_bep20','usdc_solana'];
 const refs=providers.map(provider=>providerClearingOwnerRef(provider));
 assert.equal(new Set(refs).size,providers.length);
 assert.ok(refs.every(ref=>/^[0-9a-f-]{36}$/i.test(ref)));
 assert.equal(providerClearingOwnerRef('paypal_business'),providerClearingOwnerRef('paypal'));
 assert.notEqual(providerClearingOwnerRef('bank_transfer'),providerClearingOwnerRef('paypal'));
 assert.throws(()=>providerClearingOwnerRef('xendit'));
 assert.throws(()=>providerClearingOwnerRef('wise_transfer'));
 assert.throws(()=>providerClearingOwnerRef('wise_business'));
 assert.deepEqual(Object.keys(PROVIDER_CLEARING_OWNER_REFS).sort(),['polar','paypal','lemon_squeezy','usdt_trc20','usdt_bep20','usdc_solana','paypal_business','bank_transfer','payoneer_transfer','payoneer_business'].sort());
});

test('provider clearing migration creates distinct accounts and moves historical Buyer top-ups plus payout cash credits',()=>{
 for(const provider of ['paypal','lemon_squeezy','usdt_trc20','usdt_bep20','usdc_solana'])assert.match(migration,new RegExp(provider));
 assert.match(migration,/t\.source='wallet_topup'/);
 assert.match(migration,/p\.debit_minor>0/);
 assert.match(migration,/t\.source IN \('owner_payout','seller_payout'\)/);
 assert.match(migration,/p\.credit_minor>0/);
 for(const alias of ['paypal_business','bank_transfer','wise_business'])assert.match(migration,new RegExp(alias)); // Wise remains only in immutable historical migration data
 assert.match(migration,/p\.account_id=global_account\.id/);
 assert.doesNotMatch(migration,/UPDATE marketplace_ledger_transactions/i);
});

test('all Buyer funding handlers select their own provider clearing identity',()=>{
 for(const provider of ['paypal','lemon_squeezy'])assert.ok(server.includes("providerClearingOwnerRef('"+provider+"')"));
 const activeFunding=server.slice(server.indexOf("app.get('/api/v1/customers/wallet/payment-methods'"),server.indexOf("app.post('/api/v1/customers/wallet/alternative-topups'"));
 assert.doesNotMatch(activeFunding,/wise_transfer|wise_business/i);
 assert.match(server,/Wise payout requests are retired/);
 assert.match(retirement,/reject_wise_buyer_payment_intents/);
 assert.ok(server.includes('providerClearingOwnerRef(locked.payment_method)'));
 assert.ok(server.includes('providerClearingOwnerRef(payout.payout_provider)'));
});
