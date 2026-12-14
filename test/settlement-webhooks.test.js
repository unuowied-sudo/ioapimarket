import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { verifyLemonSqueezyWebhook, providerWebhookPayloadHash, settlementEventIdentity } from '../src/integrations/settlement-webhooks.js';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');

test('verifies Lemon Squeezy HMAC-SHA256 against exact raw body',()=>{
 const body='{"meta":{"event_name":"order_created"},"data":{"id":"123"}}';
 const secret='lemon-squeezy-test-secret';
 const signature=createHmac('sha256',secret).update(body).digest('hex');
 assert.equal(verifyLemonSqueezyWebhook(body,signature,secret),true);
 assert.equal(verifyLemonSqueezyWebhook(body+' ',signature,secret),false);
 assert.equal(verifyLemonSqueezyWebhook(body,signature,'wrong-secret'),false);
});

test('Lemon Squeezy accepts distinct updates for the same event type and resource',()=>{
 const first={meta:{event_name:'subscription_updated'},data:{id:'sub_123',attributes:{status:'active'}}};
 const second={meta:{event_name:'subscription_updated'},data:{id:'sub_123',attributes:{status:'paused'}}};
 const firstHash=providerWebhookPayloadHash(JSON.stringify(first));
 const secondHash=providerWebhookPayloadHash(JSON.stringify(second));
 assert.notEqual(firstHash,secondHash);
 assert.notEqual(settlementEventIdentity('lemon_squeezy',first,null,firstHash),settlementEventIdentity('lemon_squeezy',second,null,secondHash));
});

test('Lemon Squeezy exact redelivery keeps the same event identity',()=>{
 const body={meta:{event_name:'subscription_created'},data:{id:'sub_456'}};
 const raw=JSON.stringify(body),hash=providerWebhookPayloadHash(raw);
 assert.equal(settlementEventIdentity('lemon_squeezy',body,null,hash),settlementEventIdentity('lemon_squeezy',JSON.parse(raw),null,hash));
});

test('Lemon Squeezy event identity fails closed without a valid payload hash',()=>{
 const body={meta:{event_name:'subscription_updated'},data:{id:'sub_123'}};
 assert.equal(settlementEventIdentity('lemon_squeezy',body,null,null),null);
 assert.equal(settlementEventIdentity('lemon_squeezy',body,null,'invalid'),null);
});

test('Payoneer webhook route stays disabled until the PT has the exact provider callback signature contract',()=>{
 assert.equal(server.includes('/api/v1/integrations/settlements/wise-business/webhook'),false);
 assert.equal(server.includes('/api/v1/integrations/settlements/payoneer-business/webhook'),false);
 assert.doesNotMatch(server,/verifyWiseWebhook|verifyPayoneerWebhook/);
});
