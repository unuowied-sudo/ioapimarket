import test from 'node:test';
import assert from 'node:assert/strict';
import { signPaymentWebhook, verifyPaymentWebhook, hashPaymentWebhook } from '../src/integrations/payment-webhook.js';

const secret='test-only-secret-with-at-least-thirty-two-bytes';
const body='{"event":"payment.succeeded","reference":"ord_123"}';
const timestamp='1797033600';

test('accepts a valid timestamped HMAC-SHA256 payment webhook',()=>{
 const signature=signPaymentWebhook(body,timestamp,secret);
 assert.equal(verifyPaymentWebhook({rawBody:body,timestamp,signature,secret,nowSeconds:Number(timestamp)}),true);
});
test('rejects body tampering, wrong secret, invalid signature and stale timestamps',()=>{
 const signature=signPaymentWebhook(body,timestamp,secret);
 assert.equal(verifyPaymentWebhook({rawBody:body+' ',timestamp,signature,secret,nowSeconds:Number(timestamp)}),false);
 assert.equal(verifyPaymentWebhook({rawBody:body,timestamp,signature,secret:'wrong-secret-with-at-least-thirty-two-bytes',nowSeconds:Number(timestamp)}),false);
 assert.equal(verifyPaymentWebhook({rawBody:body,timestamp,signature:'00',secret,nowSeconds:Number(timestamp)}),false);
 assert.equal(verifyPaymentWebhook({rawBody:body,timestamp,signature,secret,nowSeconds:Number(timestamp)+301}),false);
});
test('rejects weak secrets, malformed timestamps and non-raw body values',()=>{
 assert.throws(()=>signPaymentWebhook(body,timestamp,'short'));
 assert.throws(()=>signPaymentWebhook(body,'1',secret));
 assert.equal(verifyPaymentWebhook({rawBody:body,timestamp:'1',signature:'a'.repeat(64),secret,nowSeconds:Number(timestamp)}),false);
 assert.throws(()=>hashPaymentWebhook({event:'not raw text'}));
});
