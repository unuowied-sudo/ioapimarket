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

test('Owner payout destination API supports bank, PayPal and exact crypto network rails', () => {
  assert.match(route, /'bank_transfer','wise_business','paypal_business','usdt_trc20','usdt_bep20','usdc_solana'/);
  assert.match(route, /encryptBankAccount\(req\.body\.accountNumber\)/);
  assert.match(route, /bankAccountFingerprint\(req\.body\.accountNumber\)/);
  assert.match(route, /encryptPayoutIdentifier\(value\)/);
  assert.match(route, /payoutIdentifierFingerprint\(value,\{caseSensitive:provider==='usdt_trc20'\|\|provider==='usdc_solana'\}\)/);
  assert.match(route, /USDT TRC-20 requires a valid TRON mainnet address/);
  assert.match(route, /USDT BEP-20 requires a valid EVM address/);
  assert.match(route, /USDC Solana requires a valid Solana address/);
  assert.match(route, /PayPal Business payout identifier must be a valid email address/);
  assert.match(route, /destinationKind=provider==='paypal_business'\?'paypal':'crypto'/);
  assert.match(route, /payout_currency,payout_asset,payout_network,payout_identifier_ciphertext,payout_identifier_fingerprint,payout_identifier_masked/);
  assert.match(route, /Bank account holder name must match verified owner legal name/);
  assert.match(route, /ON CONFLICT DO NOTHING RETURNING id,provider,destination_kind,payout_currency,payout_asset,payout_network,payout_identifier_masked/);
});

test('Owner finance and admin payout queue return the payout rail without exposing bank account numbers', () => {
  const ownerFinanceStart = server.indexOf("app.get('/api/v1/owner/finance'");
  const ownerFinanceEnd = server.indexOf("app.post('/api/v1/owner/payouts'", ownerFinanceStart);
  const ownerFinanceRoute = server.slice(ownerFinanceStart, ownerFinanceEnd);
  const adminQueueStart = server.indexOf("app.get('/api/v1/admin/payouts'");
  const adminQueueEnd = server.indexOf("app.post('/api/v1/admin/payouts/:id/reveal-destination'", adminQueueStart);
  const adminQueueRoute = server.slice(adminQueueStart, adminQueueEnd);
  assert.ok(ownerFinanceRoute.includes("SELECT id,provider,destination_kind,payout_currency,payout_asset,payout_network,payout_identifier_masked,bank_code,account_name,account_last4,status,is_default,created_at FROM marketplace_payout_destinations"));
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

test('Admin destination reveal decrypts the correct owner rail only after independent approval',()=>{
 const revealStart=server.indexOf("app.post('/api/v1/admin/payouts/:id/reveal-destination'");
 const revealEnd=server.indexOf("app.get('/api/v1/admin/payout-destinations'",revealStart);
 const reveal=server.slice(revealStart,revealEnd);
 assert.match(reveal,/payout\.reviewed_by===req\.user\.id/);
 assert.match(reveal,/destination\.destination_kind==='bank'/);
 assert.match(reveal,/decryptPayoutIdentifier\(destination\.payout_identifier_ciphertext\)/);
 assert.match(reveal,/Cache-Control','no-store, private/);
 assert.match(reveal,/destinationKind:destination\.destination_kind/);
 assert.doesNotMatch(reveal,/SELECT .*payout_identifier_ciphertext.*FROM marketplace_payout_destinations.*RETURNING/i);
});

test('Crypto payouts cannot be marked paid without independent on-chain verification',()=>{
 const settleStart=server.indexOf("app.post('/api/v1/admin/payouts/:id/settle'");
 const settleEnd=server.indexOf("app.post('/api/v1/owner/settlement-accounts'",settleStart);
 const settle=server.slice(settleStart,settleEnd);
 assert.ok(settle.indexOf("if(payout.payout_asset)")>settle.indexOf("const payout="));
 assert.match(settle,/Crypto payout settlement is blocked until independent on-chain verification is enabled/);
});

test('Admin cannot verify PayPal or crypto destinations without ownership proof',()=>{
 const reviewStart=server.indexOf("app.post('/api/v1/admin/payout-destinations/:id/review'");
 const reviewEnd=server.indexOf("app.post('/api/v1/admin/payouts/:id/review'",reviewStart);
 const review=server.slice(reviewStart,reviewEnd);
 assert.match(review,/destination_kind!=='bank'/);
 assert.match(review,/ownership proof verification is implemented/);
 const queueStart=server.indexOf("app.get('/api/v1/admin/payout-destinations'");
 const queueEnd=server.indexOf("app.post('/api/v1/admin/payout-destinations/:id/review'",queueStart);
 assert.match(server.slice(queueStart,queueEnd),/payout_identifier_masked/);
});


test('Owner payout UI offers only verified IDR bank rails and safely labels other destination types',()=>{\n assert.match(ownerJs,/function isOwnerPayoutEligible\\(x\\)/);\n assert.match(ownerJs,/x\\.destination_kind==='bank'/);\n assert.match(ownerJs,/x\\.payout_currency==='IDR'/);\n assert.match(ownerJs,/\\['bank_transfer','wise_business'\\]\\.includes\\(x\\.provider\\)/);\n assert.match(ownerJs,/function payoutDestinationLabel\\(x\\)/);\n assert.match(ownerJs,/x\\.payout_identifier_masked/);\n assert.match(ownerHtml,/Only verified bank transfer and Wise Business destinations in IDR are currently eligible/);\n});\n