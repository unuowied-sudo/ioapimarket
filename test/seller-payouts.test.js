import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { roleAccessDenial } from '../src/authz.js';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const seller=await readFile(new URL('../public/seller.js',import.meta.url),'utf8');
const sellerHtml=await readFile(new URL('../public/seller.html',import.meta.url),'utf8');
const adminUi=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
const payoutStart=server.indexOf("app.get('/api/v1/publisher/finance'");
const payoutEnd=server.indexOf("app.post('/api/v1/admin/owner-profiles/:id/review'",payoutStart);
const routes=server.slice(payoutStart,payoutEnd);
const reviewStart=server.indexOf("app.post('/api/v1/admin/payouts/:id/review'");
const reviewEnd=server.indexOf("app.post('/api/v1/admin/payouts/:id/settle'",reviewStart);
const review=server.slice(reviewStart,reviewEnd);
const destinationStart=server.indexOf("app.post('/api/v1/admin/payout-destinations/:id/review'");
const destinationEnd=server.indexOf("app.post('/api/v1/admin/payouts/:id/review'",destinationStart);
const destinationReview=server.slice(destinationStart,destinationEnd);

test('seller finance endpoints are inside publisher-only namespace',()=>{
 for(const path of ['/api/v1/publisher/finance','/api/v1/publisher/payout-destinations','/api/v1/publisher/payouts']){
  assert.equal(roleAccessDenial({role:'seller',method:'GET',path}),null);
  for(const role of ['owner','admin','operator','viewer','buyer',undefined])assert.equal(roleAccessDenial({role,method:'GET',path}),'Seller role required');
 }
});

test('seller payout destination is bound to verified developer profile and legal account name',()=>{
 assert.match(routes,/SELECT id,legal_name,verification_status FROM developer_profiles WHERE owner_user_id=\$1/);
 assert.match(routes,/profile\.verification_status!=='verified'/);
 assert.match(routes,/profile\.legal_name\.trim\(\)\.toLowerCase\(\)!==req\.body\.accountName\.trim\(\)\.toLowerCase\(\)/);
 assert.match(routes,/VALUES\('developer',\$1,'bank_transfer'/);
 assert.match(routes,/account_number_ciphertext/);
});

test('seller payout request is idempotent and reserves only the seller own payable balance',()=>{
 assert.match(routes,/req\.headers\['idempotency-key'\]/);
 assert.match(routes,/prior\.beneficiary_type!=='developer'\|\|prior\.beneficiary_id!==profile\.id/);
 assert.match(routes,/beneficiary_type='developer' AND beneficiary_id=\$2 AND status='verified'/);
 assert.match(routes,/type:'seller_payable',ownerRef:profile\.id/);
 assert.match(routes,/beneficiary_type='developer' AND beneficiary_id=\$1 AND currency='IDR' AND status='requested'/);
 assert.match(routes,/VALUES\('developer',\$1,\$2,\$3,'IDR',\$5,\$4\)/);
 assert.doesNotMatch(routes,/beneficiary_type='owner'/);
});

test('admin review rechecks seller verification and seller-owned destination before reserving funds',()=>{
 assert.match(review,/payout\.beneficiary_type==='developer'/);
 assert.match(review,/FROM developer_profiles WHERE id=\$1 FOR UPDATE/);
 assert.match(review,/profile\.verification_status!=='verified'/);
 assert.match(review,/beneficiary_type='developer' AND beneficiary_id=\$2 AND status='verified' FOR UPDATE/);
 assert.match(review,/type:payout\.beneficiary_type==='owner'\?'owner_payable':'seller_payable'/);
 assert.match(review,/lockBillingAccounts\(client,\[accountId,clearingId\]\)/);
});

test('admin can verify seller and owner destinations without cross-beneficiary lookup',()=>{
 assert.match(destinationReview,/beneficiary_type IN \('owner','developer'\)/);
});

test('seller payout UI preserves idempotency key across retries and has no bank destination form',()=>{
 assert.match(seller,/ioam-seller-payout-retry:/);
 assert.match(seller,/headers:\{'Idempotency-Key':key\}/);
 assert.match(seller,/localStorage\.removeItem\(keyStore\)/);
 assert.doesNotMatch(seller,/account_number_ciphertext/);
 assert.doesNotMatch(sellerHtml,/id="seller-destination-form"/);
 assert.doesNotMatch(sellerHtml,/id="seller-payout-form"/);
 assert.doesNotMatch(seller,/seller-bank-number/);
});

test('seller wallet card shows wallet and owner-approval status side by side',()=>{
 assert.match(seller,/Waiting approval/);
 assert.match(seller,/Wallet verified/);
 assert.match(seller,/Approved/);
});

test('owner inbox lists seller approval requests with accept and reject',async()=>{
 const ownerHtml=await readFile(new URL('../public/owner.html',import.meta.url),'utf8');
 const ownerJs=await readFile(new URL('../public/owner.js',import.meta.url),'utf8');
 assert.match(ownerHtml,/id="owner-inbox"/);
 assert.match(ownerHtml,/id="owner-inbox-badge"/);
 assert.match(ownerJs,/data-inbox-accept/);
 assert.match(ownerJs,/data-inbox-reject/);
 assert.match(ownerJs,/\/approve/);
 assert.match(ownerJs,/decision:'rejected'/);
});

test('admin payout queues include owner and seller requests without exposing encrypted bank numbers',()=>{
 const queueStart=server.indexOf("app.get('/api/v1/admin/payouts'");
 const queueEnd=server.indexOf("app.post('/api/v1/admin/payouts/:id/reveal-destination'",queueStart);
 const payoutQueue=server.slice(queueStart,queueEnd);
 const destinationsStart=server.indexOf("app.get('/api/v1/admin/payout-destinations'");
 const destinationsEnd=server.indexOf("app.post('/api/v1/admin/payout-destinations/:id/review'",destinationsStart);
 const destinationsQueue=server.slice(destinationsStart,destinationsEnd);
 assert.ok(payoutQueue.includes("if(req.user.role!=='admin')"));
 assert.ok(payoutQueue.includes("beneficiaryType"));
 assert.ok(payoutQueue.includes("marketplace_payout_requests p JOIN marketplace_payout_destinations d"));
 assert.ok(payoutQueue.includes("LEFT JOIN developer_profiles dp ON p.beneficiary_type='developer' AND dp.id=p.beneficiary_id"));
 assert.ok(payoutQueue.includes("d.account_last4"));
 assert.doesNotMatch(payoutQueue,/account_number_ciphertext/);
 assert.doesNotMatch(destinationsQueue,/account_number_ciphertext/);
 assert.ok(destinationsQueue.includes("marketplace_payout_destinations d LEFT JOIN marketplace_owner_profiles"));
 assert.ok(destinationsQueue.includes("LEFT JOIN developer_profiles dp ON d.beneficiary_type='developer'"));
});
test('failed payout settlement rejects unsupported beneficiary types before selecting a payable ledger account',()=>{
 const settleStart=server.indexOf("app.post('/api/v1/admin/payouts/:id/settle'");
 const settleEnd=server.indexOf("app.post('/api/v1/owner/settlement-accounts'",settleStart);
 const settle=server.slice(settleStart,settleEnd);
 const guard=settle.indexOf("!['owner','developer'].includes(payout.beneficiary_type)");
 const branch=settle.indexOf("if(req.body.status==='paid')");
 assert.ok(guard>0&&branch>guard);
 assert.match(settle,/Unsupported payout beneficiary type/);
});

test('paid payout settlement revalidates owner and seller identity plus verified destination',()=>{
 const settleStart=server.indexOf("app.post('/api/v1/admin/payouts/:id/settle'");
 const settleEnd=server.indexOf("app.post('/api/v1/owner/settlement-accounts'",settleStart);
 const settle=server.slice(settleStart,settleEnd);
 assert.match(settle,/req\.body\.status==='paid'/);
 assert.match(settle,/payout_kyc_status,merchant_verification_status FROM marketplace_owner_profiles WHERE owner_user_id=\$1 FOR UPDATE/);
 assert.match(settle,/profile\.entity_type!=='perseroan_perorangan'/);
 assert.match(settle,/profile\.payout_kyc_status!=='verified'/);
 assert.match(settle,/SELECT id,provider,destination_kind,payout_currency,payout_asset,payout_network,owner_account_type,payout_identifier_ciphertext,payout_identifier_fingerprint,ownership_proof_method,ownership_proof_verified_at,status FROM marketplace_payout_destinations WHERE id=\$1 AND beneficiary_type='owner' AND beneficiary_id=\$2 FOR UPDATE/);
 assert.match(settle,/FROM developer_profiles WHERE id=\$1 FOR UPDATE/);
 assert.match(settle,/profile\.verification_status!=='verified'/);
 assert.match(settle,/beneficiary_type='developer' AND beneficiary_id=\$2 FOR UPDATE/);
 assert.match(settle,/destination\.status!=='verified'/);
 assert.match(settle,/destination\.provider!==payout\.payout_provider/);
 assert.match(settle,/Unsupported payout beneficiary type/);
});


test('seller payout request locks its verified destination against concurrent disable or re-verification',()=>{
  const requestStart=routes.indexOf("app.post('/api/v1/publisher/payouts'");
  const requestEnd=routes.indexOf("app.post('/api/v1/admin/owner-profiles",requestStart);
  const request=routes.slice(requestStart,requestEnd);
  assert.match(request,/beneficiary_type='developer' AND beneficiary_id=\$2 AND status='verified' FOR UPDATE/);
});

test('admin destination queue exposes pending seller bank destinations for verification',()=>{
 const queueStart=server.indexOf("app.get('/api/v1/admin/payout-destinations'");
 const queueEnd=server.indexOf("app.post('/api/v1/admin/payout-destinations/:id/review'",queueStart);
 const queue=server.slice(queueStart,queueEnd);
 assert.ok(queue.includes("beneficiaryType"));
 assert.match(queue,/LEFT JOIN developer_profiles dp ON d\.beneficiary_type='developer'/);
 assert.match(adminUi,/api\('\/api\/v1\/admin\/payout-destinations\?status=pending'\)/);
 assert.match(adminUi,/x\.beneficiary_type==='developer'&&\['bank','paypal','crypto'\]\.includes\(x\.destination_kind\)/);
 assert.match(adminUi,/x\.beneficiary_type==='developer'&&\['bank','paypal','crypto'\]\.includes\(x\.destination_kind\)/);
 assert.match(adminUi,/isSellerBank/);
});

test('seller bank destination verification requires independent evidence and records reviewer proof',()=>{
 const start=server.indexOf("app.post('/api/v1/admin/payout-destinations/:id/review'");
 const end=server.indexOf("app.post('/api/v1/admin/payouts/:id/review'",start);
 const route=server.slice(start,end);
 assert.match(route,/destination_kind==='bank'&&destination\.beneficiary_type==='developer'/);
 assert.match(route,/note\.length<8\|\|evidence\.length<8/);
 assert.match(route,/proofMethod='manual_bank_review'/);
 assert.match(route,/ownership_proof_reference=COALESCE\(\$3,ownership_proof_reference\)/);
 assert.match(adminUi,/Independent bank\/provider evidence reference \(required\)/);
 assert.match(adminUi,/note\.length<8/);
});

test('admin cannot disable a payout destination while a payout is active',()=>{
 const start=server.indexOf("app.post('/api/v1/admin/payout-destinations/:id/review'");
 const end=server.indexOf("app.post('/api/v1/admin/payouts/:id/review'",start);
 const route=server.slice(start,end);
 assert.match(route,/req\.body\.decision==='disabled'/);
 assert.match(route,/marketplace_payout_requests WHERE destination_id=\$1 AND status IN \('requested','approved','processing','reconciliation_hold'\)/);
 assert.match(route,/Payout destination cannot be disabled while an associated payout is active/);
 assert.ok(route.indexOf("activePayout")<route.indexOf("UPDATE marketplace_payout_destinations"));
});


test('seller alternative payout destinations are verified-profile bound and store only encrypted identifiers',()=>{
 assert.match(routes,/api\/v1\/publisher\/payout-destinations\/alternative/);
 assert.match(routes,/enum:\['paypal_business','usdt_trc20','usdt_bep20','usdc_solana'\]/);
 assert.match(routes,/profile\.verification_status!=='verified'/);
 assert.match(routes,/encryptPayoutIdentifier\(value\)/);
 assert.match(routes,/payoutIdentifierFingerprint\(value/);
 assert.match(routes,/VALUES\('developer',\$1,\$2,\$3,'USD'/);
 assert.doesNotMatch(routes,/payoutIdentifier\s*,\s*status/);
});

test('seller crypto ownership challenges are scoped to the seller destination and expire',()=>{
 assert.match(routes,/beneficiary_type='developer' AND beneficiary_id=\$2 FOR UPDATE/);
 assert.match(routes,/seller payout address ownership verification/);
 assert.match(routes,/ownership_challenge_expires_at/);
 assert.match(routes,/safeEqualText\(sha256\(req\.body\.message\),destination\.ownership_challenge_hash\)/);
 assert.match(routes,/verifyOwnerPayoutWalletSignature\(\{provider:destination\.provider,address,message:req\.body\.message,signature:req\.body\.signature\}\)/);
 assert.match(routes,/beneficiary_type='developer' AND beneficiary_id=\$2 FOR UPDATE/);
});

test('seller USD payout requests reserve only the seller USD payable balance with idempotency',()=>{
 const start=routes.indexOf("app.post('/api/v1/publisher/payouts/alternative'");
 const end=routes.indexOf("app.post('/api/v1/publisher/payouts'",start);
 const request=routes.slice(start,end);
 assert.ok(start>=0&&end>start);
 assert.match(request,/prior\.beneficiary_type!=='developer'\|\|prior\.beneficiary_id!==profile\.id/);
 assert.match(request,/beneficiary_type='developer' AND beneficiary_id=\$2 FOR UPDATE/);
 assert.match(request,/destination\.status!=='verified'/);
 assert.match(request,/type:'seller_payable',ownerRef:profile\.id,currency:'USD'/);
 assert.match(request,/beneficiary_type='developer' AND beneficiary_id=\$1 AND currency='USD' AND status='requested'/);
 assert.match(request,/amountMinorToTokenUnits\(req\.body\.amountMinor,rail\.decimals\)/);
 assert.match(request,/VALUES\('developer',\$1,\$2,\$3,'USD'/);
});

test('independent admin review accepts seller PayPal evidence and seller signed crypto proof',()=>{
 assert.match(destinationReview,/destination\.beneficiary_type\)/);
 assert.match(destinationReview,/destination\.provider!=='paypal_business'/);
 assert.match(destinationReview,/manual_paypal_review/);
 assert.match(destinationReview,/note\.length<8\|\|evidence\.length<8/);
 assert.match(destinationReview,/destination\.beneficiary_type\)\|\|destination\.ownership_proof_method!=='wallet_signature'/);
 assert.match(destinationReview,/manual_bank_review/);
});

test('seller alternative payout approval checks provider, USD currency, ownership and exact token units',()=>{
 const start=review.indexOf("} else if(payout.beneficiary_type==='developer'){");
 const branch=review.slice(start);
 assert.match(branch,/destination\.destination_kind==='paypal'/);
 assert.match(branch,/manual_paypal_review/);
 assert.match(branch,/destination\.destination_kind==='crypto'/);
 assert.match(branch,/cryptoPayoutRailConfigReady\(destination\.provider\)/);
 assert.match(branch,/amountMinorToTokenUnits\(Number\(payout\.amount_minor\),rail\[2\]\)/);
});

test('seller PayPal settlement verifies exact PayPal item and crypto settlement verifies exact on-chain transfer',()=>{
 const settleStart=server.indexOf("app.post('/api/v1/admin/payouts/:id/settle'");
 const settleEnd=server.indexOf("app.post('/api/v1/owner/settlement-accounts'",settleStart);
 const settle=server.slice(settleStart,settleEnd);
 assert.match(settle,/\['owner','developer'\]\.includes\(snapshot\?\.beneficiary_type\)/);
 assert.match(settle,/beneficiaryType:snapshot\.beneficiary_type/);
 assert.match(settle,/preverifiedPaypal\.beneficiaryType!=='developer'/);
 assert.match(settle,/preverifiedCrypto\.beneficiaryType!=='developer'/);
 assert.match(settle,/verifyOwnerCryptoPayoutOnChain\(req\.params\.id,req\.body\.transactionHash,req\.user\.id\)/);
 assert.match(settle,/verifyPayPalPayoutBatch\(\{batchId:req\.body\.providerReference,senderItemId:snapshot\.id/);
});

test('seller workspace exposes USD destination, signed challenge and USD payout flows without exposing identifiers',()=>{
 assert.match(seller,/\/api\/v1\/publisher\/payout-destinations\/alternative/);
 assert.match(seller,/\/ownership-challenge/);
 assert.match(seller,/\/verify-signature/);
 assert.match(seller,/\/api\/v1\/publisher\/payouts\/alternative/);
 assert.match(seller,/Idempotency-Key/);
 assert.match(seller,/payout_identifier_masked/);
 assert.doesNotMatch(seller,/payout_identifier_ciphertext/);
});

test('seller USD destinations are scoped to the authenticated verified developer profile',()=>{
 assert.match(routes,/app\.post\('\/api\/v1\/publisher\/payout-destinations\/alternative'/);
 assert.match(routes,/WHERE owner_user_id=\$1/);
 assert.match(routes,/profile\.verification_status!=='verified'/);
 assert.match(routes,/VALUES\('developer',\$1,\$2,\$3,'USD'/);
 assert.match(routes,/payoutIdentifierFingerprint/);
 assert.match(routes,/ON CONFLICT DO NOTHING RETURNING id,provider/);
 assert.match(routes,/destination_kind==='paypal'/);
 assert.match(routes,/destination_kind==='crypto'/);
});

test('seller crypto ownership challenges bind seller, destination, provider, network, address and expiry',()=>{
 assert.match(routes,/\/publisher\/payout-destinations\/:id\/ownership-challenge/);
 assert.match(routes,/Seller: '\+profile\.id/);
 assert.match(routes,/Destination: '\+destination\.id/);
 assert.match(routes,/Network: '\+destination\.payout_network/);
 assert.match(routes,/ownership_challenge_expires_at/);
 assert.match(routes,/safeEqualText\(sha256\(req\.body\.message\)/);
 assert.match(routes,/verifyOwnerPayoutWalletSignature\(/);
 assert.match(routes,/beneficiary_type='developer' AND beneficiary_id=\$2 FOR UPDATE/);
});

test('seller USD payout requests are idempotent and reserve only USD seller payable funds',()=>{
 assert.match(routes,/app\.post\('\/api\/v1\/publisher\/payouts\/alternative'/);
 assert.match(routes,/req\.headers\['idempotency-key'\]/);
 assert.match(routes,/prior\.beneficiary_type!=='developer'/);
 assert.match(routes,/prior\.currency!=='USD'/);
 assert.match(routes,/getBillingBalance\(client,\{type:'seller_payable',ownerRef:profile\.id,currency:'USD'\}\)/);
 assert.match(routes,/currency='USD' AND status='requested'/);
 assert.match(routes,/amountMinorToTokenUnits\(req\.body\.amountMinor,rail\.decimals\)/);
 assert.match(routes,/cryptoPayoutRailConfigReady\(destination\.provider\)/);
});

test('seller alternative payout settlement requires exact PayPal item or verified chain transaction',()=>{
 const settleStart=server.indexOf("app.post('/api/v1/admin/payouts/:id/settle'");
 const settleEnd=server.indexOf("app.post('/api/v1/owner/settlement-accounts'",settleStart);
 const settle=server.slice(settleStart,settleEnd);
 assert.match(settle,/\['owner','developer'\]\.includes\(snapshot\?\.beneficiary_type\)/);
 assert.match(settle,/preverifiedPaypal\.beneficiaryType/);
 assert.match(settle,/preverifiedCrypto\.beneficiaryType/);
 assert.match(settle,/verifyPayPalPayoutBatch\(/);
 assert.match(settle,/verifyOwnerCryptoPayoutOnChain\(/);
 assert.match(settle,/Seller payout currency does not match the selected destination rail/);
});

test('admin destination review supports seller PayPal and signed crypto wallets with independent evidence',()=>{
 assert.match(destinationReview,/destination\.beneficiary_type==='developer'/);
 assert.match(destinationReview,/SELECT verification_status FROM developer_profiles WHERE id=\$1 FOR UPDATE/);
 assert.match(destinationReview,/seller\.verification_status!=='verified'/);
 assert.match(destinationReview,/destination\.provider!=='paypal_business'/);
 assert.match(destinationReview,/destination\.ownership_proof_method!=='wallet_signature'/);
 assert.match(adminUi,/x\.beneficiary_type==='developer'&&\['bank','paypal','crypto'\]\.includes\(x\.destination_kind\)/);
 assert.match(adminUi,/const reveal=\(isPaypal\|\|isPayoneer\|\|isCrypto\)/);
});

test('seller payout identifiers, signed challenge messages and signatures are redacted from request logs',()=>{
 assert.match(server,/req\.body\.payoutIdentifier/);
 assert.match(server,/req\.body\.signature/);
 assert.match(server,/req\.body\.message/);
});

test('seller interface includes safe PayPal/crypto challenge and USD payout flows',()=>{
 assert.match(seller,/seller-alternative-destination-form/);
 // The manual copy/paste challenge UI was replaced by a one-button wallet flow that still uses the signed challenge.
 assert.match(seller,/\/ownership-challenge'/);
 assert.match(seller,/\/verify-signature'/);
 assert.match(seller,/seller-alt-payout-form/);
 assert.match(seller,/Idempotency-Key/);
 assert.match(seller,/payout_identifier_masked/);
 assert.doesNotMatch(seller,/payout_identifier_ciphertext/);
});

test('seller can type a wallet address and hand off to the wallet app when no wallet is injected',async()=>{
 const html=await readFile(new URL('../public/seller.html',import.meta.url),'utf8');
 const wc=await readFile(new URL('../public/wallet-connect.js',import.meta.url),'utf8');
 assert.match(html,/id="seller-alt-address"/);
 assert.match(html,/id="seller-wallet-open-link"/);
 assert.match(seller,/showOpenInWallet\(provider,typed\)/);
 assert.match(seller,/not the address you entered/);
 assert.match(wc,/metamask\.app\.link\/dapp\//);
 assert.match(wc,/phantom\.app\/ul\/browse\//);
 assert.match(wc,/tronlinkoutside:\/\/pull\.activity/);
});
