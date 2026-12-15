import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const migration=await readFile(new URL('../sql/migrations/067_polar_retired_catalog_usage_guard.sql',import.meta.url),'utf8');

test('Retiring a Polar catalog does not interrupt existing active subscriptions',()=>{
 assert.match(migration,/catalog\.status NOT IN \('active','retired'\)/);
 assert.match(migration,/catalog\.status='retired'/);
 assert.match(migration,/subscription\.provider_created_at>=catalog\.retired_at/);
 assert.match(migration,/catalog\.visibility<>'private'/);
});

test('Retired catalog cannot authorize a new subscription or a blocked subscription',()=>{
 assert.match(migration,/catalog\.status NOT IN \('active','retired'\)/);
 assert.match(migration,/subscription\.status<>'active'/);
 assert.match(migration,/subscription\.provider_created_at IS NULL/);
});

test('Buyer, listing, plan, product, price, successful usage and immutable event checks remain enforced',()=>{
 assert.match(migration,/usage_row\.outcome<>'success'/);
 assert.match(migration,/entitlement\.customer_id IS DISTINCT FROM NEW\.customer_id/);
 assert.match(migration,/entitlement\.plan_id IS DISTINCT FROM NEW\.plan_id/);
 assert.match(migration,/subscription\.customer_id IS DISTINCT FROM NEW\.customer_id/);
 assert.match(migration,/subscription\.polar_product_id IS DISTINCT FROM catalog\.polar_product_id/);
 assert.match(migration,/subscription\.polar_price_id IS DISTINCT FROM catalog\.polar_price_id/);
 assert.match(migration,/Polar usage outbox event identity and payload are immutable/);
});
