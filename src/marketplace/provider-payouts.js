import { getPayPalAccessToken } from './alternative-payments.js';

function paypalApiBase(env=process.env){
 return env.PAYPAL_ENV==='live'?'https://api-m.paypal.com':'https://api-m.sandbox.paypal.com';
}
function paypalAmountMatches(value,amountMinor){
 if(typeof value!=='string'||!/^(0|[1-9][0-9]*)(\.[0-9]{1,2})?$/.test(value)||!Number.isSafeInteger(amountMinor)||amountMinor<1)return false;
 const [whole,fraction='']=value.split('.');
 return BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0'))===BigInt(amountMinor);
}
export async function verifyPayPalPayoutBatch({batchId,receiver,amountMinor,currency='USD',fetchImpl=fetch,env=process.env}){
 if(typeof batchId!=='string'||!/^[A-Z0-9-]{8,64}$/i.test(batchId)||typeof receiver!=='string'||!/^\S+@\S+\.\S+$/.test(receiver)||currency!=='USD'||!Number.isSafeInteger(amountMinor)||amountMinor<1)return {verified:false,reason:'invalid_payout_reference'};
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
  return typeof p.receiver==='string'&&p.receiver.toLowerCase()===receiver.toLowerCase()
   &&(!p.recipient_type||p.recipient_type==='EMAIL')
   &&(!p.recipient_wallet||String(p.recipient_wallet).toUpperCase()==='PAYPAL')
   &&amount.currency===currency&&paypalAmountMatches(amount.value,amountMinor);
 });
 if(matches.length!==1)return {verified:false,reason:matches.length?'ambiguous_batch_item':'matching_batch_item_not_found'};
 const item=matches[0];
 if(item.transaction_status!=='SUCCESS'||typeof item.payout_item_id!=='string'||!item.payout_item_id)return {verified:false,reason:'payout_item_not_successful',itemStatus:item.transaction_status||'unknown'};
 return {verified:true,batchId,payoutItemId:item.payout_item_id,transactionId:typeof item.transaction_id==='string'?item.transaction_id:null,amountMinor,currency,receiver:receiver.toLowerCase()};
}

function wiseApiBase(env=process.env){
 const base=env.WISE_API_BASE_URL||(env.WISE_ENV==='sandbox'?'https://api.wise-sandbox.com/2026Q4':'https://api.wise.com/2026Q4');
 const url=new URL(base);
 if(url.protocol!=='https:'||!['api.wise.com','api.wise-sandbox.com'].includes(url.hostname)||url.username||url.password||url.search||url.hash)throw new Error('Wise API base URL is not an approved HTTPS endpoint');
 return url.toString().replace(/\/$/,'');
}
function normalizedName(value){
 return typeof value==='string'?value.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase():'';
}
function normalizedDigits(value){
 return typeof value==='string'||typeof value==='number'?String(value).replace(/\D/g,''):'';
}
function recipientField(account,key,fallback){
 const field=account.commonFieldMap?.[key];
 return (field&&account.details?.[field]!==undefined?account.details[field]:undefined)
  ??account.details?.[fallback]
  ??account.ultimateBeneficiary?.[fallback];
}
export async function verifyWiseTransfer({transferId,amountMinor,currency='IDR',bankCode,accountName,accountNumber,fetchImpl=fetch,env=process.env}){
 if(typeof transferId!=='string'||!/^\d{1,18}$/.test(transferId)||!Number.isSafeInteger(amountMinor)||amountMinor<1||currency!=='IDR'||!bankCode||!accountName||!accountNumber)return {verified:false,reason:'invalid_transfer_reference'};
 if(!env.WISE_USER_ACCESS_TOKEN)throw new Error('Wise OAuth user access token is not configured');
 if(!/^[0-9]{1,18}$/.test(String(env.WISE_PROFILE_ID??'')))throw new Error('Wise Business profile ID is not configured');
 const expectedProfileId=String(env.WISE_PROFILE_ID);
 const base=wiseApiBase(env),headers={Authorization:'Bearer '+env.WISE_USER_ACCESS_TOKEN,Accept:'application/json'};
 const transferResponse=await fetchImpl(base+'/transfers/'+encodeURIComponent(transferId),{headers,signal:AbortSignal.timeout(12000)});
 const transfer=await transferResponse.json().catch(()=>null);
 if(!transferResponse.ok||!transfer)throw new Error('Wise transfer lookup failed');
 if(String(transfer.id)!==transferId)return {verified:false,reason:'transfer_id_mismatch'};
 if(String(transfer.business)!==expectedProfileId)return {verified:false,reason:'transfer_business_profile_mismatch'};
 if(transfer.status!=='outgoing_payment_sent'||transfer.hasActiveIssues!==false)return {verified:false,reason:'transfer_not_sent_or_has_active_issues',transferStatus:transfer.status||'unknown'};
 if(transfer.targetCurrency!==currency||!Number.isSafeInteger(Number(transfer.targetValue))||Number(transfer.targetValue)!==amountMinor)return {verified:false,reason:'transfer_amount_or_currency_mismatch'};
 if(!Number.isSafeInteger(Number(transfer.targetAccount))||Number(transfer.targetAccount)<1)return {verified:false,reason:'transfer_recipient_missing'};
 const recipientResponse=await fetchImpl(base+'/accounts/'+encodeURIComponent(String(transfer.targetAccount)),{headers,signal:AbortSignal.timeout(12000)});
 const recipient=await recipientResponse.json().catch(()=>null);
 if(!recipientResponse.ok||!recipient)throw new Error('Wise recipient lookup failed');
 if(String(recipient.id)!==String(transfer.targetAccount)||String(recipient.profileId)!==expectedProfileId||recipient.active!==true||recipient.currency!==currency||recipient.country!=='ID'||recipient.legalEntityType!=='BUSINESS')return {verified:false,reason:'recipient_account_inactive_or_mismatched'};
 const wiseAccountNumber=normalizedDigits(recipientField(recipient,'accountNumberField','accountNumber'));
 const wiseBankCode=normalizedName(recipientField(recipient,'bankCodeField','bankCode'));
 const wiseName=normalizedName(recipient.name?.fullName||recipient.ultimateBeneficiary?.name?.fullName||'');
 if(!wiseAccountNumber||wiseAccountNumber!==normalizedDigits(accountNumber)||!wiseBankCode||wiseBankCode!==normalizedName(bankCode)||!wiseName||wiseName!==normalizedName(accountName))return {verified:false,reason:'recipient_bank_details_mismatch'};
 return {verified:true,transferId,recipientAccountId:String(recipient.id),amountMinor,currency,status:transfer.status};
}
