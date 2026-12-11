import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
const private4 = ip => { const n=ip.split('.').map(Number); return n[0]===0||n[0]===10||n[0]===127||n[0]>=224||(n[0]===169&&n[1]===254)||(n[0]===172&&n[1]>=16&&n[1]<=31)||(n[0]===192&&n[1]===168)||(n[0]===100&&n[1]>=64&&n[1]<=127); };
const private6 = ip => /^(::|::1|fc|fd|fe[89ab]|::ffff:(127|10|192\.168)\.)/i.test(ip);
export function validateSecretEnvName(name){return typeof name==='string'&&/^MCP_SECRET_[A-Z0-9_]{1,64}$/.test(name);}
export function validateRemoteEndpoint(value,allowlist=''){
 try { const url=new URL(value); if(!['https:','http:'].includes(url.protocol))return{ok:false,error:'Only HTTP(S) endpoints are permitted'};
 if(url.protocol==='http:'&&!['localhost','127.0.0.1','::1'].includes(url.hostname))return{ok:false,error:'HTTPS is required for non-local MCP endpoints'};
 if(url.username||url.password||url.hash)return{ok:false,error:'Endpoint credentials and fragments are not permitted'};
 const hosts=allowlist.split(',').map(x=>x.trim().toLowerCase()).filter(Boolean); if(!hosts.includes(url.hostname.toLowerCase()))return{ok:false,error:'Endpoint hostname is not allowlisted'};
 const ip=url.hostname.replace(/^\[|\]$/g,''); if(isIP(ip)&&(isIP(ip)===4?private4(ip):private6(ip)))return{ok:false,error:'Private or reserved IP addresses are not permitted'};
 return{ok:true,url};
 }catch{return{ok:false,error:'Invalid endpoint URL'};}
}
export async function assertPublicEndpoint(value,allowlist=''){
 const r=validateRemoteEndpoint(value,allowlist); if(!r.ok)throw new Error(r.error);
 const host=r.url.hostname.replace(/^\[|\]$/g,''); if(isIP(host))return r.url;
 const records=await lookup(host,{all:true,verbatim:true});
 if(!records.length||records.some(x=>isIP(x.address)===4?private4(x.address):private6(x.address)))throw new Error('Endpoint resolves to a private or reserved network address');
 return r.url;
}
