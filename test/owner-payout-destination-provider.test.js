import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server = await readFile(new URL('../src/server.js', import.meta.url), 'utf8');
const ownerHtml = await readFile(new URL('../public/owner.html', import.meta.url), 'utf8');
const ownerJs = await readFile(new URL('../public/owner.js', import.meta.url), 'utf8');
const adminJs = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
const migration = await readFile(new URL('../sql/migrations/014_billing_wallet_owner_payout.sql', import.meta.url), 'utf8');
const railIntegrityMigration = await readFile(new URL('../sql/migrations/036_owner_payout_rail_integrity.sql', import.meta.url), 'utf8');
const start = server.indexOf("app.post('/api/v1/owner/payout-destinations'");
const end = server.indexOf("app.get('/api/v1/owner/finance'", start);
const route = server.slice(start, end);

test('Owner payout destination accepts only direct bank or Wise Business transfer rails', () => {
  assert.match(route, /provider:\{type:'string',enum:\['bank_transfer','wise_business'\]/);
  assert.match(route, /req\.body\.provider\|\|'bank_transfer'/);
  assert.match(route, /VALUES\('owner',\$1,\$2,\$3,\$4,\$5,\$6,\$7,'pending'\)/);
  assert.match(route, /encryptBankAccount\(req\.body\.accountNumber\)/);
  assert.match(route, /bankAccountFingerprint\(req\.body\.accountNumber\)/);
  assert.match(route, /Bank account holder name must match verified owner legal name/);
  assert.match(route, /RETURNING id,provider,bank_code,account_name,account_last4,status,created_at/);
});

test('Owner finance and admin payout queue return the payout rail without exposing bank account numbers', () => {
  const ownerFinanceStart = server.indexOf("app.get('/api/v1/owner/finance'");
  const ownerFinanceEnd = server.indexOf("app.post('/api/v1/owner/payouts'", ownerFinanceStart);
  const ownerFinanceRoute = server.slice(ownerFinanceStart, ownerFinanceEnd);
  const adminQueueStart = server.indexOf("app.get('/api/v1/admin/payouts'");
  const adminQueueEnd = server.indexOf("app.post('/api/v1/admin/payouts/:id/reveal-destination'", adminQueueStart);
  const adminQueueRoute = server.slice(adminQueueStart, adminQueueEnd);
  assert.ok(ownerFinanceRoute.includes("SELECT id,provider,bank_code,account_name,account_last4,status,is_default,created_at FROM marketplace_payout_destinations"));
  assert.ok(ownerFinanceRoute.includes("d.provider AS payout_provider"));
  assert.ok(adminQueueRoute.includes("d.provider AS payout_provider"));
  assert.ok(ownerJs.includes("x.payout_provider||'bank_transfer'"));
  assert.doesNotMatch(ownerFinanceRoute, /account_number_ciphertext/);
  assert.doesNotMatch(adminQueueRoute, /account_number_ciphertext/);
});
test('Owner UI exposes Wise Business as a manual payout rail and submits the selected provider', () => {
  assert.match(ownerHtml, /id="payout-provider"/);
  assert.match(ownerHtml, /value="wise_business">Wise Business/);
  assert.match(ownerHtml, /Wise Business uses a manual transfer to the registered Indonesian bank account/);
  assert.match(ownerJs, /provider:\$\('payout-provider'\)\.value/);
  assert.match(ownerJs, /x\.provider\.replaceAll\('_',' '\)/);
});

test('Admin review identifies the payout rail and Wise Business is an allowed stored destination provider', () => {
  assert.match(adminJs, /esc\(item\.payout_provider\|\|'bank_transfer'\)/);
  assert.match(migration, /provider text NOT NULL CHECK\(provider IN \('bank_transfer','wise_business'\)\)/);
});

test('Owner payout rail schema prevents cross-network asset mismatches and plaintext destination exposure', () => {
  assert.ok(railIntegrityMigration.includes("provider='paypal_business'"));
  assert.ok(railIntegrityMigration.includes("destination_kind='paypal'"));
  assert.ok(railIntegrityMigration.includes("payout_currency='USD'"));
  assert.ok(railIntegrityMigration.includes("provider IN ('usdt_trc20','usdt_bep20','usdc_solana')"));
  assert.ok(railIntegrityMigration.includes("WHEN 'usdt_trc20' THEN 'TRC20'"));
  assert.ok(railIntegrityMigration.includes("WHEN 'usdt_bep20' THEN 'BEP20'"));
  assert.ok(railIntegrityMigration.includes("WHEN 'usdc_solana' THEN 'SOLANA'"));
  assert.ok(railIntegrityMigration.includes("(payout_asset='USDT' AND payout_network IN ('TRC20','BEP20'))"));
  assert.ok(railIntegrityMigration.includes("(payout_asset='USDC' AND payout_network='SOLANA')"));
  assert.ok(railIntegrityMigration.includes("payout_identifier_ciphertext IS NOT NULL"));
  assert.ok(railIntegrityMigration.includes("account_fingerprint IS NOT NULL"));
});
