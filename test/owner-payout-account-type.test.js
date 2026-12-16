import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const ownerUi=await readFile(new URL('../public/owner.js',import.meta.url),'utf8');
const migration=await readFile(new URL('../sql/migrations/058_owner_payout_account_type.sql',import.meta.url),'utf8');

const destinationStart=server.indexOf("app.post('/api/v1/owner/payout-destinations'");
const destinationEnd=server.indexOf("app.post('/api/v1/owner/payout-destinations/:id/ownership-challenge'",destinationStart);
const destinationRoute=server.slice(destinationStart,destinationEnd);

test('Owner destination registration classifies PayPal as business and Payoneer/crypto as personal',()=>{
 assert.match(destinationRoute,/provider==='paypal_business'\?'business':provider==='bank_transfer'\?'business':'personal'/);
 assert.match(destinationRoute,/owner_account_type/);
 assert.match(destinationRoute,/provider==='payoneer_business'/);
});

test('Owner payout settlement enforces the stored account ownership type for each rail',()=>{
 const paypal=server.slice(server.indexOf("const paypalOk=destination"),server.indexOf("const cryptoRails=",server.indexOf("const paypalOk=destination")));
 assert.match(paypal,/destination\.owner_account_type==='business'/);
 const payoneer=server.slice(server.indexOf("const payoneerOk=destination"),server.indexOf("const cryptoRails=",server.indexOf("const payoneerOk=destination")));
 assert.match(payoneer,/destination\.owner_account_type==='personal'/);
 const crypto=server.slice(server.indexOf("const cryptoOk=destination"),server.indexOf("if\(!bankOk&&!paypalOk&&!payoneerOk&&!cryptoOk\)"));
 assert.match(crypto,/destination\.owner_account_type==='personal'/);
});

test('Migration classifies legacy Owner rails and rejects unknown or missing account ownership types',()=>{
 assert.match(migration,/provider NOT IN \(/);
 assert.match(migration,/WHEN provider IN \('paypal_business','bank_transfer','wise_business'\) THEN 'business'/);
 assert.match(migration,/WHEN provider IN \('payoneer_business','usdt_trc20','usdt_bep20','usdc_solana'\) THEN 'personal'/);
 assert.match(migration,/owner_account_type IN \('personal','business'\)/);
 assert.match(migration,/beneficiary_type<>'owner' AND owner_account_type IS NULL/);
});

test('Owner UI keeps payout account ownership metadata and does not expose retired Wise as an active option',()=>{
 assert.match(server,/owner_account_type,ownership_proof_method/);
 assert.match(server,/owner_account_type==='personal'/);
 assert.match(server,/owner_account_type==='business'/);
 assert.doesNotMatch(ownerUi,/wise_business|Wise Business|wise_balance/i);
});
