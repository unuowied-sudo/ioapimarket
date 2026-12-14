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
 assert.match(route,/!\['pending','awaiting_payment'\]\.includes\(intent\.status\)/);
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

test('refund, subscription-refund and dispute events create persistent wallet holds',()=>{
 assert.match(route,/order_refunded','subscription_payment_refunded','dispute_created','dispute_resolved/);
 assert.match(route,/attributes\?\.order_id/);
 assert.match(route,/pg_advisory_xact_lock\(hashtext\(\$1\),hashtext\(\$2\)\)/);
 assert.match(route,/INSERT INTO marketplace_wallet_payment_holds/);
 assert.match(route,/ON CONFLICT\(provider,external_event_id\) DO NOTHING/);
});

test('Lemon Squeezy exception webhook rejects replay of an event ID with altered payload',()=>{
 assert.match(route,/webhookInsert\.rowCount/);
 assert.match(route,/priorWebhook\.event_type!==eventName/);
 assert.match(route,/timingSafeEqual\(incoming,stored\)/);
});

test('wallet purchase and metered MCP calls reject active payment holds under the same lock',()=>{
 const holdQuery="marketplace_wallet_payment_holds WHERE customer_id=$1 AND currency=$2 AND status='active'";
 assert.equal(server.split(holdQuery).length-1,2);
 assert.match(server,/reply\.code\(423\)/);
 assert.match(server,/code:-32007/);
 assert.match(server,/pg_advisory_xact_lock\(hashtext\(\$1\),hashtext\(\$2\)\)/);
});
test('refund and dispute holds require matching configured Lemon Squeezy store and test/live mode',()=>{
 assert.match(route,/eventStoreMatches=String\(eventAttributes\.store_id/);
 assert.match(route,/eventModeMatches=typeof eventAttributes\.test_mode==='boolean'/);
 assert.match(route,/&&eventStoreMatches&&eventModeMatches/);
});

test('refund/dispute holds require the signed event order ID to match the credited wallet intent',()=>{
 assert.match(route,/String\(linkedIntent\.transaction_reference\|\|''\)===linkedOrderId/);
});
