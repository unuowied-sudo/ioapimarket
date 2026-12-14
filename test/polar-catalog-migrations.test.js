import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const catalogMigration=await readFile(new URL('../sql/migrations/062_polar_catalog_and_subscription_lifecycle.sql',import.meta.url),'utf8');
const purchaseMigration=await readFile(new URL('../sql/migrations/063_polar_marketplace_purchase_intents.sql',import.meta.url),'utf8');
const guardMigration=await readFile(new URL('../sql/migrations/064_polar_catalog_guard_hardening.sql',import.meta.url),'utf8');

test('Polar catalog versions pin immutable product/price IDs, currency, recurrence and lifecycle',()=>{
 assert.match(catalogMigration,/UNIQUE \(catalog_key,version\)/);
 assert.match(catalogMigration,/polar_product_id uuid NOT NULL UNIQUE/);
 assert.match(catalogMigration,/polar_price_id uuid NOT NULL UNIQUE/);
 assert.match(catalogMigration,/currency char\(3\) NOT NULL DEFAULT 'USD' CHECK \(currency='USD'\)/);
 assert.match(catalogMigration,/status text NOT NULL DEFAULT 'draft' CHECK \(status IN \('draft','active','retired','blocked'\)\)/);
 assert.match(catalogMigration,/marketplace_polar_catalog_immutable_guard/);
 assert.match(catalogMigration,/Polar catalog versions are immutable and cannot be deleted/);
 assert.match(catalogMigration,/Polar catalog terms are immutable; create a new catalog version/);
 assert.match(catalogMigration,/marketplace_polar_catalog_one_active_version_idx/);
 assert.match(catalogMigration,/charge_model='subscription' AND recurring_interval IS NOT NULL/);
 assert.match(catalogMigration,/charge_model='one_time' AND recurring_interval IS NULL/);
});

test('Polar subscription lifecycle stores Buyer-bound immutable catalog snapshots and durable event evidence',()=>{
 assert.match(catalogMigration,/customer_id uuid NOT NULL REFERENCES marketplace_customers/);
 assert.match(catalogMigration,/FOREIGN KEY \(catalog_key,catalog_version,charge_model,polar_product_id,polar_price_id,currency,price_amount_minor,recurring_interval,recurring_interval_count\)/);
 assert.match(catalogMigration,/provider_event_id text NOT NULL UNIQUE/);
 assert.match(catalogMigration,/payload_sha256 char\(64\)/);
 assert.match(catalogMigration,/marketplace_polar_subscription_event_immutable_guard/);
 assert.match(catalogMigration,/WHERE status IN \('trialing','active','past_due','paused'\)/);
 assert.match(catalogMigration,/status IN \('incomplete','incomplete_expired','trialing','active','past_due','canceled','unpaid','paused','trial_ended','revoked'\)/);
 assert.doesNotMatch(catalogMigration,/INSERT INTO api_purchase_entitlements|postBalancedTransaction/i);
});

test('Polar marketplace purchase intents are Buyer-scoped, idempotent and manual-review gated',()=>{
 assert.match(purchaseMigration,/customer_id uuid NOT NULL REFERENCES marketplace_customers/);
 assert.match(purchaseMigration,/UNIQUE\(customer_id,idempotency_key\)/);
 assert.match(purchaseMigration,/UNIQUE\(provider_checkout_id\)/);
 assert.match(purchaseMigration,/UNIQUE\(polar_order_id\)/);
 assert.match(purchaseMigration,/status IN \('pending','manual_review','manual_review_verified','failed','expired'\)/);
 assert.match(purchaseMigration,/billing_interval IN \('month','year'\)/);
 assert.doesNotMatch(purchaseMigration,/INSERT INTO api_purchase_entitlements|postBalancedTransaction/i);
});

test('Polar catalog activation approval and lifecycle timestamps cannot be rewritten',()=>{
 assert.match(guardMigration,/CREATE OR REPLACE FUNCTION marketplace_polar_catalog_immutable_guard/);
 assert.match(guardMigration,/Polar catalog activation approval is immutable/);
 assert.match(guardMigration,/Polar catalog activation timestamp is immutable/);
 assert.match(guardMigration,/Polar catalog retirement timestamp is immutable/);
 assert.match(guardMigration,/Retired or blocked Polar catalog versions must be private before status transition/);
 assert.match(guardMigration,/activation requires an approving admin, timestamp and reviewed visibility/);
 assert.match(guardMigration,/Polar catalog versions are immutable and cannot be deleted/);
});


test('Polar catalog marketplace mapping pins listing and plan and verifies matching USD per-skill terms',async()=>{
 const mapping=await readFile(new URL('../sql/migrations/065_polar_catalog_marketplace_plan_mapping.sql',import.meta.url),'utf8');
 assert.match(mapping,/ADD COLUMN listing_id uuid NULL REFERENCES api_listings/);
 assert.match(mapping,/ADD COLUMN plan_id uuid NULL REFERENCES api_listing_plans/);
 assert.match(mapping,/marketplace_polar_catalog_listing_plan_pair_check/);
 assert.match(mapping,/marketplace_polar_catalog_one_active_plan_idx/);
 assert.match(mapping,/plan\.listing_id IS DISTINCT FROM NEW\.listing_id/);
 assert.match(mapping,/plan\.charge_model<>'per_skill'/);
 assert.match(mapping,/plan\.currency<>'USD'/);
 assert.match(mapping,/plan\.price_minor IS DISTINCT FROM NEW\.price_amount_minor/);
 assert.match(mapping,/NEW\.listing_id,NEW\.plan_id/);
});
