import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const migration=await readFile(new URL('../sql/migrations/058_enable_polar_buyer_webhooks.sql',import.meta.url),'utf8');
const clearing=await readFile(new URL('../sql/migrations/057_polar_provider_clearing.sql',import.meta.url),'utf8');
const original=await readFile(new URL('../sql/migrations/017_owner_settlement_providers.sql',import.meta.url),'utf8');
const buyerOriginal=await readFile(new URL('../sql/migrations/018_alternative_wallet_payment_rails.sql',import.meta.url),'utf8');
const idempotency=await readFile(new URL('../sql/migrations/060_polar_checkout_idempotency.sql',import.meta.url),'utf8');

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
