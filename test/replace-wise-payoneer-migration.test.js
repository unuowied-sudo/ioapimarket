import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const migration=await readFile(new URL('../sql/migrations/053_replace_wise_with_payoneer.sql',import.meta.url),'utf8');
const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const ownerUi=await readFile(new URL('../public/owner.html',import.meta.url),'utf8');

test('Payoneer becomes the only new Buyer receiving-account rail while legacy Wise intents are expired, not relabelled',()=>{
 assert.match(migration,/payment_method='wise_transfer' AND status IN \('pending','awaiting_payment'\)/);
 assert.match(migration,/status='expired'/);
 assert.match(migration,/payment_method IN \([^)]*'payoneer_transfer','wise_transfer'\)/);
 assert.match(server,/paymentMethod:\{type:'string',enum:\['paypal','lemon_squeezy','usdt_trc20','usdt_bep20','usdc_solana','payoneer_transfer'\]\}/);
 assert.doesNotMatch(server,/wise_transfer|WISE_RECEIVING/i);
});

test('legacy Wise payout destinations are disabled and active approved/processing payouts are held without releasing reservations',()=>{
 assert.match(migration,/SET status='disabled',is_default=false/);
 assert.match(migration,/provider='wise_business' AND status<>'disabled'/);
 assert.match(migration,/SET status='reconciliation_hold',execution_claimed_by=NULL,execution_claimed_at=NULL/);
 assert.match(migration,/payout_provider='wise_business' AND status IN \('approved','processing'\)/);
 assert.match(migration,/eligibility_status='disabled'/);
});

test('historical Wise provider identities remain allowed only in database constraints for audit; new routes/UI expose Payoneer only',()=>{
 assert.match(migration,/provider IN \('bank_transfer','wise_business'\)/);
 assert.match(migration,/provider='payoneer_business'/);
 assert.match(migration,/destination_kind='payoneer'/);
 assert.match(migration,/destination_kind IN \('bank','paypal','crypto','payoneer'\)/);
 assert.match(migration,/manual_payoneer_payee_review/);
 assert.match(migration,/bank_code IS NULL/);
 assert.match(migration,/account_number_ciphertext IS NULL/);
 assert.match(migration,/provider IN \('lemon_squeezy','payoneer_business','wise_business'\)/);
 assert.match(server,/provider:\{type:'string',enum:\['bank_transfer','payoneer_business','paypal_business'/);
 assert.doesNotMatch(server,/wise_business|wise_balance|WISE_/i);
 assert.match(ownerUi,/value="payoneer_business">Payoneer Mass Payout · USD/);
 assert.doesNotMatch(ownerUi,/wise_business|Wise Business/i);
});

test('Payoneer does not receive a fabricated webhook verifier or API payout verification path',()=>{
 assert.doesNotMatch(server,/verifyPayoneer|verifyWise|integrations\/settlements\/payoneer/i);
 assert.match(server,/PAYONEER_RECEIVING_BANK_NAME/);
 assert.match(server,/PAYONEER_RECEIVING_ACCOUNT_ENABLED==='true'/);
 assert.match(server,/PAYONEER_OUTGOING_PAYOUT_ENABLED==='true'/);
 assert.match(server,/billing\.payoneer_transfer_confirmed/);
});
