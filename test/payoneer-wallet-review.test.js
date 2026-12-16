import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const app=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
const marketplace=await readFile(new URL('../public/marketplace.js',import.meta.url),'utf8');
const marketplaceHtml=await readFile(new URL('../public/marketplace.html',import.meta.url),'utf8');
const env=await readFile(new URL('../.env.example',import.meta.url),'utf8');

test('Payoneer is Available Soon and cannot be used for live Buyer funding',()=>{
 const methods=server.slice(server.indexOf("app.get('/api/v1/customers/wallet/payment-methods'"),server.indexOf("app.post('/api/v1/customers/wallet/alternative-topups'"));
 assert.doesNotMatch(methods,/payoneer_transfer/);
 assert.match(server,/Payoneer is coming soon and is not available for live payments yet/);
 assert.match(marketplaceHtml,/Payoneer — Available Soon/);
 assert.match(env,/PAYONEER_RECEIVING_ACCOUNT_ENABLED=false/);
});

test('Payoneer confirmation reserves a normalized statement reference before the balanced ledger credit',()=>{
 const start=server.indexOf("app.post('/api/v1/admin/wallet-payments/:id/confirm'");
 const end=server.indexOf("app.post('/api/v1/admin/wallet-payments/:id/late-review'",start);
 const route=server.slice(start,end);
 assert.match(route,/req\.user\.role!=='admin'/);
 assert.match(route,/payerApprovalReference/);
 assert.match(route,/normalizeExternalReference/);
 assert.match(route,/pg_advisory_xact_lock/);
 assert.match(route,/ON CONFLICT\(provider,external_event_id\) DO NOTHING RETURNING/);
 assert.ok(route.indexOf('reservedEvent')<route.indexOf('postBalancedTransaction'));
 assert.match(route,/billing\.payoneer_transfer_confirmed/);
});

test('expired Payoneer transfer evidence is recorded as pending and never auto-credited',()=>{
 const start=server.indexOf("app.post('/api/v1/admin/wallet-payments/:id/late-review'");
 const end=server.indexOf("app.get('/api/v1/admin/wallet-payment-holds'",start);
 const route=server.slice(start,end);
 assert.match(route,/req\.user\.role!=='admin'/);
 assert.match(route,/status='manual_review'/);
 assert.match(route,/verification_status\) VALUES\(\$1,'payoneer_transfer'/);
 assert.match(route,/verification_method,verification_status\) VALUES[\s\S]*'pending'/);
 assert.doesNotMatch(route,/postBalancedTransaction/);
 assert.match(route,/credited:false/);
});

test('Payoneer Owner payouts require the outgoing gate and independently verified Payee ID',()=>{
 assert.match(server,/provider==='payoneer_business'[\s\S]*PAYONEER_OUTGOING_PAYOUT_ENABLED!=='true'[\s\S]*getPayoneerMassPayoutConfig\(\)\.enabled/);
 assert.match(server,/destinationKind=provider==='paypal_business'\?'paypal':provider==='payoneer_business'\?'payoneer':'crypto'/);
 assert.match(server,/caseSensitive:provider==='usdt_trc20'\|\|provider==='usdc_solana'\|\|provider==='payoneer_business'/);
 assert.match(server,/ownership_proof_method==='manual_payoneer_payee_review'/);
 assert.match(server,/Payoneer Mass Payout payee or program eligibility is no longer valid/);
 assert.match(server,/getPayoneerMassPayoutConfig\(\)\.enabled/);
 assert.match(env,/PAYONEER_OUTGOING_PAYOUT_ENABLED=false/);
});

test('retired Wise destinations and settlement accounts cannot be reactivated through Admin routes',()=>{
 assert.match(server,/destination\.provider==='wise_business'&&req\.body\.decision==='verified'/);
 assert.doesNotMatch(server,/expectedOwnerAccountType=\{[^}]*wise_business/);
 assert.match(server,/existingAccount\.provider==='wise_business'[\s\S]*cannot be reactivated/);
 assert.match(server,/payout\?\.payout_provider==='wise_business'[\s\S]*cannot be claimed/);
 assert.match(server,/payout\.payout_provider==='wise_business'[\s\S]*cannot be newly settled/);
 assert.match(server,/app\.post\('\/api\/v1\/admin\/payout-destinations\/:id\/reveal'/);
 assert.match(server,/billing\.payout_destination_identifier_revealed/);
 assert.match(app,/data-destination-reveal/);
});
