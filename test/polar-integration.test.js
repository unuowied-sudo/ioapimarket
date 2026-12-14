import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {buildPolarCheckoutPayload,createPolarCheckout,verifyPolarWebhook,polarWebhookEventIdentity,polarWebhookPayloadHash} from '../src/integrations/polar.js';

const intentId='123e4567-e89b-42d3-a456-426614174000';
const customerId='123e4567-e89b-42d3-a456-426614174001';
const productId='123e4567-e89b-42d3-a456-426614174002';
const input={productId,amountMinor:2500,intentId,customerId,email:'buyer@example.com',successUrl:'https://market.example/marketplace?payment=complete',returnUrl:'https://market.example/marketplace'};

test('Polar checkout payload binds exact amount, product, buyer, and internal intent',()=>{
 const payload=buildPolarCheckoutPayload(input);
 assert.deepEqual(payload.products,[productId]);
 assert.equal(payload.amount,2500);
 assert.equal(payload.currency,'usd');
 assert.equal(payload.allow_discount_codes,false);
 assert.equal(payload.external_customer_id,customerId);
 assert.equal(payload.metadata.iom_payment_intent_id,intentId);
 assert.equal(payload.metadata.iom_payment_provider,'polar');
 assert.match(payload.success_url,/checkout_id=\{CHECKOUT_ID\}/);
});

test('Polar recurring subscriptions can use low prices without changing the wallet top-up minimum',()=>{
 const low=buildPolarCheckoutPayload({...input,amountMinor:1,minimumAmountMinor:1});
 assert.equal(low.amount,1);
 assert.throws(()=>buildPolarCheckoutPayload({...input,amountMinor:1}));
});

test('Polar checkout rejects malformed IDs, amounts, email, and unsafe redirects',()=>{
 for(const patch of [{productId:'x'},{intentId:'not-uuid'},{customerId:'x'},{amountMinor:999},{amountMinor:100000000},{amountMinor:1000000000},{email:'bad'},{successUrl:'javascript:alert(1)'},{returnUrl:'https://x.example/#frag'}])
  assert.throws(()=>buildPolarCheckoutPayload({...input,...patch}));
});

test('Polar checkout API accepts only verified official Polar checkout URLs and matching amounts',async()=>{
 const fake=async(url,options)=>{
  assert.equal(url,'https://api.polar.sh/v1/checkouts');
  const payload=JSON.parse(options.body);
  assert.equal(payload.amount,2500);
  return {ok:true,json:async()=>({id:'123e4567-e89b-42d3-a456-426614174003',url:'https://buy.polar.sh/checkout/abc',status:'open',currency:'usd',amount:2500,product_id:productId})};
 };
 const result=await createPolarCheckout({...input,accessToken:'p'.repeat(32),fetchImpl:fake});
 assert.equal(result.checkoutId,'123e4567-e89b-42d3-a456-426614174003');
 await assert.rejects(()=>createPolarCheckout({...input,accessToken:'p'.repeat(32),fetchImpl:async()=>({ok:true,json:async()=>({id:'123e4567-e89b-42d3-a456-426614174003',url:'https://evil.example/checkout',status:'open',currency:'usd',amount:2500,product_id:productId})})}));
 await assert.rejects(()=>createPolarCheckout({...input,accessToken:'p'.repeat(32),fetchImpl:async()=>({ok:true,json:async()=>({id:'123e4567-e89b-42d3-a456-426614174003',url:'https://buy.polar.sh/checkout/abc',status:'open',currency:'usd',amount:1,product_id:productId})})}));
});

function headersFor(rawBody,secret,id='msg_123',timestamp=String(1790035200),standard=false){
 const key=standard?Buffer.from(secret.slice(6),'base64'):Buffer.from(secret,'utf8');
 const signature=createHmac('sha256',key).update(id+'.'+timestamp+'.'+rawBody).digest('base64');
 return {'webhook-id':id,'webhook-timestamp':timestamp,'webhook-signature':'v1,'+signature};
}

test('verifies Polar legacy raw-body HMAC with the full whsec secret',()=>{
 const raw='{"foo":"bar"}',secret='whsec_legacyPolarToken',headers=headersFor(raw,secret);
 assert.equal(verifyPolarWebhook(raw,headers,secret,{now:1790035200}),true);
 assert.equal(verifyPolarWebhook(raw+' ',headers,secret,{now:1790035200}),false);
 assert.equal(verifyPolarWebhook(raw,headers,'whsec_wrongPolarToken',{now:1790035200}),false);
});

test('verifies legacy Polar endpoint secrets using the polar_whs_ prefix',()=>{
 const raw='{"legacy":true}',secret='polar_whs_legacySigningSecretValue';
 const headers=headersFor(raw,secret,'msg_legacy','1790035200');
 assert.equal(verifyPolarWebhook(raw,headers,secret,{now:1790035200}),true);
});

test('verifies Polar Standard Webhooks key format and supports multiple v1 signatures',()=>{
 const key=Buffer.from('0123456789abcdef0123456789abcdef');
 const secret='whsec_'+key.toString('base64');
 const raw='{"order":"paid"}',headers=headersFor(raw,secret,'msg_456','1790035200',true);
 headers['webhook-signature']='v0,invalid '+headers['webhook-signature'];
 assert.equal(verifyPolarWebhook(raw,headers,secret,{now:1790035200}),true);
});

test('Polar webhook rejects missing headers, stale timestamps, malformed signatures and oversized replay windows',()=>{
 const raw='{}',secret='whsec_legacyPolarToken',headers=headersFor(raw,secret);
 assert.equal(verifyPolarWebhook(raw,{},secret,{now:1790035200}),false);
 assert.equal(verifyPolarWebhook(raw,{...headers,'webhook-timestamp':'1'},secret,{now:1790035200}),false);
 assert.equal(verifyPolarWebhook(raw,{...headers,'webhook-signature':'v1,not-base64!'},secret,{now:1790035200}),false);
 assert.equal(verifyPolarWebhook(raw,headers,secret,{now:1790035200,toleranceSeconds:9999}),false);
});

test('Polar webhook event identity is the delivery ID and payload hashes preserve exact bytes',()=>{
 const headers={'webhook-id':'msg_123'};
 assert.equal(polarWebhookEventIdentity(headers),'msg_123');
 assert.equal(polarWebhookEventIdentity({}),null);
 assert.notEqual(polarWebhookPayloadHash('{"a":1}'),polarWebhookPayloadHash('{ "a":1}'));
});
