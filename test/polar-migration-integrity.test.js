import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const migration=await readFile(new URL('../sql/migrations/058_enable_polar_buyer_webhooks.sql',import.meta.url),'utf8');
const clearing=await readFile(new URL('../sql/migrations/057_polar_provider_clearing.sql',import.meta.url),'utf8');
const original=await readFile(new URL('../sql/migrations/017_owner_settlement_providers.sql',import.meta.url),'utf8');
const buyerOriginal=await readFile(new URL('../sql/migrations/018_alternative_wallet_payment_rails.sql',import.meta.url),'utf8');
const idempotency=await readFile(new URL('../sql/migrations/060_polar_checkout_idempotency.sql',import.meta.url),'utf8');
const catalog=await readFile(new URL('../sql/migrations/062_polar_catalog_and_subscription_lifecycle.sql',import.meta.url),'utf8');

test('Polar is added to the existing Buyer payment method constraint without removing historical Wise compatibility',()=>{
 assert.match(migration,/DROP CONSTRAINT IF EXISTS marketplace_alt_payment_intents_payment_method_check/);
 assert.match(migration,/CHECK\(payment_method IN \('polar','paypal','lemon_squeezy','usdt_trc20','usdt_bep20','usdc_solana','payoneer_transfer','wise_transfer'\)\)/);
 assert.match(migration,/historical only/i);
 assert.match(buyerOriginal,/payment_method text NOT NULL CHECK\(payment_method IN/);
});

test('Polar is added to the provider webhook inbox constraint and keeps the existing HMAC scheme',()=>{
 assert.match(migration,/DROP CONSTRAINT IF EXISTS marketplace_provider_webhook_events_provider_check/);
 assert.match(migration,/CHECK\(provider IN \('polar','lemon_squeezy','payoneer_business','wise_business'\)\)/);
 assert.match(original,/signature_scheme IN \('hmac_sha256','rsa_sha256'\)/);
 assert.match(clearing,/00000000-0000-4000-8000-000000000009/);
});


test('Polar checkout idempotency is Buyer-scoped and unique only for Polar intents',()=>{
 assert.match(idempotency,/ADD COLUMN IF NOT EXISTS polar_idempotency_key uuid/);
 assert.match(idempotency,/UNIQUE INDEX IF NOT EXISTS marketplace_alt_payment_intents_polar_idempotency_idx/);
 assert.match(idempotency,/ON marketplace_alt_payment_intents\(customer_id,polar_idempotency_key\)/);
 assert.match(idempotency,/WHERE payment_method='polar' AND polar_idempotency_key IS NOT NULL/);
});


test('Polar catalog versions are immutable and subscriptions are pinned to exact catalog terms',()=>{
 assert.match(catalog,/CREATE TABLE marketplace_polar_catalog_versions/);
 assert.match(catalog,/UNIQUE \(catalog_key,version\)/);
 assert.match(catalog,/polar_product_id uuid NOT NULL UNIQUE/);
 assert.match(catalog,/polar_price_id uuid NOT NULL UNIQUE/);
 assert.match(catalog,/Polar catalog terms are immutable; create a new catalog version/);
 assert.match(catalog,/CREATE UNIQUE INDEX marketplace_polar_catalog_one_active_version_idx/);
 assert.match(catalog,/CHECK \(status<>'draft' OR visibility='draft'\)/);
 assert.match(catalog,/FOREIGN KEY \(catalog_key,catalog_version,charge_model,polar_product_id,polar_price_id,currency,price_amount_minor,recurring_interval,recurring_interval_count\)/);
});

test('Polar subscription event evidence is idempotent and finalized event facts cannot be rewritten',()=>{
 assert.match(catalog,/CREATE TABLE marketplace_polar_subscriptions/);
 assert.match(catalog,/polar_subscription_id uuid NOT NULL UNIQUE/);
 assert.match(catalog,/customer_id uuid NOT NULL REFERENCES marketplace_customers\(id\)/);
 assert.match(catalog,/CREATE UNIQUE INDEX marketplace_polar_subscriptions_one_current_per_sku_idx/);
 assert.match(catalog,/status IN \('trialing','active','past_due','paused'\)/);
 assert.match(catalog,/CREATE TABLE marketplace_polar_subscription_events/);
 assert.match(catalog,/provider_event_id text NOT NULL UNIQUE/);
 assert.match(catalog,/payload_sha256 char\(64\) NOT NULL/);
 assert.match(catalog,/Polar subscription event evidence is immutable/);
 assert.match(catalog,/Finalized Polar subscription events cannot be reopened/);
});
