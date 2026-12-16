import { createPinnedFetch } from '../mcp/policy.js';

const BEP20_CHAIN_ID='0x38';
const USDT_BEP20='0x55d398326f99059ff775485246999027b3197955';
const USDC_SOLANA='EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const SOLANA_MAINNET_GENESIS='5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
const SAFE_REASONS=new Set(['not_configured','invalid_configuration','provider_unreachable','provider_rejected_request','wrong_network','contract_mismatch','token_mismatch','decimals_mismatch','authentication_failed']);

function result(status,started,reason,extra={}) {
 return {status,latencyMs:Math.max(0,Date.now()-started),...(reason?{reason}:{}),...extra};
}
async function timed(name,fn) {
 const started=Date.now();
 try { return result('ready',started,null,await fn()); }
 catch(error) {
  const reason=SAFE_REASONS.has(error?.code)?error.code:'provider_unreachable';
  return result('failed',started,reason);
 }
}
function endpoint(value) {
 let url;
 try { url=new URL(String(value||'')); } catch { const e=new Error();e.code='not_configured';throw e; }
 if(url.protocol!=='https:'||url.username||url.password||url.hash){const e=new Error();e.code='invalid_configuration';throw e;}
 return url;
}
async function rpc(urlValue,method,params=[]) {
 const url=endpoint(urlValue);
 const pinned=await createPinnedFetch(url.href,url.hostname);
 try {
  const response=await pinned.fetch(url.href,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),signal:AbortSignal.timeout(8000)});
  if(!response.ok)throw new Error('provider rejected');
  const body=await response.json();
  if(body.error||!Object.hasOwn(body,'result'))throw new Error('provider rejected');
  return body.result;
 } finally { await pinned.close().catch(()=>{}); }
}
async function paypal(env) {
 const mode=String(env.PAYPAL_ENV||env.PAYPAL_MODE||'').toLowerCase();
 if(!env.PAYPAL_CLIENT_ID||!env.PAYPAL_CLIENT_SECRET) {const e=new Error();e.code='not_configured';throw e;}
 if(!['live','sandbox'].includes(mode)){const e=new Error();e.code='invalid_configuration';throw e;}
 const host=mode==='live'?'api-m.paypal.com':'api-m.sandbox.paypal.com';
 const response=await fetch('https://'+host+'/v1/oauth2/token',{method:'POST',headers:{authorization:'Basic '+Buffer.from(env.PAYPAL_CLIENT_ID+':'+env.PAYPAL_CLIENT_SECRET).toString('base64'),'content-type':'application/x-www-form-urlencoded'},body:'grant_type=client_credentials',signal:AbortSignal.timeout(8000),redirect:'error'});
 if(response.status===401||response.status===403){const e=new Error();e.code='authentication_failed';throw e;}
 if(!response.ok)throw new Error('provider unavailable');
 const data=await response.json();
 if(typeof data.access_token!=='string'||!data.access_token)throw new Error('provider rejected');
 return {mode};
}
async function tron(env) {
 if(!env.USDT_TRC20_DEPOSIT_ADDRESS||!env.TRON_SOLIDITY_API_URL){const e=new Error();e.code='not_configured';throw e;}
 const base=endpoint(env.TRON_SOLIDITY_API_URL);
 const pinned=await createPinnedFetch(base.href,base.hostname);
 try {
  const headers={'content-type':'application/json'};
  if(env.TRON_PRO_API_KEY)headers['TRON-PRO-API-KEY']=env.TRON_PRO_API_KEY;
  const response=await pinned.fetch(new URL('/wallet/getnowblock',base).href,{method:'POST',headers,body:'{}',signal:AbortSignal.timeout(8000)});
  if(!response.ok)throw new Error('provider unavailable');
  const data=await response.json();
  if(!data?.block_header?.raw_data?.number)throw new Error('provider rejected');
  return {network:'mainnet',depositAddressConfigured:true};
 } finally {await pinned.close().catch(()=>{});}
}
async function bep20(env) {
 if(!env.USDT_BEP20_RPC_URL||!env.USDT_BEP20_DEPOSIT_ADDRESS){const e=new Error();e.code='not_configured';throw e;}
 const chain=await rpc(env.USDT_BEP20_RPC_URL,'eth_chainId');
 if(String(chain).toLowerCase()!==BEP20_CHAIN_ID){const e=new Error();e.code='wrong_network';throw e;}
 const configured=String(env.USDT_BEP20_CONTRACT_ADDRESS||USDT_BEP20).toLowerCase();
 if(configured!==USDT_BEP20){const e=new Error();e.code='contract_mismatch';throw e;}
 const code=await rpc(env.USDT_BEP20_RPC_URL,'eth_getCode',[USDT_BEP20,'latest']);
 if(!/^0x[0-9a-f]+$/i.test(code)||code==='0x'){const e=new Error();e.code='provider_rejected_request';throw e;}
 const decimals=await rpc(env.USDT_BEP20_RPC_URL,'eth_call',[{to:USDT_BEP20,data:'0x313ce567'},'latest']);
 if(Number.parseInt(decimals,16)!==18){const e=new Error();e.code='decimals_mismatch';throw e;}
 return {network:'bsc',chainId:56,contractVerified:true,decimals:18};
}
async function solana(env) {
 if(!env.USDC_SOLANA_RPC_URL||!env.USDC_SOLANA_DEPOSIT_ADDRESS){const e=new Error();e.code='not_configured';throw e;}
 if(String(env.USDC_SOLANA_MINT_ADDRESS||USDC_SOLANA)!==USDC_SOLANA){const e=new Error();e.code='token_mismatch';throw e;}
 const genesis=await rpc(env.USDC_SOLANA_RPC_URL,'getGenesisHash');
 if(genesis!==SOLANA_MAINNET_GENESIS){const e=new Error();e.code='wrong_network';throw e;}
 const account=await rpc(env.USDC_SOLANA_RPC_URL,'getAccountInfo',[USDC_SOLANA,{encoding:'jsonParsed',commitment:'finalized'}]);
 const decimals=account?.value?.data?.parsed?.info?.decimals;
 if(decimals!==6||Number(env.USDC_SOLANA_DECIMALS||6)!==6){const e=new Error();e.code='decimals_mismatch';throw e;}
 return {network:'solana-mainnet',mintVerified:true,decimals:6};
}

export async function runPaymentRuntimeReadiness(env=process.env) {
 const [paypalResult,tronResult,bep20Result,solanaResult]=await Promise.all([
  timed('paypal',()=>paypal(env)),
  timed('tron',()=>tron(env)),
  timed('bep20',()=>bep20(env)),
  timed('solana',()=>solana(env))
 ]);
 const providers={paypal:paypalResult,usdtTron:tronResult,usdtBep20:bep20Result,usdcSolana:solanaResult};
 const values=Object.values(providers);
 return {checkedAt:new Date().toISOString(),mode:String(env.PAYPAL_ENV||env.PAYPAL_MODE||'unknown').toLowerCase(),overall:values.every(x=>x.status==='ready')?'ready':values.some(x=>x.status==='ready')?'partial':'not_ready',providers};
}
