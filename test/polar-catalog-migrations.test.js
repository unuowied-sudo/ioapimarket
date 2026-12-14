import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const migration062=await readFile(new URL('../sql/migrations/062_polar_marketplace_purchase_intents.sql',import.meta.url),'utf8');
const migration063=await readFile(new URL('../sql/migrations/063_polar_catalog_and_subscriptions.sql',import.meta.url),'utf8');
const migration064=await readFile(new URL('../sql/migrations/064_polar_catalog_immutability_guard.sql',import.meta.url),'utf8');

test('Polar marketplace purchase intents are Buyer-scoped, idempotent and manual-review gated',()=>{
 assert.match(migration062,/customer_id uuid NOT NULL REFERENCES marketplace_customers/);
 assert.match(migration062,/UNIQUE\(customer_id,idempotency_key\)/);
 assert.match(migration062,/UNIQUE\(provider_checkout_id\)/);
 assert.match(migration062,/UNIQUE\(polar_order_id\)/);
 assert.match(migration062,/status IN \('pending','manual_review','manual_review_verified','failed','expired'\)/);
 assert.match(migration062,/billing_interval IN \('month','year'\)/);
 assert.doesNotMatch(migration062,/INSERT INTO api_purchase_entitlements|postBalancedTransaction/i);
});

test('Polar catalog versions pin immutable product/price IDs, currency and recurrence',()=>{
 assert.match(migration063,/UNIQUE\(catalog_key,version\)/);
 assert.match(migration063,/polar_product_id uuid NOT NULL UNIQUE/);
 assert.match(migration063,/polar_price_id uuid NOT NULL UNIQUE/);
 assert.match(migration063,/currency text NOT NULL DEFAULT 'USD' CHECK\(currency='USD'\)/);
 assert.match(migration063,/status IN \('draft','active','retired','blocked'\)/);
 assert.match(migration063,/charge_model='subscription'.*recurring_interval IS NOT NULL/s);
 assert.match(migration063,/charge_model='one_time'.*recurring_interval IS NULL/s);
});

test('Polar subscription history is idempotent, Buyer-bound and protected against duplicate active plans',()=>{
 assert.match(migration063,/provider_event_id text NOT NULL UNIQUE/);
 assert.match(migration063,/payload_sha256 char\(64\)/);
 assert.match(migration063,/customer_id uuid NOT NULL REFERENCES marketplace_customers/);
 assert.match(migration063,/FOREIGN KEY\(catalog_key,catalog_version\)/);
 assert.match(migration063,/last_event_id text NOT NULL REFERENCES marketplace_polar_subscription_events/);
 assert.match(migration063,/WHERE status IN \('trialing','active','past_due','paused'\)/);
 assert.match(migration063,/status IN \('incomplete','incomplete_expired','trialing','active','past_due','canceled','unpaid','paused','trial_ended','revoked'\)/);
 assert.doesNotMatch(migration063,/INSERT INTO api_purchase_entitlements|postBalancedTransaction/i);
});

test('Polar catalog terms cannot be edited or deleted and lifecycle transitions are constrained',()=>{
 assert.match(migration064,/CREATE UNIQUE INDEX IF NOT EXISTS marketplace_polar_catalog_one_active_version_uq/);
 assert.match(migration064,/BEFORE UPDATE OR DELETE ON marketplace_polar_catalog_versions/);
 assert.match(migration064,/Polar catalog versions are immutable and cannot be deleted/);
 assert.match(migration064,/Polar catalog commercial terms are immutable; create a new version/);
 assert.match(migration064,/OLD\.status='draft' AND NEW\.status IN \('active','blocked'\)/);
 assert.match(migration064,/OLD\.status='active' AND NEW\.status IN \('retired','blocked'\)/);
 assert.match(migration064,/OLD\.visibility='draft' AND NEW\.visibility IN \('private','public'\)/);
});
