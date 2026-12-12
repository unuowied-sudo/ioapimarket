import {createHmac} from 'node:crypto';
import {hashToken} from '../auth.js';
export function validateClaimRequest(body){
 if(!body||typeof body.requestId!=='string'||!/^[A-Za-z0-9._:-]{8,120}$/.test(body.requestId))return {valid:false,field:'requestId'};
 if(typeof body.workerId!=='string'||body.workerId.trim().length<2||body.workerId.length>100)return {valid:false,field:'workerId'};
 if(body.limit!==undefined&&(!Number.isInteger(body.limit)||body.limit<1||body.limit>20))return {valid:false,field:'limit'};
 return {valid:true};
}
export function validatePublishResult(body){
 if(!body||typeof body.eventId!=='string'||!/^[A-Za-z0-9._:-]{8,128}$/.test(body.eventId))return {valid:false,field:'eventId'};
 if(typeof body.campaignId!=='string'||!/^[0-9a-f-]{36}$/i.test(body.campaignId))return {valid:false,field:'campaignId'};
 if(typeof body.claimToken!=='string'||body.claimToken.length<32||body.claimToken.length>256)return {valid:false,field:'claimToken'};
 if(!['published','failed'].includes(body.outcome))return {valid:false,field:'outcome'};
 if(body.outcome==='published'&&(!body.externalMessageId||typeof body.externalMessageId!=='string'||body.externalMessageId.length>128))return {valid:false,field:'externalMessageId'};
 if(body.externalMessageUrl!==undefined){try{const u=new URL(body.externalMessageUrl);if(u.protocol!=='https:'||u.username||u.password)return {valid:false,field:'externalMessageUrl'};}catch{return {valid:false,field:'externalMessageUrl'};}}
 if(body.error!==undefined&&(typeof body.error!=='string'||body.error.length>1000))return {valid:false,field:'error'};
 return {valid:true,claimTokenHash:hashToken(body.claimToken)};
}

export function deriveClaimToken(secret,requestId,campaignId){return createHmac('sha256',secret).update('telegram-claim:'+requestId+':'+campaignId).digest('hex');}
