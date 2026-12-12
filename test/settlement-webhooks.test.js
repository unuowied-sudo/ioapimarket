import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, generateKeyPairSync, sign } from 'node:crypto';
import { verifyLemonSqueezyWebhook, verifyWiseWebhook, providerWebhookPayloadHash, settlementEventIdentity } from '../src/integrations/settlement-webhooks.js';

test('verifies Lemon Squeezy HMAC-SHA256 against exact raw body',()=>{
 const body='{"meta":{"event_name":"order_created"},"data":{"id":"123"}}';
 const secret='lemon-squeezy-test-secret';
 const signature=createHmac('sha256',secret).update(body).digest('hex');
 assert.equal(verifyLemonSqueezyWebhook(body,signature,secret),true);
 assert.equal(verifyLemonSqueezyWebhook(body+' ',signature,secret),false);
 assert.equal(verifyLemonSqueezyWebhook(body,signature,'wrong-secret'),false);
});
test('verifies Wise RSA-SHA256 signature against raw body',()=>{
 const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
 const body='{"event_type":"transfers#state-change","data":{"resource":{"id":123}}}';
 const signature=sign('RSA-SHA256',Buffer.from(body),privateKey).toString('base64');
 assert.equal(verifyWiseWebhook(body,signature,publicKey.export({type:'spki',format:'pem'})),true);
 assert.equal(verifyWiseWebhook(body+' ',signature,publicKey.export({type:'spki',format:'pem'})),false);
});
test('uses Wise delivery UUID and stable Lemon Squeezy payload identity',()=>{
 const body={meta:{event_name:'order_created'},data:{id:'123'}};
 const hash=providerWebhookPayloadHash(JSON.stringify(body));
 assert.equal(settlementEventIdentity('wise_business',body,'delivery-uuid',hash),'delivery-uuid');
 assert.equal(settlementEventIdentity('lemon_squeezy',body,null,hash),'order_created:123:'+hash);
 assert.equal(settlementEventIdentity('lemon_squeezy',{},null,hash),null);
});
