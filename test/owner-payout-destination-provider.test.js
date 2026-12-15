import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server = await readFile(new URL('../src/server.js', import.meta.url), 'utf8');
const ownerHtml = await readFile(new URL('../public/owner.html', import.meta.url), 'utf8');
const ownerJs = await readFile(new URL('../public/owner.js', import.meta.url), 'utf8');
const adminJs = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
const migration = await readFile(new URL('../sql/migrations/014_billing_wallet_owner_payout.sql', import.meta.url), 'utf8');
const railIntegrityMigration = await readFile(new URL('../sql/migrations/036_owner_payout_rail_integrity.sql', import.meta.url), 'utf8');
const payoutProviderMigration = await readFile(new URL('../sql/migrations/038_payout_provider_reference_integrity.sql', import.meta.url), 'utf8');
const ownerAccountTypeMigration = await readFile(new URL('../sql/migrations/058_owner_payout_account_type.sql', import.meta.url), 'utf8');
const start = server.indexOf("app.post('/api/v1/owner/payout-destinations'");
const end = server.indexOf("app.get('/api/v1/owner/finance'", start);
const route = server.slice(start, end);

test('Owner payout destination API supports bank, PayPal and exact crypto network rails', () => {
  assert.match(route, /'bank_transfer','paypal_business','usdt_trc20','usdt_bep20','usdc_solana'/);
  assert.match(route, /encryptBankAccount\(req\.body\.accountNumber\)/);
  assert.match(route, /bankAccountFingerprint\(req\.body\.accountNumber\)/);
  assert.match(route, /encryptPayoutIdentifier\(value\)/);
  assert.match(route, /payoutIdentifierFingerprint\(value,\{caseSensitive:provider==='usdt_trc20'\|\|provider==='usdc_solana'\|\|provider==='payoneer_business'\}\)/);
  assert.match(route, /USDT TRC-20 requires a valid TRON mainnet address/);
  assert.match(route, /USDT BEP-20 requires a valid EVM address/);
  assert.match(route, /USDC Solana requires a valid Solana address/);
  assert.match(route, /PayPal Business payout identifier must be a valid email address/);
  assert.match(route, /destinationKind=provider==='paypal_business'\?'paypal':provider==='payoneer_business'\?'payoneer':'crypto'/);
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
  assert.ok(ownerFinanceRoute.includes("SELECT id,provider,destination_kind,payout_currency,payout_asset,payout_network,payout_identifier_masked,owner_account_type,ownership_proof_method,ownership_proof_verified_at,bank_code,account_name,account_last4,status,is_default,created_at FROM marketplace_payout_destinations"));
  assert.ok(ownerFinanceRoute.includes("d.provider AS payout_provider"));
  assert.ok(adminQueueRoute.includes("d.provider AS payout_provider"));
  assert.ok(ownerJs.includes("x.payout_provider||'bank_transfer'"));
  assert.doesNotMatch(ownerFinanceRoute, /account_number_ciphertext/);
  assert.doesNotMatch(adminQueueRoute, /account_number_ciphertext/);
});
test('Owner UI exposes only approved bank payout rail and submits the selected provider', () => {
  assert.match(ownerHtml, /id="payout-provider"/);
  assert.doesNotMatch(ownerHtml, /wise_business|Wise Business|wise_balance/i);
  assert.match(ownerHtml, /Bank transfers are manually reconciled/);
  assert.match(ownerJs, /provider:\$\('payout-provider'\)\.value/);
  assert.match(ownerJs, /x\.provider\.replaceAll\('_',' '\)/);
});

test('Admin review identifies the stored payout rail without re-enabling retired providers', () => {
  assert.match(adminJs, /esc\(item\.payout_provider\|\|'bank_transfer'\)/);
  assert.match(migration, /provider text NOT NULL CHECK\(provider IN \('bank_transfer','wise_business'\)\)/); // immutable historical migration
  assert.match(server,/Wise payout requests are retired and cannot be claimed for execution/);
  assert.match(server,/Wise payouts are retired and cannot be newly settled/);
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

test('Crypto payouts can be marked paid only after exact outgoing on-chain verification',()=>{
 const settleStart=server.indexOf("async function verifyOwnerCryptoPayoutOnChain");
 const settleEnd=server.indexOf("app.post('/api/v1/owner/settlement-accounts'");
 const settle=server.slice(settleStart,settleEnd);
 assert.ok(settle.includes('if(!req.body.transactionHash||!preverifiedCrypto)'));
 assert.match(settle,/verification\?\.verified/);
 assert.match(settle,/verifyBep20Payment/);
 assert.match(settle,/verifyTrc20Payment/);
 assert.match(settle,/verifySolanaPayment/);
 assert.match(settle,/payout_transaction_verified_at/);
});

test('Admin cannot verify PayPal or crypto destinations without ownership proof',()=>{
 const reviewStart=server.indexOf("app.post('/api/v1/admin/payout-destinations/:id/review'");
 const reviewEnd=server.indexOf("app.post('/api/v1/admin/payouts/:id/review'",reviewStart);
 const review=server.slice(reviewStart,reviewEnd);
 assert.match(review,/destination\.destination_kind==='paypal'/);
 assert.match(review,/ownership_proof_method!=='wallet_signature'/);
 const queueStart=server.indexOf("app.get('/api/v1/admin/payout-destinations'");
 const queueEnd=server.indexOf("app.post('/api/v1/admin/payout-destinations/:id/review'",queueStart);
 assert.match(server.slice(queueStart,queueEnd),/payout_identifier_masked/);
});


test('Owner payout UI offers only verified IDR bank rails and safely labels other destination types',()=>{
 assert.match(ownerJs,/function isOwnerPayoutEligible\(x\)/);
 assert.match(ownerJs,/x\.destination_kind==='bank'/);
 assert.match(ownerJs,/x\.payout_currency==='IDR'/);
 assert.match(ownerJs,/\['bank_transfer'\]\.includes\(x\.provider\)/);
 assert.match(ownerJs,/function payoutDestinationLabel\(x\)/);
 assert.match(ownerJs,/x\.payout_identifier_masked/);
 assert.match(ownerHtml,/Bank payouts use IDR/);
});


test('PayPal destination masking never returns the raw email, including a one-character local part',()=>{
 assert.ok(route.includes("value.replace(/^([^@]{1,2})[^@]*(@.*)$/,'$1***$2')"));
});

test('crypto owner destination requires a fresh signed wallet challenge before admin verification',()=>{
 const challengeStart=server.indexOf("app.post('/api/v1/owner/payout-destinations/:id/ownership-challenge'");
 const proofStart=server.indexOf("app.post('/api/v1/owner/payout-destinations/:id/verify-signature'");
 const financeStart=server.indexOf("app.get('/api/v1/owner/finance'");
 const challenge=server.slice(challengeStart,proofStart);
 const proof=server.slice(proofStart,financeStart);
 assert.match(challenge,/ownership_challenge_hash/);
 assert.match(challenge,/ownership_challenge_expires_at/);
 assert.ok(challenge.includes('10*60*1000'));
 assert.ok(proof.includes('safeEqualText(sha256(req.body.message)'));
 assert.match(proof,/verifyOwnerPayoutWalletSignature/);
 assert.match(proof,/ownership_proof_method='wallet_signature'/);
 assert.match(proof,/ownership_challenge_hash=NULL/);
});

test('alternative USD payout requests reserve only verified PayPal or signed crypto destinations',()=>{
 const start=server.indexOf("app.post('/api/v1/owner/payouts/alternative'");
 const end=server.indexOf("app.get('/api/v1/publisher/finance'",start);
 const route=server.slice(start,end);
 assert.match(route,/currency='USD'/);
 assert.match(route,/owner_payable/);
 assert.match(route,/status='requested'/);
 assert.match(route,/ownership_proof_verified_at/);
 assert.match(route,/manual_paypal_review/);
 assert.match(route,/wallet_signature/);
 assert.match(route,/amountMinorToTokenUnits/);
 assert.match(route,/payout_amount_units/);
 assert.match(route,/cryptoPayoutRailConfigReady/);
 assert.match(route,/not configured with a mainnet RPC and treasury wallet yet/);
 assert.ok(route.includes("usdt_bep20:{asset:'USDT',network:'BEP20',decimals:18}"));
 assert.ok(route.includes("usdt_trc20:{asset:'USDT',network:'TRC20',decimals:6}"));
 assert.ok(route.includes("usdc_solana:{asset:'USDC',network:'SOLANA',decimals:6}"));
});

test('admin approval validates exact alternative payout provider, asset, network and USD currency',()=>{
 const start=server.indexOf("app.post('/api/v1/admin/payouts/:id/review'");
 const end=server.indexOf("app.post('/api/v1/admin/payouts/:id/settle'",start);
 const route=server.slice(start,end);
 assert.match(route,/paypalOk/);
 assert.match(route,/cryptoOk/);
 assert.match(route,/cryptoPayoutRailConfigReady\(destination\.provider\)/);
 assert.ok(route.includes('payout.payout_asset===cryptoExpected[0]'));
 assert.ok(route.includes("destination.ownership_proof_method==='wallet_signature'"));
});

test('crypto settlement verifies exact outgoing recipient, treasury source and chain transaction',()=>{
 const start=server.indexOf("async function verifyOwnerCryptoPayoutOnChain");
 const end=server.indexOf("app.post('/api/v1/owner/settlement-accounts'",start);
 const route=server.slice(start,end);
 assert.match(route,/verifyBep20Payment/);
 assert.match(route,/verifyTrc20Payment/);
 assert.match(route,/verifySolanaPayment/);
 assert.match(route,/BEP20_PAYOUT_TREASURY_ADDRESS/);
 assert.match(route,/TRON_PAYOUT_TREASURY_ADDRESS/);
 assert.match(route,/SOLANA_PAYOUT_TREASURY_OWNER/);
 assert.match(route,/payout_transaction_verified_at/);
 assert.match(route,/A different administrator must settle/);
 assert.ok(route.includes('payout.payout_amount_units'));
});

test('PayPal payout settlement requires exact server-side verification of the approved payout item',()=>{
 const start=server.indexOf("app.post('/api/v1/admin/payouts/:id/settle'");
 const end=server.indexOf("app.post('/api/v1/owner/settlement-accounts'",start);
 const route=server.slice(start,end);
 assert.match(route,/manual_paypal_review/);
 assert.match(route,/verifyPayPalPayoutBatch/);
 assert.match(route,/senderItemId/);
 assert.match(route,/PayPal Payouts API did not verify this exact payout request/);
});


test('PayPal payout references cannot be reused and payout rail is persisted on each request',()=>{
 assert.match(payoutProviderMigration,/CREATE UNIQUE INDEX IF NOT EXISTS marketplace_paypal_payout_reference_uq/);
 assert.match(payoutProviderMigration,/payout_provider='paypal_business'/);
 assert.ok(server.includes('payout_provider===destination.provider'));
 assert.ok(server.includes("currency,payout_provider,idempotency_key"));
 assert.ok(server.includes("currency,payout_provider,idempotency_key,payout_asset"));
});

test('Owner Payoneer destination is explicitly a Personal account while PayPal remains Business and Seller metadata stays isolated',()=>{
 assert.match(server,/owner_account_type/);
 assert.match(server,/destination\.owner_account_type==='personal'/);
 assert.match(server,/destination\.owner_account_type==='business'/);
 assert.match(ownerHtml,/Payoneer Personal/);
 assert.match(ownerHtml,/PayPal requires a Business account/);
 assert.match(ownerJs,/Payoneer Personal account/);
});

test('Owner account type is loaded and revalidated in reconciliation snapshots',()=>{
  const snapshotStart=server.indexOf("app.post('/api/v1/admin/payouts/:id/reconcile'");
  const snapshotEnd=server.indexOf("app.post('/api/v1/admin/payouts/:id/resolve-reconciliation'",snapshotStart);
  const snapshotRoute=server.slice(snapshotStart,snapshotEnd);
  assert.match(snapshotRoute,/d\.owner_account_type/);
  assert.match(snapshotRoute,/snapshot\.beneficiary_type==='owner'&&snapshot\.owner_account_type!=='business'/);
  assert.match(snapshotRoute,/snapshot\.owner_account_type!=='personal'/);
  assert.match(snapshotRoute,/destination\.owner_account_type!==snapshot\.owner_account_type/);
});

test('Owner payout account type migration fails closed and preserves Seller isolation',()=>{
  assert.match(ownerAccountTypeMigration,/provider NOT IN \([\s\S]*'wise_business'[\s\S]*'usdc_solana'/);
  assert.match(ownerAccountTypeMigration,/RAISE EXCEPTION 'Unknown Owner payout provider exists/);
  assert.match(ownerAccountTypeMigration,/WHEN provider IN \('paypal_business','bank_transfer','wise_business'\) THEN 'business'/);
  assert.match(ownerAccountTypeMigration,/WHEN provider IN \('payoneer_business','usdt_trc20','usdt_bep20','usdc_solana'\) THEN 'personal'/);
  assert.match(ownerAccountTypeMigration,/beneficiary_type<>'owner' AND owner_account_type IS NULL/);
  assert.match(ownerAccountTypeMigration,/pg_constraint/);
});

test('admin payout review queue exposes Owner account type as safe review metadata',()=>{
  const adminQueueStart=server.indexOf("app.get('/api/v1/admin/payouts'");
  const adminQueueEnd=server.indexOf("app.post('/api/v1/admin/payouts/:id/reveal-destination'",adminQueueStart);
  const adminQueueRoute=server.slice(adminQueueStart,adminQueueEnd);
  assert.match(adminQueueRoute,/d\.owner_account_type/);
});

test('Owner destination review and payout request enforce provider-specific account ownership type',()=>{
  const reviewStart=server.indexOf("app.post('/api/v1/admin/payout-destinations/:id/review'");
  const reviewEnd=server.indexOf("app.post('/api/v1/admin/payouts/:id/review'",reviewStart);
  const review=server.slice(reviewStart,reviewEnd);
  assert.match(review,/owner_account_type/);
  assert.match(review,/paypal_business:'business'/);
  assert.match(review,/payoneer_business:'personal'/);
  assert.match(review,/usdt_trc20:'personal'/);
  const requestStart=server.indexOf("app.post('/api/v1/owner/payouts/alternative'");
  const requestEnd=server.indexOf("app.get('/api/v1/publisher/finance'",requestStart);
  const request=server.slice(requestStart,requestEnd);
  assert.match(request,/owner_account_type/);
  assert.match(request,/destination\.owner_account_type!=='business'/);
  assert.match(request,/destination\.owner_account_type!=='personal'/);
});
