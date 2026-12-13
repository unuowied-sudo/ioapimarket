import { createHmac, timingSafeEqual, createHash, verify as cryptoVerify } from 'node:crypto';

export function verifyLemonSqueezyWebhook(rawBody,signature,secret) {
 if(typeof rawBody!=='string'||typeof signature!=='string'||typeof secret!=='string'||secret.length<16||!/^[a-f0-9]{64}$/i.test(signature))return false;
 const expected=Buffer.from(createHmac('sha256',secret).update(rawBody,'utf8').digest('hex'),'utf8');
 const actual=Buffer.from(signature,'utf8');
 return expected.length===actual.length&&timingSafeEqual(expected,actual);
}
export function verifyWiseWebhook(rawBody,signature,publicKeyPem) {
 if(typeof rawBody!=='string'||typeof signature!=='string'||typeof publicKeyPem!=='string'||!publicKeyPem.includes('BEGIN PUBLIC KEY'))return false;
 try {
  return cryptoVerify('RSA-SHA256',Buffer.from(rawBody,'utf8'),publicKeyPem,Buffer.from(signature,'base64'));
 } catch { return false; }
}
export function providerWebhookPayloadHash(rawBody) {
 return createHash('sha256').update(rawBody,'utf8').digest('hex');
}
export function settlementEventIdentity(provider,body,deliveryId,payloadHash) {
 if(provider==='wise_business')return deliveryId;
 const eventName=body?.meta?.event_name;
 const resourceId=body?.data?.id;
 // Lemon Squeezy can emit multiple updates for the same resource/event type.
 // Include the signed payload hash so a later legitimate update is not
 // mistaken for a replay merely because its resource ID is unchanged.
 if(typeof eventName!=='string'||!eventName||typeof resourceId!=='string'||!resourceId||typeof payloadHash!=='string'||!/^[a-f0-9]{64}$/i.test(payloadHash))return null;
 return eventName+':'+resourceId+':'+payloadHash.toLowerCase();
}
