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

test('an identical payout retry replays before rechecking mutable KYC status', () => {
  const profile = route.indexOf('const profile=');
  const prior = route.indexOf('const prior=');
  const kyc = route.indexOf("if(profile.entity_type!=='perseroan_perorangan'||profile.payout_kyc_status!=='verified'");
  assert.ok(profile >= 0 && prior > profile && kyc > prior);
});


test('owner payout request locks its verified destination against concurrent disable or re-verification',()=>{
  assert.match(route,/beneficiary_type='owner' AND beneficiary_id=\$2 AND destination_kind='bank' AND payout_currency='IDR' AND provider IN \('bank_transfer'\) AND status='verified' FOR UPDATE/);
});

test('IDR owner payout requests require a verified PT Perorangan entity before creation', () => {
  assert.match(route, /SELECT entity_type,payout_kyc_status,merchant_verification_status FROM marketplace_owner_profiles/);
  assert.match(route, /profile\.entity_type!=='perseroan_perorangan'\|\|profile\.payout_kyc_status!=='verified'/);
});
