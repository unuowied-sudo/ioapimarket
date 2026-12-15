import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const adminUi=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
const providerReferences=await readFile(new URL('../src/marketplace/provider-references.js',import.meta.url),'utf8');
const migration=await readFile(new URL('../sql/migrations/056_payout_reconciliation_resolution.sql',import.meta.url),'utf8');
const referenceMigration=await readFile(new URL('../sql/migrations/057_payout_reference_nfkc_uniqueness.sql',import.meta.url),'utf8');

const releaseStart=server.indexOf("app.post('/api/v1/admin/payouts/:id/release-claim'");
const releaseEnd=server.indexOf("app.post('/api/v1/admin/payouts/:id/reveal-destination'",releaseStart);
const release=server.slice(releaseStart,releaseEnd);
const reconcileStart=server.indexOf("app.post('/api/v1/admin/payouts/:id/reconcile'");
const reconcileEnd=server.indexOf("app.post('/api/v1/owner/settlement-accounts'",reconcileStart);
const reconcile=server.slice(reconcileStart,reconcileEnd);
const claimStart=server.indexOf("app.post('/api/v1/admin/payouts/:id/claim'");
const claimEnd=server.indexOf("app.post('/api/v1/admin/payouts/:id/release-claim'",claimStart);
const claim=server.slice(claimStart,claimEnd);

test('reconciliation migration records hold provenance and two-person resolution',()=>{
 assert.match(migration,/reconciliation_hold_created_by uuid REFERENCES admin_users/);
 assert.match(migration,/reconciliation_hold_previous_executor uuid REFERENCES admin_users/);
 assert.match(migration,/reconciliation_resolved_by uuid REFERENCES admin_users/);
 assert.match(migration,/reconciliation_outcome IN \('not_sent','paid'\)/);
 assert.match(migration,/WHERE status='reconciliation_hold'/);
});

test('uncertain execution claim release records hold creator, previous executor and evidence',()=>{
 assert.match(release,/status='reconciliation_hold'/);
 assert.match(release,/reconciliation_hold_created_by=\$2/);
 assert.match(release,/reconciliation_hold_previous_executor=\$5/);
 assert.match(release,/reconciliation_hold_evidence_reference=\$3/);
 assert.match(release,/billing\.payout_execution_claim_released/);
});

test('failed settlement records the executor as hold creator and prior executor',()=>{
 const settleStart=server.indexOf("app.post('/api/v1/admin/payouts/:id/settle'");
 const settleEnd=server.indexOf("app.post('/api/v1/admin/payouts/:id/reconcile'",settleStart);
 const settle=server.slice(settleStart,settleEnd);
 assert.match(settle,/reconciliation_hold_created_by=\$3/);
 assert.match(settle,/reconciliation_hold_previous_executor=\$3/);
 assert.match(settle,/reconciliation_hold_evidence_reference=\$2/);
 assert.match(settle,/provider_reference=COALESCE\(\$5,provider_reference\)/);
 assert.match(settle,/failurePayoutSnapshot=req\.body\.status==='failed'\?/);
 assert.match(settle,/failurePayoutSnapshot\.payout_provider!==payout\.payout_provider/);
 assert.match(settle,/Payout provider changed or payout disappeared during failure evidence validation/);
 assert.match(settle,/failurePayoutSnapshot\?\.payout_provider==='paypal_business'\)failureProviderBatchReference/);
 assert.match(settle,/reconciliation_provider_batch_reference=\$6/);
});

test('only a new administrator can resolve a hold, distinct from reviewer, prior executor and hold creator',()=>{
 assert.match(reconcile,/snapshot\.reconciliation_hold_created_by/);
 assert.match(reconcile,/snapshot\.reconciliation_hold_previous_executor/);
 assert.match(reconcile,/snapshot\.reviewed_by/);
 assert.match(reconcile,/includes\(req\.user\.id\)/);
 assert.match(reconcile,/legacy hold lacks complete reviewer\/executor provenance/);
 assert.match(reconcile,/payout\.provider_reference!==snapshot\.provider_reference/);
 assert.match(reconcile,/payout\.reconciliation_provider_batch_reference!==snapshot\.reconciliation_provider_batch_reference/);
});

test('not-sent resolution returns to approved without releasing reserved funds',()=>{
 assert.match(reconcile,/decision==='not_sent'/);
 assert.match(reconcile,/status='approved',reconciliation_resolved_by=\$1/);
 assert.match(reconcile,/reconciliation_outcome='not_sent'/);
 assert.match(reconcile,/reservedFundsRetained:true/);
 assert.match(reconcile,/returnedToApprovedQueue:true/);
 assert.match(reconcile,/payout with an external transfer reference cannot be declared not sent/);
 assert.match(reconcile,/Resolution requires a new independent evidence reference/);
});

test('paid resolution verifies exact PayPal item or on-chain transfer and posts balanced ledger settlement',()=>{
 assert.match(reconcile,/verifyPayPalPayoutBatch\(\{batchId:req\.body\.providerReference,senderItemId:snapshot\.id/);
 assert.match(reconcile,/providerBatchReference=checked\.batchId\|\|req\.body\.providerReference/);
 assert.match(reconcile,/snapshot\.reconciliation_provider_batch_reference/);
 assert.match(reconcile,/verifyOwnerCryptoPayoutOnChain\(snapshot\.id,req\.body\.transactionHash,req\.user\.id,true\)/);
 assert.match(reconcile,/Bank transfer reference does not match the reference recorded when the payout entered hold/);
 assert.match(reconcile,/Payoneer item or batch reference does not match the evidence recorded when the payout entered hold/);
 assert.match(reconcile,/postBalancedTransaction\(client,\{idempotencyKey:'payout-paid:'/);
 assert.match(reconcile,/reconciliation_outcome='paid'/);
 assert.match(reconcile,/Payout provider reference or transaction hash has already been used/);
});

test('reconciliation execution remains separated from reviewer, previous executor and resolver',()=>{
 assert.match(claim,/payout\.reviewed_by,payout\.settled_by,payout\.reconciliation_hold_created_by,payout\.reconciliation_hold_previous_executor,payout\.reconciliation_resolved_by/);
 assert.match(claim,/includes\(req\.user\.id\)/);
 assert.match(server,/payout\.reconciliation_hold_previous_executor===req\.user\.id/);
});

test('admin UI exposes evidence-backed not-sent and paid reconciliation decisions',()=>{
 assert.match(adminUi,/data-payout-reconcile="not_sent"/);
 assert.match(adminUi,/data-payout-reconcile="paid"/);
 assert.match(adminUi,/data-payout-reconcile-evidence/);
 assert.match(adminUi,/data-payout-reconcile-note/);
 assert.match(adminUi,/reveal\+settle\+reconciliation/);
 assert.doesNotMatch(adminUi,/reveal\+settle\+held\+reconciliation/);
 assert.match(adminUi,/const claimBlocked=/);
 assert.match(adminUi,/const canResolveHold=/);
 assert.match(adminUi,/\/api\/v1\/admin\/payouts\/\x27\+encodeURIComponent\(id\)\+\x27\/reconcile/);
});

test('claiming a payout excludes every prior reviewer, settlement actor and reconciliation participant',()=>{
 assert.match(claim,/settled_by/);
 assert.match(claim,/payout\.settled_by/);
 assert.match(claim,/reconciliation_hold_created_by/);
 assert.match(claim,/reconciliation_hold_previous_executor/);
 assert.match(claim,/reconciliation_resolved_by/);
});

test('not-sent reconciliation revalidates destination and beneficiary under row locks before returning to approved',()=>{
 const notSent=reconcile.slice(reconcile.indexOf("if(req.body.decision==='not_sent'){",reconcile.indexOf("const payout=(await client.query")));
 assert.match(notSent,/marketplace_payout_destinations[\s\S]*FOR UPDATE/);
 assert.match(notSent,/destination\.status!=='verified'/);
 assert.match(notSent,/payout\.payout_provider/);
 assert.match(notSent,/marketplace_owner_profiles[\s\S]*FOR UPDATE/);
 assert.match(notSent,/developer_profiles[\s\S]*FOR UPDATE/);
 assert.match(notSent,/profile\.verification_status!=='verified'/);
 assert.ok(notSent.indexOf("FOR UPDATE")<notSent.indexOf("SET status='approved'"));
});

test('global payout reference uniqueness also canonicalizes Unicode compatibility variants at the database boundary',()=>{
 assert.match(referenceMigration,/normalize\(trim\(provider_reference\), NFKC\)/);
 assert.match(referenceMigration,/marketplace_payout_provider_reference_nfkc_uq/);
 assert.match(referenceMigration,/Unicode-equivalent payout provider references already exist/);
 assert.match(providerReferences,/normalize\('NFKC'\)/);
});
