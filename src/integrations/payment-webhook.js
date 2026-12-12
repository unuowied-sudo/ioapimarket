import { createHmac, createHash, timingSafeEqual } from 'node:crypto';

export function signPaymentWebhook(rawBody,timestamp,secret) {
 if(typeof rawBody!=='string'||typeof timestamp!=='string'||!/^[0-9]{10}$/.test(timestamp)||typeof secret!=='string'||Buffer.byteLength(secret)<32)throw new Error('Invalid payment webhook signing input');
 return createHmac('sha256',secret).update(timestamp+'.'+rawBody,'utf8').digest('hex');
}
export function verifyPaymentWebhook({rawBody,timestamp,signature,secret,nowSeconds=Math.floor(Date.now()/1000),toleranceSeconds=300}) {
 if(typeof rawBody!=='string'||typeof timestamp!=='string'||!/^[0-9]{10}$/.test(timestamp)||typeof signature!=='string'||!/^[a-f0-9]{64}$/i.test(signature)||typeof secret!=='string'||Buffer.byteLength(secret)<32||!Number.isSafeInteger(nowSeconds)||!Number.isSafeInteger(toleranceSeconds)||toleranceSeconds<0)return false;
 const sentAt=Number(timestamp);
 if(!Number.isSafeInteger(sentAt)||Math.abs(nowSeconds-sentAt)>toleranceSeconds)return false;
 const expected=Buffer.from(signPaymentWebhook(rawBody,timestamp,secret),'hex');
 const actual=Buffer.from(signature,'hex');
 return expected.length===actual.length&&timingSafeEqual(expected,actual);
}
export function hashPaymentWebhook(rawBody) {
 if(typeof rawBody!=='string')throw new Error('Webhook body must be raw text');
 return createHash('sha256').update(rawBody,'utf8').digest('hex');
}
