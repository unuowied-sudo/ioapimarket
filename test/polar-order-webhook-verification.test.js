import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const migration=await readFile(new URL('../sql/migrations/061_polar_paid_order_verification.sql',import.meta.url),'utf8');
const start=server.indexOf("app.post('/api/v1/integrations/polar/webhook'");
const end=server.indexOf("app.post('/api/v1/integrations/settlements/lemon-squeezy/webhook'",start);
const route=server.slice(start,end);
const paidStart=route.indexOf("body.type==='order.paid'");
const paidEnd=route.indexOf("return {accepted:true",paidStart);
const paidBranch=route.slice(paidStart,paidEnd);

test('Polar order.paid events are checked against the authoritative Orders API before being marked verified',()=>{
 assert.ok(paidStart>=0&&paidEnd>paidStart);
 assert.match(paidBranch,/fetchPolarOrder\(/);
 assert.match(paidBranch,/verifyPolarPaidOrder\(/);
 assert.match(paidBranch,/POLAR_PRODUCT_ID/);
 assert.match(paidBranch,/provider_reference/);
 assert.match(paidBranch,/customer_id/);
 assert.match(paidBranch,/amount_minor/);
 assert.match(paidBranch,/billingReason:'subscription_create'/);
 assert.match(paidBranch,/subscriptionId:order\.subscription_id/);
});

test('Polar paid-order verification re-locks and revalidates the intent before persisting the order link',()=>{
 assert.match(paidBranch,/BEGIN/);
 assert.match(paidBranch,/FOR UPDATE/);
 assert.match(paidBranch,/locked\.provider_reference===snapshot\.provider_reference/);
 assert.match(paidBranch,/locked\.polar_order_id===data\.id/);
 assert.match(paidBranch,/polar_order_verified_at=COALESCE\(polar_order_verified_at,now\(\)\)/);
 assert.match(paidBranch,/polar_subscription_id=COALESCE\(polar_subscription_id,\$3\)/);
 assert.match(paidBranch,/related_order_id=\$1/);
 assert.match(paidBranch,/finally\{client\.release\(\);\}/);
});

test('Duplicate Polar paid-order deliveries can retry transient API failures without creating duplicate settlement credits',()=>{
 assert.match(paidBranch,/body\.type==='order\.paid'\)/);
 assert.doesNotMatch(paidBranch,/body\.type==='order\.paid'&&inserted\.rowCount/);
 assert.match(paidBranch,/snapshot\?\.polar_order_id===data\.id/);
 assert.match(paidBranch,/UPDATE marketplace_provider_webhook_events SET related_order_id=\$1,processing_status='manual_review'/);
 assert.match(route,/let processing='manual_review',retryWebhook=false/);
 assert.match(route,/catch\(error\)\{retryWebhook=true/);
 assert.match(route,/if\(retryWebhook\)return reply\.code\(503\)/);
});

test('Verified Polar orders remain in manual review and cannot credit a wallet or seller ledger automatically',()=>{
 assert.match(paidBranch,/status='manual_review'/);
 assert.match(paidBranch,/processing='manual_review_verified'/);
 assert.doesNotMatch(paidBranch,/postBalancedTransaction|ensureBillingAccount|wallet_credit|seller_payable|owner_payable/);
});

test('Polar order IDs are unique per Polar intent and verification timestamps are persisted without financial side effects',()=>{
 assert.match(migration,/ADD COLUMN IF NOT EXISTS polar_order_id uuid/);
 assert.match(migration,/ADD COLUMN IF NOT EXISTS polar_order_verified_at timestamptz/);
 assert.match(migration,/UNIQUE INDEX IF NOT EXISTS marketplace_alt_payment_intents_polar_order_id_uq/);
 assert.match(migration,/WHERE payment_method='polar' AND polar_order_id IS NOT NULL/);
 assert.match(migration,/not proof of internal wallet settlement/);
});
