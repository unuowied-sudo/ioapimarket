import {createHmac,createHash,timingSafeEqual} from 'node:crypto';
import {validateMetricInput} from '../analytics/performance.js';
export function canonicalJson(value){
 if(value===null||typeof value!=='object')return JSON.stringify(value);
 if(Array.isArray(value))return '['+value.map(canonicalJson).join(',')+']';
 return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonicalJson(value[k])).join(',')+'}';
}
export function payloadHash(payload){return createHash('sha256').update(canonicalJson(payload)).digest('hex');}
export function createBridgeSignature(secret,timestamp,payload){
 return createHmac('sha256',secret).update(String(timestamp)+'.'+canonicalJson(payload)).digest('hex');
}
export function verifyBridgeSignature({secret,timestamp,signature,payload,now=Date.now(),toleranceSeconds=300}){
 if(typeof secret!=='string'||secret.length<32||typeof signature!=='string'||!/^[a-f0-9]{64}$/i.test(signature))return false;
 const ts=Number(timestamp);
 if(!Number.isSafeInteger(ts)||Math.abs(Math.floor(now/1000)-ts)>toleranceSeconds)return false;
 const expected=Buffer.from(createBridgeSignature(secret,ts,payload),'hex'),provided=Buffer.from(signature,'hex');
 return expected.length===provided.length&&timingSafeEqual(expected,provided);
}
export function validateTelegramBridgeEvent(event){
 if(!event||typeof event!=='object'||Array.isArray(event))return {valid:false,field:'body'};
 if(typeof event.eventId!=='string'||!/^[A-Za-z0-9._:-]{8,128}$/.test(event.eventId))return {valid:false,field:'eventId'};
 if(event.type!=='campaign_metric')return {valid:false,field:'type'};
 if(typeof event.campaignId!=='string'||!/^[0-9a-f-]{36}$/i.test(event.campaignId))return {valid:false,field:'campaignId'};
 if(typeof event.metricDate!=='string'||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(event.metricDate))return {valid:false,field:'metricDate'};
 if(!event.metrics||typeof event.metrics!=='object'||Array.isArray(event.metrics))return {valid:false,field:'metrics'};
 const metrics={...event.metrics};
 const result=validateMetricInput(metrics);
 return result.valid?{valid:true}:{valid:false,field:result.field||'metrics'};
}