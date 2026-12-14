import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server = await readFile(new URL('../src/server.js', import.meta.url), 'utf8');
const owner = await readFile(new URL('../public/owner.js', import.meta.url), 'utf8');
const start = server.indexOf("app.post('/api/v1/owner/payouts'");
const end = server.indexOf("\napp.post('/api/v1/admin/owner-profiles", start);
const route = server.slice(start, end);

test('owner payout API requires a UUID idempotency key', () => {
  assert.match(route, /req\.headers\['idempotency-key'\]/);
  assert.match(route, /valid UUID Idempotency-Key header is required/);
});

test('owner payout retries replay only an identical request owned by the same owner', () => {
  assert.match(route, /SELECT id,beneficiary_type,beneficiary_id,destination_id,amount_minor,currency,status,requested_at FROM marketplace_payout_requests WHERE idempotency_key=\$1/);
  assert.match(route, /prior\.beneficiary_id!==req\.user\.id/);
  assert.match(route, /prior\.destination_id!==req\.body\.destinationId/);
  assert.match(route, /Number\(prior\.amount_minor\)!==req\.body\.amountIdr/);
  assert.match(route, /reply\.code\(200\)\.send\(\{\.\.\.prior,replayed:true\}\)/);
  assert.match(route, /payout_provider,idempotency_key\) VALUES\('owner',\$1,\$2,\$3,'IDR',\$5,\$4\)/);
});

test('owner payout browser keeps the same key for retries and blocks duplicate clicks', () => {
  assert.match(owner, /localStorage\.getItem\(storageKey\)/);
  assert.match(owner, /ioam-payout-retry:'\+String\(user\?\.id\|\|'owner'\)\+':'\+scope/);
  assert.match(owner, /payoutKey\(payload,'idr-bank'\)/);
  assert.match(owner, /payoutKey\(payload,'usd-alternative'\)/);
  assert.match(owner, /headers:\{'Idempotency-Key':key\}/);
  assert.match(owner, /submit\.disabled=true/);
  assert.match(owner, /localStorage\.removeItem\(payoutRetryStorageKey\('idr-bank'\)\)/);
  assert.match(owner, /localStorage\.removeItem\(payoutRetryStorageKey\('usd-alternative'\)\)/);
});

test('a successful payout is not treated as failed when the balance refresh fails', () => {
  const submit = owner.slice(owner.indexOf("$('payout-form').onsubmit="));
  assert.match(submit, /created=true/);
  assert.match(submit, /if\(created\)\s*\{\s*try\{await load\(\)\}/);
  assert.match(submit, /Balance refresh failed; reload the page to update the status\. Do not submit the payout again\./);
  assert.ok(submit.indexOf('if(created)') > submit.indexOf('finally{if(submit)submit.disabled=false}'));
});

test('an identical payout retry replays before rechecking mutable KYC status', () => {
  const profile = route.indexOf('const profile=');
  const prior = route.indexOf('const prior=');
  const kyc = route.indexOf("if(profile.entity_type!=='perseroan_perorangan'||profile.payout_kyc_status!=='verified'");
  assert.ok(profile >= 0 && prior > profile && kyc > prior);
});


test('owner payout request locks its verified destination against concurrent disable or re-verification',()=>{
  assert.match(route,/beneficiary_type='owner' AND beneficiary_id=\$2 AND destination_kind='bank' AND payout_currency='IDR' AND provider IN \('bank_transfer','payoneer_business'\) AND status='verified' FOR UPDATE/);
});

test('IDR and USD payout retries use separate durable idempotency slots', () => {
  assert.match(owner, /function payoutRetryStorageKey\(scope\)/);
  assert.match(owner, /function payoutKey\(payload,scope\)/);
  assert.match(owner, /payoutRetryStorageKey\('idr-bank'\)/);
  assert.match(owner, /payoutRetryStorageKey\('usd-alternative'\)/);
  assert.doesNotMatch(owner, /let payoutRetry=null/);
});

test('IDR owner payout requests require a verified PT Perorangan entity before creation', () => {
  assert.match(route, /SELECT entity_type,payout_kyc_status,merchant_verification_status FROM marketplace_owner_profiles/);
  assert.match(route, /profile\.entity_type!=='perseroan_perorangan'\|\|profile\.payout_kyc_status!=='verified'/);
});
