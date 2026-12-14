import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PROVIDER_CLEARING_OWNER_REFS, providerClearingOwnerRef } from '../src/marketplace/billing.js';

const migration=await readFile(new URL('../sql/migrations/047_provider_specific_wallet_clearing.sql',import.meta.url),'utf8');
const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');

test('each approved Buyer payment rail has a stable and unique provider clearing identity',()=>{
 const providers=['paypal','lemon_squeezy','usdt_trc20','usdt_bep20','usdc_solana','payoneer_transfer'];
 const refs=providers.map(provider=>providerClearingOwnerRef(provider));
 assert.equal(new Set(refs).size,providers.length);
 assert.ok(refs.every(ref=>/^[0-9a-f-]{36}$/i.test(ref)));
 assert.equal(providerClearingOwnerRef('paypal_business'),providerClearingOwnerRef('paypal'));
 assert.equal(providerClearingOwnerRef('wise_business'),providerClearingOwnerRef('wise_transfer'));
 assert.equal(providerClearingOwnerRef('payoneer_business'),providerClearingOwnerRef('payoneer_transfer'));
 assert.notEqual(providerClearingOwnerRef('payoneer_transfer'),providerClearingOwnerRef('wise_transfer'));
 assert.notEqual(providerClearingOwnerRef('bank_transfer'),providerClearingOwnerRef('wise_transfer'));
 assert.notEqual(providerClearingOwnerRef('bank_transfer'),providerClearingOwnerRef('payoneer_transfer'));
 assert.throws(()=>providerClearingOwnerRef('xendit'));
 assert.deepEqual(Object.keys(PROVIDER_CLEARING_OWNER_REFS).sort(),['paypal','lemon_squeezy','usdt_trc20','usdt_bep20','usdc_solana','wise_transfer','wise_business','payoneer_transfer','payoneer_business','paypal_business','bank_transfer'].sort());
});

test('provider clearing migration creates distinct accounts and moves historical Buyer top-ups plus payout cash credits',()=>{
 for(const provider of ['paypal','lemon_squeezy','usdt_trc20','usdt_bep20','usdc_solana','wise_transfer'])assert.match(migration,new RegExp(provider));
 assert.match(migration,/t\.source='wallet_topup'/);
 assert.match(migration,/p\.debit_minor>0/);
 assert.match(migration,/t\.source IN \('owner_payout','seller_payout'\)/);
 assert.match(migration,/p\.credit_minor>0/);
 for(const alias of ['paypal_business','wise_business','bank_transfer'])assert.match(migration,new RegExp(alias));
 assert.match(migration,/p\.account_id=global_account\.id/);
 assert.doesNotMatch(migration,/UPDATE marketplace_ledger_transactions/i);
});

test('all Buyer funding handlers select their own provider clearing identity',()=>{
 for(const provider of ['paypal','lemon_squeezy','payoneer_transfer'])assert.ok(server.includes("providerClearingOwnerRef('"+provider+"')"));
 assert.ok(server.includes('providerClearingOwnerRef(payout.payout_provider)'));
 assert.equal(providerClearingOwnerRef('payoneer_business'),providerClearingOwnerRef('payoneer_transfer'));
 assert.ok(server.includes('providerClearingOwnerRef(locked.payment_method)'));
 assert.ok(server.includes('providerClearingOwnerRef(payout.payout_provider)'));
});

test('Payoneer Buyer and Owner clearing share one isolated provider account, separate from legacy Wise',()=>{
 assert.equal(providerClearingOwnerRef('payoneer_transfer'),providerClearingOwnerRef('payoneer_business'));
 assert.notEqual(providerClearingOwnerRef('payoneer_transfer'),providerClearingOwnerRef('wise_transfer'));
 assert.ok(server.includes("providerClearingOwnerRef('payoneer_transfer')"));
 assert.ok(server.includes("providerClearingOwnerRef('payoneer_business')"));
});
