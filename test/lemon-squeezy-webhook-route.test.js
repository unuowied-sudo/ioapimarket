import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const routeStart=server.indexOf("app.post('/api/v1/integrations/lemon-squeezy/buyer-webhook'");
const routeEnd=server.indexOf("\napp.post('/api/v1/integrations/settlements/lemon-squeezy/webhook'",routeStart);
const route=server.slice(routeStart,routeEnd);

test('Lemon Squeezy Buyer checkout is exposed only when its provider configuration is complete',()=>{
 assert.match(server,/id:'lemon_squeezy',label:'Lemon Squeezy'/);
 assert.match(server,/createLemonSqueezyCheckout\(/);
 assert.match(server,/LEMON_SQUEEZY_API_KEY/);
 assert.match(server,/LEMON_SQUEEZY_STORE_ID/);
 assert.match(server,/LEMON_SQUEEZY_VARIANT_ID/);
 assert.match(server,/LEMON_SQUEEZY_WEBHOOK_SECRET/);
 assert.match(server,/\/api\/v1\/integrations\/lemon-squeezy\/buyer-webhook/);
});

test('Lemon Squeezy Buyer webhook verifies raw signature and signed event header before any ledger posting',()=>{
 assert.ok(routeStart>=0&&routeEnd>routeStart);
 assert.match(route,/config:\{rawBody:true\}/);
 assert.match(route,/verifyLemonSqueezyWebhook\(req\.rawBody,req\.headers\['x-signature'\],secret\)/);
 assert.match(route,/headerEvent!==eventName/);
 assert.ok(route.indexOf('verifyLemonSqueezyWebhook')<route.indexOf('postBalancedTransaction'));
});

test('Lemon Squeezy Buyer webhook locks the intent and checks intent/store/variant/amount/refund/test-mode/expiry before credit',()=>{
 assert.match(route,/FOR UPDATE/);
 assert.match(route,/validateLemonSqueezyWalletOrder/);
 assert.match(route,/intent\.status!=='pending'/);
 assert.match(route,/intent\.expires_at/);
 assert.match(route,/providerClearingOwnerRef\('lemon_squeezy'\)/);
 assert.match(route,/idempotencyKey:'alt-wallet-topup:'\+intent\.id/);
 assert.match(route,/verification_method,verification_status\).*lemon_squeezy_webhook/);
});

test('signed non-order events are retained for manual review and never credited automatically',()=>{
 const other=route.slice(route.indexOf("if(eventName!=='order_created')"),route.indexOf("const orderId="));
 assert.match(other,/processing_status\) VALUES\('lemon_squeezy'/);
 assert.match(other,/manual_review/);
 assert.doesNotMatch(other,/postBalancedTransaction/);
});

test('Lemon Squeezy checkout intent starts pending so its paid webhook can claim it',()=>{
 const createStart=server.indexOf("app.post('/api/v1/customers/wallet/alternative-topups'");
 const createEnd=server.indexOf("app.post('/api/v1/customers/wallet/alternative-topups/tx'",createStart);
 const create=server.slice(createStart,createEnd);
 assert.match(create,/\['paypal','lemon_squeezy'\]\.includes\(method\)\?'pending':'awaiting_payment'/);
 assert.ok(create.indexOf("method==='lemon_squeezy'")>create.indexOf("INSERT INTO marketplace_alt_payment_intents"));
});

test('Lemon Squeezy checkout is disabled without an absolute HTTPS return URL',()=>{
 assert.match(server,/lemonSqueezyRedirectUrl = process\.env\.LEMON_SQUEEZY_CHECKOUT_REDIRECT_URL/);
 assert.match(server,/lemonSqueezyRedirectUrl\)\),settlement:'webhook_verified'/);
 assert.match(server,/const redirectUrl=lemonSqueezyRedirectUrl/);
});

test('Lemon Squeezy refund and dispute webhooks flag the linked wallet intent for manual review',()=>{
 assert.match(route,/order_refunded','dispute_created','dispute_resolved/);
 assert.match(route,/transaction_reference=\$1 FOR UPDATE/);
 assert.match(route,/status='manual_review'/);
 assert.match(route,/lemon_squeezy_webhook','pending'/);
 assert.match(route,/processing_status\) VALUES\('lemon_squeezy'/);
});
