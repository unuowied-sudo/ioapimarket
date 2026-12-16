import { getPayPalAccessToken } from './alternative-payments.js';

function paypalApiBase(env=process.env){
 return env.PAYPAL_ENV==='live'?'https://api-m.paypal.com':'https://api-m.sandbox.paypal.com';
}
function paypalAmountMatches(value,amountMinor){
 if(typeof value!=='string'||!/^(0|[1-9][0-9]*)(\.[0-9]{1,2})?$/.test(value)||!Number.isSafeInteger(amountMinor)||amountMinor<1)return false;
 const [whole,fraction='']=value.split('.');
 return BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0'))===BigInt(amountMinor);
}
export async function verifyPayPalPayoutBatch({batchId,senderItemId,receiver,amountMinor,currency='USD',fetchImpl=fetch,env=process.env}){
 if(typeof batchId!=='string'||!/^[A-Z0-9-]{8,64}$/i.test(batchId)||
    typeof senderItemId!=='string'||!/^[A-Za-z0-9._:-]{8,128}$/.test(senderItemId)||
    typeof receiver!=='string'||!/^\S+@\S+\.\S+$/.test(receiver)||
    currency!=='USD'||!Number.isSafeInteger(amountMinor)||amountMinor<1)return {verified:false,reason:'invalid_payout_reference'};
 const token=await getPayPalAccessToken({fetchImpl});
 const base=paypalApiBase(env),items=[];
 let totalPages=1;
 for(let page=1;page<=totalPages;page++){
  if(page>100)throw new Error('PayPal payout batch exceeds safe reconciliation page limit');
  const url=new URL(base+'/v1/payments/payouts/'+encodeURIComponent(batchId));
  url.searchParams.set('page',String(page));url.searchParams.set('page_size','1000');url.searchParams.set('total_required','true');
  const response=await fetchImpl(url.toString(),{headers:{Authorization:'Bearer '+token,Accept:'application/json'},signal:AbortSignal.timeout(12000)});
  const body=await response.json().catch(()=>null);
  if(!response.ok||!body?.batch_header)throw new Error('PayPal payout batch lookup failed');
  if(body.batch_header.payout_batch_id!==batchId)return {verified:false,reason:'batch_reference_mismatch'};
  if(page===1){
   if(body.batch_header.batch_status!=='SUCCESS')return {verified:false,reason:'batch_not_completed',batchStatus:body.batch_header.batch_status||'unknown'};
   totalPages=Math.max(1,Number(body.total_pages)||1);
  }
  if(body.batch_header.batch_status!=='SUCCESS')return {verified:false,reason:'batch_not_completed'};
  items.push(...(Array.isArray(body.items)?body.items:[]));
 }
 const matches=items.filter(item=>{
  const p=item.payout_item||{},amount=p.amount||{};
  return item.payout_batch_id===batchId
   &&p.sender_item_id===senderItemId
   &&typeof p.receiver==='string'&&p.receiver.toLowerCase()===receiver.toLowerCase()
   &&(!p.recipient_type||p.recipient_type==='EMAIL')
   &&(!p.recipient_wallet||String(p.recipient_wallet).toUpperCase()==='PAYPAL')
   &&amount.currency===currency&&paypalAmountMatches(amount.value,amountMinor);
 });
 if(matches.length!==1)return {verified:false,reason:matches.length?'ambiguous_batch_item':'matching_batch_item_not_found'};
 const item=matches[0];
 if(item.transaction_status!=='SUCCESS'||typeof item.payout_item_id!=='string'||!item.payout_item_id)return {verified:false,reason:'payout_item_not_successful',itemStatus:item.transaction_status||'unknown'};
 return {verified:true,batchId,payoutItemId:item.payout_item_id,transactionId:typeof item.transaction_id==='string'?item.transaction_id:null,senderItemId,amountMinor,currency,receiver:receiver.toLowerCase()};
}
