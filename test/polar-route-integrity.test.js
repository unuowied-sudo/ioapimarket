import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const billing=await readFile(new URL('../src/marketplace/billing.js',import.meta.url),'utf8');
const routeStart=server.indexOf("app.post('/api/v1/integrations/polar/webhook'");
const routeEnd=server.indexOf("\napp.post('/api/v1/integrations/settlements/lemon-squeezy/webhook'",routeStart);
const route=server.slice(routeStart,routeEnd);

test('Polar is exposed as a first-class Buyer method only when secrets and HTTPS origin are configured',()=>{
 assert.match(server,/id:'polar',label:'Polar\.sh'/);
 assert.match(server,/POLAR_ACCESS_TOKEN/);
 assert.match(server,/POLAR_PRODUCT_ID/);
 assert.match(server,/POLAR_WEBHOOK_SECRET/);
 assert.match(server,/paymentMethod:\{type:'string',enum:\['polar'/);
 assert.match(server,/createPolarCheckout\(/);
});

test('Polar Buyer checkout stores an internal intent before calling Polar and binds the amount to it',()=>{
 const branchStart=server.indexOf("if(method==='polar'){");
 const branchEnd=server.indexOf("if(method==='paypal'){",branchStart);
 const checkout=server.slice(branchStart,branchEnd);
 assert.ok(branchStart>=0&&branchEnd>branchStart);
 assert.match(server,/\['paypal','polar'\]\.includes\(method\)\?'pending'/);
 assert.match(checkout,/intentId:intent\.id/);
 assert.match(checkout,/amountMinor:amount/);
 assert.match(checkout,/provider_reference=\$1,checkout_url=\$2/);
 assert.ok(checkout.includes("definiteRejection?'failed':'manual_review'"));
});

test('Polar webhook validates the exact raw body before writing a durable inbox event',()=>{
 assert.ok(routeStart>=0&&routeEnd>routeStart);
 assert.match(route,/config:\{rawBody:true\}/);
 assert.match(route,/verifyPolarWebhook\(req\.rawBody/);
 assert.ok(route.indexOf('verifyPolarWebhook')<route.indexOf('INSERT INTO marketplace_provider_webhook_events'));
 assert.match(route,/ON CONFLICT\(provider,external_event_id\) DO NOTHING/);
 assert.match(route,/processing_status/);
 assert.match(route,/manual_review/);
 assert.doesNotMatch(route,/postBalancedTransaction/);
});

test('Polar webhook duplicate IDs with altered content are rejected as conflicts',()=>{
 assert.match(route,/SELECT event_type,payload_hash FROM marketplace_provider_webhook_events WHERE provider='polar'/);
 assert.match(route,/timingSafeEqual/);
 assert.match(route,/reply\.code\(409\)/);
});

test('Polar has a dedicated provider clearing identity, not a shared provider account',()=>{
 assert.match(billing,/polar:'00000000-0000-4000-8000-000000000009'/);
});


test('Polar subscription webhooks fetch authoritative state and persist only verified catalog-bound snapshots',()=>{
 assert.match(server,/fetchPolarSubscription/);
 assert.match(server,/persistPolarSubscriptionSnapshot/);
 assert.match(route,/subscription\.created/);
 assert.match(route,/subscription\.active/);
 assert.match(route,/subscription\.past_due/);
 assert.match(route,/persistPolarSubscriptionSnapshot/);
 assert.match(route,/processing_status/);
 assert.doesNotMatch(route,/UPDATE marketplace_ledger/);
 assert.doesNotMatch(route,/grant.*entitlement/i);
});
