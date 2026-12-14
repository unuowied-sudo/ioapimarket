import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const migration=await readFile(new URL('../sql/migrations/062_polar_marketplace_purchase_intents.sql',import.meta.url),'utf8');

const checkoutStart=server.indexOf("app.post('/api/v1/customers/orders/polar-checkout'");
const checkoutEnd=server.indexOf("app.post('/api/v1/customers/orders'",checkoutStart);
const checkoutRoute=server.slice(checkoutStart,checkoutEnd);
const webhookStart=server.indexOf("app.post('/api/v1/integrations/polar/webhook'");
const webhookEnd=server.indexOf("app.post('/api/v1/integrations/settlements/lemon-squeezy/webhook'",webhookStart);
const webhook=server.slice(webhookStart,webhookEnd);

test('Polar marketplace checkout is authenticated and accepts only server-resolved listing and plan identifiers',()=>{
 assert.ok(checkoutStart>=0&&checkoutEnd>checkoutStart);
 assert.match(checkoutRoute,/getMarketplaceCustomer\(req\)/);
 assert.match(checkoutRoute,/additionalProperties:false/);
 assert.match(checkoutRoute,/required:\['listingId','idempotencyKey'\]/);
 assert.doesNotMatch(checkoutRoute,/req\.body\.(amount|price|currency|developerId|productId)/);
 assert.match(checkoutRoute,/l\.status='approved'/);
 assert.match(checkoutRoute,/d\.verification_status='verified'/);
});

test('Polar direct marketplace checkout is restricted to paid USD monthly or annual subscriptions within provider limits',()=>{
 assert.match(checkoutRoute,/pricing\.model!=='subscription'/);
 assert.match(checkoutRoute,/\['month','year'\]/);
 assert.match(checkoutRoute,/pricing\.currency!=='USD'/);
 assert.match(checkoutRoute,/POLAR_MONTHLY_PRODUCT_ID/);
 assert.match(checkoutRoute,/POLAR_ANNUAL_PRODUCT_ID/);
 assert.match(checkoutRoute,/polarProductId/);
 assert.match(checkoutRoute,/fetchPolarProduct\(/);
 assert.match(checkoutRoute,/verifyPolarRecurringProduct\(/);
 assert.match(checkoutRoute,/amount<1\|\|amount>99999999/);
 assert.match(checkoutRoute,/included_calls/);
 assert.match(webhook,/expectedRecurringInterval:purchase\.billing_interval/);
});

test('Polar checkout has buyer-scoped idempotency and blocks duplicate active or unresolved subscriptions',()=>{
 assert.match(migration,/UNIQUE\(customer_id,idempotency_key\)/);
 assert.match(checkoutRoute,/ON CONFLICT\(customer_id,idempotency_key\) DO NOTHING/);
 assert.match(checkoutRoute,/intent\.request_hash!==requestHash/);
 assert.match(checkoutRoute,/An active package already exists/);
 assert.match(checkoutRoute,/idempotency_key<>\$3/);
 assert.match(checkoutRoute,/awaiting reconciliation/);
 assert.match(checkoutRoute,/status IN \('manual_review','manual_review_verified'\) OR provider_checkout_id IS NOT NULL OR expires_at>now\(\)/);
 assert.match(checkoutRoute,/previous Polar checkout attempt is closed/);
});

test('Checkout creation persists an intent before contacting Polar and uncertain outcomes remain held for reconciliation',()=>{
 assert.match(checkoutRoute,/INSERT INTO marketplace_polar_purchase_intents/);
 assert.ok(checkoutRoute.indexOf("COMMIT")<checkoutRoute.indexOf("createPolarCheckout("));
 assert.match(checkoutRoute,/nextStatus=definiteRejection\?'failed':'manual_review'/);
 assert.match(checkoutRoute,/reconciliationRequired:true/);
 assert.doesNotMatch(checkoutRoute,/postBalancedTransaction|INSERT INTO api_purchase_entitlements|UPDATE api_purchase_entitlements/);
});

test('Polar webhook recovers direct checkout and verifies the authoritative paid order against the locked purchase snapshot',()=>{
 assert.match(webhook,/FROM marketplace_polar_purchase_intents WHERE id=\$1/);
 assert.match(webhook,/provider_checkout_id/);
 assert.match(webhook,/data\.checkout_id/);
 assert.match(webhook,/checkout_id_recovered_from_order:true/);
 assert.match(webhook,/fetchPolarOrder\(/);
 assert.match(webhook,/verifyPolarPaidOrder\(/);
 assert.match(webhook,/FOR UPDATE/);
 assert.match(webhook,/polar_order_verified_at/);
 assert.match(webhook,/status='manual_review_verified'/);
});

test('Verified Polar subscription purchase does not activate entitlements or post financial credits automatically',()=>{
 assert.doesNotMatch(webhook,/postBalancedTransaction|ensureBillingAccount|wallet_credit|seller_payable|owner_payable|INSERT INTO api_purchase_entitlements/);
 assert.match(migration,/manual_review/);
 assert.match(migration,/no entitlement or ledger posting is created here/i);
});

const marketplaceJs=await readFile(new URL('../public/marketplace.js',import.meta.url),'utf8');
const marketplaceHtml=await readFile(new URL('../public/marketplace.html',import.meta.url),'utf8');

test('Marketplace UI offers Polar only for USD per-skill plans and preserves wallet purchase as an alternative',()=>{
 assert.match(marketplaceHtml,/id="purchase-method-wrap"/);
 assert.match(marketplaceHtml,/option value="wallet"/);
 assert.match(marketplaceHtml,/option value="polar"/);
 assert.match(marketplaceJs,/plan\.charge_model==='per_skill'&&plan\.currency==='USD'/);
 assert.match(marketplaceJs,/purchase-method/);
 assert.match(marketplaceJs,/iom-polar-purchase:/);
 assert.match(marketplaceJs,/localStorage\.setItem\(storageKey,key\)/);
 assert.match(marketplaceJs,/customers\/orders\/polar-checkout/);
 assert.match(marketplaceHtml,/Buyer wallet balance/);
});

test('Polar browser return is not treated as proof of payment or immediate entitlement activation',()=>{
 assert.match(marketplaceJs,/polar_purchase/);
 assert.match(marketplaceJs,/server-side order verification and settlement review/);
 assert.doesNotMatch(marketplaceJs,/Polar checkout returned[^;]*API calls are now available/);
});
