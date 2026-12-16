import { randomUUID, randomInt, createHash } from 'node:crypto';

async function rpc(url,method,params) {
 if(!url||!/^https:\/\//i.test(url))throw new Error('A public HTTPS RPC URL must be configured');
 const response=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:randomUUID(),method,params}),signal:AbortSignal.timeout(12000)});
 if(!response.ok)throw new Error('Blockchain RPC request failed');
 const body=await response.json();
 if(body.error)throw new Error('Blockchain RPC returned an error');
 return body.result;
}
const TRANSFER_TOPIC='0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
export function verifyBep20Receipt(receipt,{contractAddress,recipientAddress,expectedUnits,senderAddress=null}) {
 if(!receipt||receipt.status!=='0x1'||!/^0x[0-9a-f]{40}$/i.test(contractAddress)||!/^0x[0-9a-f]{40}$/i.test(recipientAddress))return false;
 if(senderAddress&&!/^0x[0-9a-f]{40}$/i.test(senderAddress))return false;
 const recipientTopic='0x'+recipientAddress.slice(2).toLowerCase().padStart(64,'0');
 const senderTopic=senderAddress?'0x'+senderAddress.slice(2).toLowerCase().padStart(64,'0'):null;
 let total=0n;
 for(const log of receipt.logs||[]) {
  if(String(log.address).toLowerCase()!==contractAddress.toLowerCase())continue;
  if(String(log.topics?.[0]).toLowerCase()!==TRANSFER_TOPIC)continue;
  if(String(log.topics?.[2]).toLowerCase()!==recipientTopic)continue;
  if(senderTopic&&String(log.topics?.[1]).toLowerCase()!==senderTopic)continue;
  if(!/^0x[0-9a-f]+$/i.test(log.data||''))continue;
  total+=BigInt(log.data);
 }
 return total===BigInt(expectedUnits);
}
export async function verifyBep20Payment(txHash,{rpcUrl,contractAddress,recipientAddress,expectedUnits,senderAddress=null,minConfirmations=15}) {
 if(!/^0x[0-9a-f]{64}$/i.test(txHash))return {verified:false,reason:'invalid_transaction_hash'};
 const chainId=await rpc(rpcUrl,'eth_chainId',[]);
 if(chainId!=='0x38')return {verified:false,reason:'wrong_chain'};
 const receipt=await rpc(rpcUrl,'eth_getTransactionReceipt',[txHash]);
 if(!receipt)return {verified:false,reason:'not_found'};
 if(String(receipt.transactionHash||'').toLowerCase()!==txHash.toLowerCase())return {verified:false,reason:'transaction_hash_mismatch'};
 if(!verifyBep20Receipt(receipt,{contractAddress,recipientAddress,expectedUnits,senderAddress}))return {verified:false,reason:'transfer_mismatch'};
 const latest=await rpc(rpcUrl,'eth_blockNumber',[]);
 const confirmations=BigInt(latest)-BigInt(receipt.blockNumber)+1n;
 if(confirmations<BigInt(minConfirmations))return {verified:false,reason:'confirmations_pending',confirmations:Number(confirmations)};
 return {verified:true,confirmations:Number(confirmations),blockNumber:receipt.blockNumber};
}
export function verifySolanaTokenTransaction(tx,{mintAddress,recipientOwner,expectedUnits,senderOwner=null}) {
 if(!tx||tx.meta?.err!==null||!tx.meta||!mintAddress||!recipientOwner||recipientOwner===senderOwner)return false;
 const before=(tx.meta.preTokenBalances||[]).filter(x=>x.mint===mintAddress&&x.owner===recipientOwner).reduce((n,x)=>n+BigInt(x.uiTokenAmount?.amount||0),0n);
 const after=(tx.meta.postTokenBalances||[]).filter(x=>x.mint===mintAddress&&x.owner===recipientOwner).reduce((n,x)=>n+BigInt(x.uiTokenAmount?.amount||0),0n);
 if(after-before!==BigInt(expectedUnits))return false;
 if(senderOwner){
  const senderBefore=(tx.meta.preTokenBalances||[]).filter(x=>x.mint===mintAddress&&x.owner===senderOwner).reduce((n,x)=>n+BigInt(x.uiTokenAmount?.amount||0),0n);
  const senderAfter=(tx.meta.postTokenBalances||[]).filter(x=>x.mint===mintAddress&&x.owner===senderOwner).reduce((n,x)=>n+BigInt(x.uiTokenAmount?.amount||0),0n);
  if(senderBefore-senderAfter!==BigInt(expectedUnits))return false;
 }
 return true;
}
export async function verifySolanaPayment(signature,{rpcUrl,mintAddress,recipientOwner,expectedUnits,senderOwner=null}) {
 if(typeof signature!=='string'||!/^[1-9A-HJ-NP-Za-km-z]{64,100}$/.test(signature))return {verified:false,reason:'invalid_signature'};
 const genesis=await rpc(rpcUrl,'getGenesisHash',[]);
 if(genesis!=='5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp')return {verified:false,reason:'wrong_network'};
 const result=await rpc(rpcUrl,'getTransaction',[signature,{encoding:'jsonParsed',commitment:'finalized',maxSupportedTransactionVersion:0}]);
 if(!result)return {verified:false,reason:'not_finalized_or_not_found'};
 if(!(result.transaction?.signatures||[]).includes(signature))return {verified:false,reason:'transaction_signature_mismatch'};
 if(!verifySolanaTokenTransaction(result,{mintAddress,recipientOwner,expectedUnits,senderOwner}))return {verified:false,reason:'token_transfer_mismatch'};
 return {verified:true,slot:result.slot,blockTime:result.blockTime};
}
export function amountMinorToTokenUnits(amountMinor,decimals) {
 if(!Number.isSafeInteger(amountMinor)||amountMinor<1||!Number.isInteger(decimals)||decimals<2||decimals>18)throw new Error('Invalid amount or token decimals');
 return (BigInt(amountMinor)*10n**BigInt(decimals-2)).toString();
}
export function getPayPalApiBase(env=process.env) {
 const mode=String(env.PAYPAL_ENV||env.PAYPAL_MODE||'sandbox').trim().toLowerCase();
 return mode==='live'?'https://api-m.paypal.com':'https://api-m.sandbox.paypal.com';
}
export async function getPayPalAccessToken({fetchImpl=fetch,env=process.env}={}) {
 const id=env.PAYPAL_CLIENT_ID,secret=env.PAYPAL_CLIENT_SECRET;
 if(!id||!secret)throw new Error('PayPal credentials are not configured');
 const response=await fetchImpl(getPayPalApiBase(env)+'/v1/oauth2/token',{method:'POST',headers:{Authorization:'Basic '+Buffer.from(id+':'+secret).toString('base64'),'Content-Type':'application/x-www-form-urlencoded'},body:'grant_type=client_credentials',signal:AbortSignal.timeout(12000)});
 const body=await response.json().catch(()=>null);
 if(!response.ok||!body?.access_token)throw new Error('PayPal authentication failed');
 return body.access_token;
}
export async function createPayPalOrder({amountMinor,currency='USD',referenceId,fetchImpl=fetch,env=process.env}) {
  const token=await getPayPalAccessToken({fetchImpl,env});
  const publicUrl=String(process.env.APP_PUBLIC_URL||'').replace(/\/$/,'');
  if(!/^https:\/\//i.test(publicUrl))throw new Error('APP_PUBLIC_URL must be a public HTTPS URL for PayPal return handling');
  const returnUrl=new URL('/marketplace',publicUrl);returnUrl.searchParams.set('paypal','return');returnUrl.searchParams.set('intent',referenceId);
  const cancelUrl=new URL('/marketplace',publicUrl);cancelUrl.searchParams.set('paypal','cancel');cancelUrl.searchParams.set('intent',referenceId);
  const amount=(amountMinor/100).toFixed(2);
  const response=await fetchImpl(getPayPalApiBase(env)+'/v2/checkout/orders',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','PayPal-Request-Id':referenceId},body:JSON.stringify({intent:'CAPTURE',purchase_units:[{reference_id:referenceId,custom_id:referenceId,invoice_id:referenceId,amount:{currency_code:currency,value:amount}}],application_context:{return_url:returnUrl.toString(),cancel_url:cancelUrl.toString(),user_action:'PAY_NOW',shipping_preference:'NO_SHIPPING'}}),signal:AbortSignal.timeout(12000)});
 const body=await response.json().catch(()=>null);
 const approval=body?.links?.find(x=>x.rel==='approve')?.href;
 if(!response.ok||!body?.id||!approval)throw new Error('PayPal order creation failed');
 return {orderId:body.id,approvalUrl:approval};
}
export async function capturePayPalOrder(orderId,{fetchImpl=fetch,env=process.env}={}) {
 if(!/^[A-Z0-9-]{8,64}$/i.test(orderId))throw new Error('Invalid PayPal order ID');
 const token=await getPayPalAccessToken({fetchImpl,env});
 const response=await fetchImpl(getPayPalApiBase(env)+'/v2/checkout/orders/'+encodeURIComponent(orderId)+'/capture',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','PayPal-Request-Id':'capture-'+orderId},body:'{}',signal:AbortSignal.timeout(15000)});
 const body=await response.json().catch(()=>null);
 if(!response.ok)throw new Error('PayPal capture failed');
 const unit=body?.purchase_units?.[0],capture=unit?.payments?.captures?.[0];
 return {status:capture?.status,amountMinor:Math.round(Number(capture?.amount?.value)*100),currency:capture?.amount?.currency_code,referenceId:unit?.custom_id||unit?.reference_id,captureId:capture?.id,orderStatus:body?.status};
}

export function uniqueStablecoinAmount(amountMinor,decimals) {
 if(!Number.isSafeInteger(amountMinor)||amountMinor<1||!Number.isInteger(decimals)||decimals<6||decimals>18)throw new Error('Stablecoin must support at least six decimals');
 const dust=randomInt(1,10000);
 const units=BigInt(amountMinor)*10n**BigInt(decimals-2)+BigInt(dust)*10n**BigInt(decimals-6);
 const whole=units/10n**BigInt(decimals),fraction=(units%10n**BigInt(decimals)).toString().padStart(decimals,'0');
 return {units:units.toString(),display:whole.toString()+'.'+fraction};
}

const TRON_B58='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function tronAddressHex(address) {
 if(typeof address!=='string')return null;
 if(/^41[0-9a-f]{40}$/i.test(address))return address.slice(2).toLowerCase();
 if(!/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(address))return null;
 let n=0n;for(const ch of address){const v=TRON_B58.indexOf(ch);if(v<0)return null;n=n*58n+BigInt(v);}
 let hex=n.toString(16).padStart(50,'0');
 const bytes=Buffer.from(hex,'hex');if(bytes.length!==25)return null;
 const payload=bytes.subarray(0,21),checksum=bytes.subarray(21);
 const expected=createHash('sha256').update(createHash('sha256').update(payload).digest()).digest().subarray(0,4);
 if(!checksum.equals(expected)||payload[0]!==0x41)return null;
 return payload.subarray(1).toString('hex');
}
function tronIndexedAddress(topic) {
 const value=String(topic||'').replace(/^0x/i,'');
 if(!/^0{24}[0-9a-f]{40}$/i.test(value))return null;
 return value.slice(24).toLowerCase();
}
export function verifyTrc20Receipt(info,{contractAddress,recipientAddress,expectedUnits,senderAddress=null}) {
 const contract=tronAddressHex(contractAddress),recipient=tronAddressHex(recipientAddress),sender=senderAddress?tronAddressHex(senderAddress):null;
 if(!info||info.receipt?.result!=='SUCCESS'||!contract||!recipient||(senderAddress&&!sender))return false;
 let total=0n;
 for(const log of info.log||[]) {
  const logAddress=String(log.address||'').replace(/^41/i,'').toLowerCase();
  if(!/^[0-9a-f]{40}$/i.test(logAddress)||logAddress!==contract)continue;
  if(('0x'+String(log.topics?.[0]||'').replace(/^0x/i,'')).toLowerCase()!==TRANSFER_TOPIC)continue;
  if(tronIndexedAddress(log.topics?.[2])!==recipient)continue;
  if(sender&&tronIndexedAddress(log.topics?.[1])!==sender)continue;
  const data=String(log.data||'').replace(/^0x/i,'');
  if(!/^[0-9a-f]{64}$/i.test(data))continue;
  total+=BigInt('0x'+data);
 }
 return total===BigInt(expectedUnits);
}
export async function verifyTrc20Payment(txHash,{apiUrl,contractAddress,recipientAddress,expectedUnits,senderAddress=null}) {
 if(typeof txHash!=='string'||!/^[0-9a-f]{64}$/i.test(txHash))return {verified:false,reason:'invalid_transaction_hash'};
 if(!apiUrl||!/^https:\/\//i.test(apiUrl))throw new Error('A public HTTPS TRON API URL must be configured');
 const response=await fetch(apiUrl.replace(/\/$/,'')+'/walletsolidity/gettransactioninfobyid',{method:'POST',headers:{'content-type':'application/json',...(process.env.TRON_PRO_API_KEY?{'TRON-PRO-API-KEY':process.env.TRON_PRO_API_KEY}:{})},body:JSON.stringify({value:txHash}),signal:AbortSignal.timeout(12000)});
 if(!response.ok)throw new Error('TRON solidified transaction lookup failed');
 const info=await response.json();
 if(!info||!info.id)return {verified:false,reason:'not_solidified_or_not_found'};
 if(String(info.id).toLowerCase()!==txHash.toLowerCase())return {verified:false,reason:'transaction_hash_mismatch'};
 if(!verifyTrc20Receipt(info,{contractAddress,recipientAddress,expectedUnits,senderAddress}))return {verified:false,reason:'transfer_mismatch'};
 return {verified:true,blockNumber:info.blockNumber};
}

/** Version of the provider/network fee disclosure shown before USD payout confirmation. */
export const PROVIDER_FEE_DISCLOSURE_VERSION = 'provider-fee-2026-12';
export const PROVIDER_FEE_DISCLOSURE_TEXT = 'IO API Market deducts no flat payout fee. PayPal, Payoneer and blockchain network or gas fees are set by those providers, are not quoted here, and may reduce what you receive. Your ledger balance is debited the requested USD amount only.';
