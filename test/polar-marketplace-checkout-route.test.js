import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const polar=await readFile(new URL('../src/integrations/polar.js',import.meta.url),'utf8');
const marketplace=await readFile(new URL('../public/marketplace.js',import.meta.url),'utf8');
const marketplaceHtml=await readFile(new URL('../public/marketplace.html',import.meta.url),'utf8');
const start=server.indexOf("app.post('/api/v1/customers/orders/polar-checkout'");
const end=server.indexOf("app.post('/api/v1/customers/orders'",start);
const route=server.slice(start,end);
const webhookStart=server.indexOf("app.post('/api/v1/integrations/polar/webhook'");
const webhookEnd=server.indexOf("\napp.post('/api/v1/integrations/settlements/lemon-squeezy/webhook'",webhookStart);
const webhook=server.slice(webhookStart,webhookEnd);

test('Polar marketplace checkout requires a Buyer-selected listing plan and never uses global monthly/annual product IDs',()=>{
 assert.ok(start>=0&&end>start);
 assert.match(route,/required:\['listingId','planId','idempotencyKey'\]/);
 assert.match(route,/getMarketplaceCustomer\(req\)/);
 assert.match(route,/plan\.charge_model!=='per_skill'/);
 assert.match(route,/plan\.currency!=='USD'/);
 assert.match(route,/No published Polar catalog version matches this exact plan price/);
 assert.doesNotMatch(route,/POLAR_MONTHLY_PRODUCT_ID|POLAR_ANNUAL_PRODUCT_ID/);
});

test('Polar marketplace checkout binds active public catalog version, fixed product and exact price to a durable intent',()=>{
 assert.match(route,/c\.status='active' AND c\.visibility='public'/);
 assert.match(route,/c\.listing_id=\$1 AND c\.plan_id=\$2/);
 assert.match(route,/c\.price_amount_minor=p\.price_minor/);
 assert.match(route,/c\.recurring_interval=p\.billing_interval/);
 assert.match(route,/catalog_version_id/);
 assert.match(route,/polarPriceId:catalog\.polar_price_id/);
 assert.match(route,/ensurePolarCustomer\(/);
 assert.match(route,/createPolarCheckout\(/);
 assert.match(route,/priceId:intent\.pricing_snapshot\.polarPriceId/);
 assert.doesNotMatch(route,/INSERT INTO marketplace_ledger_entries|INSERT INTO api_purchase_entitlements|postBalancedTransaction/);
});

test('Polar checkout and paid-order webhooks verify exact product-price identity before manual review',()=>{
 assert.match(webhook,/purchase\.pricing_snapshot\?\.polarPriceId===data\.product_price_id/);
 assert.match(webhook,/priceId:purchase\.pricing_snapshot\?\.polarPriceId/);
 assert.match(webhook,/status='manual_review_verified'/);
 assert.match(polar,/priceId!==null&&body\.product_price_id!==priceId/);
 assert.match(polar,/Array\.isArray\(order\.items\)&&order\.items\.length===1/);
 assert.match(polar,/order\.items\[0\]\?\.product_price_id===priceId/);
 assert.match(polar,/order\.refunded_amount===0/);
 assert.doesNotMatch(webhook,/postBalancedTransaction|grant.*entitlement/i);
});

test('Buyer UI offers direct Polar only for eligible USD per-skill plans and persists idempotency across retries',()=>{
 assert.match(marketplace,/function polarPurchaseIdempotency\(listingId,planId\)/);
 assert.match(marketplace,/iom-polar-purchase:/);
 assert.match(marketplace,/directPolar=Boolean\(plan&&plan\.charge_model==='per_skill'&&plan\.currency==='USD'\)/);
 assert.match(marketplace,/purchase-method-wrap/);
 assert.match(marketplace,/polar-checkout/);
 assert.match(marketplace,/previous Polar checkout attempt is closed/);
 assert.match(marketplace,/url\.protocol!=='https:'/);
 assert.match(marketplace,/Polar checkout returned\. Payment must still pass server-side order verification/);
 assert.match(marketplaceHtml,/id="purchase-method-wrap"/);
 assert.match(marketplaceHtml,/value="polar">Polar\.sh direct checkout/);
});

test('all Fastify routes are registered before the server starts listening',()=>{
 const listenIndex=server.indexOf('await app.listen');
 assert.ok(listenIndex>0);
 const afterListen=[...server.matchAll(/app\.(?:get|post|put|patch|delete)\('/g)].filter(match=>match.index>listenIndex);
 assert.deepEqual(afterListen,[]);
});
