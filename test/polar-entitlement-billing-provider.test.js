import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const migration=await readFile(new URL('../sql/migrations/070_polar_entitlement_billing_provider.sql',import.meta.url),'utf8');

test('existing entitlements remain wallet-funded by default and provider identities are paired',()=>{
 assert.match(migration,/billing_provider text NOT NULL DEFAULT 'wallet'/);
 assert.match(migration,/billing_provider IN \('wallet','polar'\)/);
 assert.match(migration,/billing_provider='wallet' AND polar_subscription_id IS NULL AND polar_catalog_version_id IS NULL/);
 assert.match(migration,/billing_provider='polar' AND polar_subscription_id IS NOT NULL AND polar_catalog_version_id IS NOT NULL/);
});

test('Polar entitlements require exact verified purchase intent, active subscription and immutable catalog mapping',()=>{
 assert.match(migration,/status='manual_review_verified'/);
 assert.match(migration,/polar_order_id IS NOT NULL/);
 assert.match(migration,/polar_order_verified_at IS NOT NULL/);
 assert.match(migration,/subscription\.status<>'active'/);
 assert.match(migration,/subscription\.catalog_version IS DISTINCT FROM catalog\.version/);
 assert.match(migration,/catalog\.plan_id IS DISTINCT FROM NEW\.plan_id/);
 assert.match(migration,/subscription\.provider_created_at IS NULL OR subscription\.provider_created_at>=catalog\.retired_at/);
});

test('entitlement provider identity cannot be switched after creation',()=>{
 assert.match(migration,/Entitlement billing provider and provider identities are immutable/);
 assert.match(migration,/ROW\(NEW\.billing_provider,NEW\.polar_subscription_id,NEW\.polar_catalog_version_id\)/);
});

test('Polar entitlement cannot create local overage or per-call wallet charges',()=>{
 assert.match(migration,/NEW\.overage_enabled IS TRUE OR NEW\.overage_price_minor<>0/);
 assert.match(migration,/NEW\.per_call_price_minor<>0/);
 assert.match(migration,/fixed USD per-skill plan with local overage disabled/);
});

test('only Polar-funded entitlements with exact subscription and catalog may enter Polar usage outbox',()=>{
 assert.match(migration,/entitlement\.billing_provider<>'polar'/);
 assert.match(migration,/entitlement\.polar_subscription_id IS DISTINCT FROM NEW\.polar_subscription_id/);
 assert.match(migration,/entitlement\.polar_catalog_version_id IS DISTINCT FROM NEW\.catalog_version_id/);
});

test('wallet entitlements preserve existing behavior and no payment rails are rewritten',()=>{
 assert.match(migration,/Wallet entitlements cannot carry Polar subscription or catalog identities/);
 assert.match(migration,/DEFAULT 'wallet'/);
 assert.doesNotMatch(migration,/paypal|usdt_trc20|usdt_bep20|usdc_solana|payoneer|lemon_squeezy|wise_business|xendit/i);
});
