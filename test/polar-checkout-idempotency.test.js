import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const buyer=await readFile(new URL('../public/marketplace.js',import.meta.url),'utf8');
const migration=await readFile(new URL('../sql/migrations/060_polar_checkout_idempotency.sql',import.meta.url),'utf8');

const start=server.indexOf("app.post('/api/v1/customers/wallet/alternative-topups'");
const end=server.indexOf("app.post('/api/v1/customers/wallet/alternative-topups/tx'",start);
const topup=server.slice(start,end);
const hookStart=server.indexOf("app.post('/api/v1/integrations/polar/webhook'");
const hookEnd=server.indexOf("app.post('/api/v1/integrations/settlements/lemon-squeezy/webhook'",hookStart);
const webhook=server.slice(hookStart,hookEnd);

test('Polar checkout requires a canonical Buyer-scoped idempotency key and a provider-specific unique intent index',()=>{
 assert.match(topup,/Idempotency-Key/);
 assert.match(topup,/polar_idempotency_key/);
 assert.match(topup,/ON CONFLICT\(customer_id,polar_idempotency_key\) WHERE payment_method='polar' AND polar_idempotency_key IS NOT NULL DO NOTHING/);
 assert.match(topup,/Previous Polar checkout attempt is closed; submit again with a new Idempotency-Key/);
 assert.match(migration,/UNIQUE INDEX IF NOT EXISTS marketplace_alt_payment_intents_polar_idempotency_idx/);
 assert.match(migration,/ON marketplace_alt_payment_intents\(customer_id,polar_idempotency_key\)/);
});

test('A replay returns the existing checkout or reconciliation state instead of creating another provider checkout',()=>{
 assert.match(topup,/if\(!rows\[0\]&&isPolar\)/);
 assert.match(topup,/if\(prior\.checkout_url\)return reply\.code\(200\)/);
 assert.match(topup,/return reply\.code\(202\)\.send\(\{id:prior\.id/);
 assert.ok(topup.includes("definiteRejection?'failed':'manual_review'"));
 assert.match(topup,/Polar checkout outcome is uncertain/);
});

test('Signed checkout.created webhook recovery links only the exact Buyer, product, amount, currency and internal intent',()=>{
 assert.match(webhook,/body\.type==='checkout\.created'/);
 assert.match(webhook,/data\.product_id===process\.env\.POLAR_PRODUCT_ID/);
 assert.match(webhook,/data\.currency==='usd'/);
 assert.match(webhook,/data\.amount>=1000&&data\.amount<=99999999/);
 assert.match(webhook,/metadata\.iom_payment_intent_id/);
 assert.match(webhook,/data\.external_customer_id/);
 assert.match(webhook,/provider_reference IS NULL OR provider_reference=\$1/);
 assert.match(webhook,/checkout_url IS NULL OR checkout_url=\$2/);
 assert.match(webhook,/polar_checkout_recovered_from_webhook/);
 assert.doesNotMatch(webhook,/postBalancedTransaction|wallet_credit|owner_payable/);
});

test('Buyer UI persists the Polar idempotency key, handles reconciliation-pending and validates Polar resume URLs',()=>{
 assert.match(buyer,/polarTopupIdempotency/);
 assert.match(buyer,/Idempotency-Key/);
 assert.match(buyer,/result\.reconciliationRequired/);
 assert.match(buyer,/url\.hostname==='polar\.sh'\|\|url\.hostname\.endsWith\('\.polar\.sh'\)/);
 assert.match(buyer,/new Idempotency-Key/);\n assert.match(buyer,/\['polar','paypal','lemon_squeezy'\]\.includes\(item\.payment_method\)/);
});
