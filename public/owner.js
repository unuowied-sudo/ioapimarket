let token=null,user=null;const $=id=>document.getElementById(id);const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function notice(m){$('notice').textContent=m;$('notice').style.display='block'}
async function api(path,opts={}){const headers={'Content-Type':'application/json',...(opts.headers||{})};if(token)headers.Authorization='Bearer '+token;const r=await fetch(path,{...opts,headers});const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.error||'Request failed');return d}
const idr=n=>new Intl.NumberFormat('id-ID',{style:'currency',currency:'IDR',maximumFractionDigits:0}).format(Number(n||0));
function formatMinor(value,currency){const amount=BigInt(String(value||'0'));if(currency==='IDR')return idr(amount.toString());const negative=amount<0n,absolute=negative?-amount:amount,whole=absolute/100n,fraction=String(absolute%100n).padStart(2,'0');return currency+' '+(negative?'-':'')+new Intl.NumberFormat('en-US',{maximumFractionDigits:0}).format(whole)+'.'+fraction;}
function isOwnerPayoutEligible(x){return x.status==='verified'&&x.destination_kind==='bank'&&x.payout_currency==='IDR'&&['bank_transfer'].includes(x.provider);}
function payoutDestinationLabel(x){const provider=String(x.provider||'payout').replaceAll('_',' ');if(x.destination_kind==='bank')return provider+' · '+(x.bank_code||'Bank')+' ···· '+(x.account_last4||'—');if(x.destination_kind==='paypal'||x.destination_kind==='payoneer')return provider+' · '+(x.payout_identifier_masked||'masked account')+' · '+(x.payout_currency||'USD');if(x.destination_kind==='crypto')return (x.provider==='usdt_bep20'?'Binance-Peg USDT':(x.payout_asset||'Crypto'))+' '+(x.payout_network||'')+' · '+(x.payout_identifier_masked||'masked address')+' · '+(x.payout_currency||'USD');return provider+' · '+(x.payout_currency||'currency pending');}
function payoutDestinationDetail(x){if(x.destination_kind==='bank')return x.account_name||'Bank account';if(x.destination_kind==='paypal')return 'PayPal Business destination';if(x.destination_kind==='payoneer')return 'Payoneer Personal account · Mass Payout payee';if(x.destination_kind==='crypto')return 'Crypto payout destination';return 'Payout destination';}
async function load(){const d=await api('/api/v1/owner/finance');$('balance').textContent=idr(d.availableBalanceMinor);const usd=BigInt(String(d.balances?.USD||'0'));$('balance-currencies').textContent='USD available for PayPal / crypto / optional Payoneer: '+formatMinor(usd.toString(),'USD')+'. IDR bank balance is shown above.';$('dest-count').textContent=d.destinations.length;const payoneerOption=$('alternative-provider').querySelector('option[value="payoneer_business"]');if(payoneerOption){payoneerOption.disabled=!d.payoneerOutgoingPayoutEnabled;if(!d.payoneerOutgoingPayoutEnabled&&$('alternative-provider').value==='payoneer_business')$('alternative-provider').value='paypal_business';}const settlementPayoneerOption=$('provider').querySelector('option[value="payoneer_business"]');if(settlementPayoneerOption)settlementPayoneerOption.disabled=!d.payoneerReceivingAccountEnabled;$('settlement-count').textContent=d.settlementAccounts.length;$('payout-count').textContent=d.payouts.length;
$('owner-profile').innerHTML=d.profile?'<div class="grid"><div><span class="muted small">Entity</span><p>'+esc(d.profile.entity_type||'—')+'</p></div><div><span class="muted small">Company</span><p>'+esc(d.profile.company_name||'—')+'</p></div><div><span class="muted small">NIB</span><p>'+esc(d.profile.nib||'—')+'</p></div><div><span class="muted small">Merchant verification</span><p><span class="pill">'+esc(d.profile.merchant_verification_status||'pending')+'</span></p></div><div><span class="muted small">Payout KYC</span><p><span class="pill">'+esc(d.profile.payout_kyc_status||'pending')+'</span></p></div></div>':'<p>No PT Perorangan owner profile found.</p>';
if(d.profile){$('legal-name').value=d.profile.legal_name||'';$('profile-email').value=d.profile.email||'';$('company-name').value=d.profile.company_name||'';$('nib').value=d.profile.nib||'';$('npwp-company').value=d.profile.npwp_company||'';$('ahu-number').value=d.profile.ahu_registration_number||'';$('registered-address').value=d.profile.registered_address||'';}
$('destinations').innerHTML=d.destinations.filter(x=>x.destination_kind==='bank').length?d.destinations.filter(x=>x.destination_kind==='bank').map(x=>'<article class="item"><div class="row"><b>'+esc(payoutDestinationLabel(x))+'</b><span class="pill">'+esc(x.status)+'</span></div><p class="muted small">'+esc(payoutDestinationDetail(x))+(x.is_default?' · Default':'')+'</p></article>').join(''):'<p class="muted small">No bank payout destinations.</p>';
$('payout-destination').innerHTML='<option value="">Select eligible IDR bank destination</option>'+d.destinations.filter(isOwnerPayoutEligible).map(x=>'<option value="'+esc(x.id)+'">'+esc(payoutDestinationLabel(x))+'</option>').join('');
$('alternative-destinations').innerHTML=d.destinations.filter(x=>['paypal','payoneer','crypto'].includes(x.destination_kind)).map(x=>'<article class="item"><div class="row"><b>'+esc(payoutDestinationLabel(x))+'</b><span class="pill">'+esc(x.status)+'</span></div><p class="muted small">'+esc(x.ownership_proof_method||'Ownership proof pending')+(x.ownership_proof_verified_at?' · Proof verified':'')+'</p>'+(x.destination_kind==='crypto'&&x.status==='pending'?'<button type="button" data-wallet-challenge="'+esc(x.id)+'">Generate wallet challenge</button><textarea data-wallet-message="'+esc(x.id)+'" rows="4" readonly placeholder="Challenge message will appear here"></textarea><input data-wallet-signature="'+esc(x.id)+'" maxlength="300" placeholder="Paste wallet signature"><button type="button" data-wallet-verify="'+esc(x.id)+'">Verify wallet signature</button>':'')+'</article>').join('')||'<p class="muted small">No Payoneer, PayPal or crypto destinations.</p>';
$('alternative-payout-destination').innerHTML='<option value="">Select verified USD destination</option>'+d.destinations.filter(x=>x.status==='verified'&&['paypal','payoneer','crypto'].includes(x.destination_kind)).map(x=>'<option value="'+esc(x.id)+'">'+esc(payoutDestinationLabel(x))+'</option>').join('');
$('settlement-accounts').innerHTML=d.settlementAccounts.length?d.settlementAccounts.map(x=>'<article class="item"><div class="row"><b>'+esc(x.provider.replaceAll('_',' '))+' · '+esc(x.account_label)+'</b><span class="pill">'+esc(x.verification_status)+'</span></div><p class="muted small">'+esc(x.payout_method)+' · '+esc(x.settlement_currency)+' · '+esc(x.eligibility_status)+'</p></article>').join(''):'<p class="muted small">No settlement accounts registered.</p>';
$('payouts').innerHTML=d.payouts.length?d.payouts.map(x=>'<article class="item"><div class="row"><b>'+formatMinor(x.amount_minor,x.currency)+'</b><span class="pill">'+esc(x.status)+'</span></div><p class="muted small">'+esc((x.payout_provider||'bank_transfer').replaceAll('_',' '))+(x.payout_asset?' · '+esc(x.payout_asset)+' / '+esc(x.payout_network)+' · '+esc(x.payout_amount_units)+' token units':'')+' · '+new Date(x.requested_at).toLocaleString()+' · '+esc(x.provider_reference||'Awaiting provider reference')+'</p></article>').join(''):'<p class="muted small">No payout requests.</p>';
$('settlements').innerHTML=d.settlements.length?d.settlements.map(x=>'<article class="item"><div class="row"><b>'+esc(x.provider.replaceAll('_',' '))+' · '+formatMinor(x.net_amount_minor,x.currency)+'</b><span class="pill">'+esc(x.status)+'</span></div><p class="muted small">Gross '+formatMinor(x.gross_amount_minor,x.currency)+' · Fee '+formatMinor(x.fee_amount_minor,x.currency)+' · '+esc(x.currency)+'</p></article>').join(''):'<p class="muted small">No provider settlements recorded.</p>';
}
$('profile-form').onsubmit=async e=>{e.preventDefault();try{await api('/api/v1/owner/profile',{method:'PUT',body:JSON.stringify({legalName:$('legal-name').value,email:$('profile-email').value,companyName:$('company-name').value,nib:$('nib').value,npwpCompany:$('npwp-company').value,ahuRegistrationNumber:$('ahu-number').value,registeredAddress:$('registered-address').value})});notice('PT Perorangan profile saved. Verification status is pending independent admin review.');await load()}catch(e){notice(e.message)}};
$('login').onclick=async()=>{try{const d=await api('/api/v1/auth/login',{method:'POST',body:JSON.stringify({email:$('email').value,password:$('password').value})});if(d.user.role!=='owner')throw new Error('This portal requires an Owner account. Your role is '+d.user.role+'.');token=d.token;user=d.user;$('login-card').classList.add('hidden');$('workspace').classList.remove('hidden');$('logout').classList.remove('hidden');$('current-account').classList.remove('hidden');$('current-account-email').textContent=user.email;$('session').textContent=user.email+' · Owner';await load()}catch(e){$('login-message').textContent=e.message}};
$('logout').onclick=async()=>{try{await api('/api/v1/auth/logout',{method:'POST',body:'{}'})}catch{}token=null;user=null;$('workspace').classList.add('hidden');$('login-card').classList.remove('hidden');$('logout').classList.add('hidden');$('current-account').classList.add('hidden');$('current-account-email').textContent='';$('session').textContent='Not connected';$('password').value=''};
async function loadApiLibraryClaims(){
 const data=await api('/api/v1/admin/api-library/claims');
 $('api-library-claims').innerHTML=data.items.length?data.items.map(x=>'<article class="item"><div class="row"><b>'+esc(x.api_name)+'</b><span class="pill">'+esc(x.status)+'</span></div><p class="muted small">'+esc(x.seller_name)+' · '+esc(x.technical_email)+' · '+esc(x.provider_name)+'</p><p>'+esc(x.attestation)+'</p><p class="small"><a href="'+esc(x.evidence_url)+'" target="_blank" rel="noopener noreferrer">Review ownership evidence</a></p><div class="row"><button type="button" data-api-claim-review="approved" data-id="'+esc(x.id)+'">Approve claim</button><button type="button" class="secondary" data-api-claim-review="rejected" data-id="'+esc(x.id)+'">Reject claim</button></div></article>').join(''):'<p class="muted small">No pending API ownership claims.</p>';
}
$('api-library-claims').addEventListener('click',async e=>{
 const button=e.target.closest('[data-api-claim-review]');if(!button)return;
 const decision=button.dataset.apiClaimReview;
 if(!window.confirm((decision==='approved'?'Approve':'Reject')+' this API ownership claim?'))return;
 button.disabled=true;
 try{await api('/api/v1/admin/api-library/claims/'+encodeURIComponent(button.dataset.id)+'/review',{method:'POST',body:JSON.stringify({decision})});notice('API ownership claim '+decision+'.');await loadApiLibraryClaims();}
 catch(error){notice(error.message);button.disabled=false;}
});
$('api-library-import').onclick=async()=>{const button=$('api-library-import');button.disabled=true;button.textContent='Importing…';$('api-library-status').textContent='Fetching and validating APIs.guru and OpenAPI Catalog directories…';try{const results=[];for(const source of ['apis_guru','openapi_catalog'])results.push(await api('/api/v1/admin/api-library/import',{method:'POST',body:JSON.stringify({source})}));$('api-library-status').textContent=results.map(result=>result.source+' · '+result.discovered.toLocaleString()+' discovered · '+result.inserted.toLocaleString()+' new · '+result.updated.toLocaleString()+' refreshed').join(' | ');const catalogue=await api('/api/v1/admin/api-library?limit=1');$('api-library-summary').innerHTML=(catalogue.summary||[]).map(x=>'<article class="item"><div class="row"><b>'+esc(x.status.replaceAll('_',' '))+'</b><span class="pill">'+Number(x.count).toLocaleString()+'</span></div></article>').join('');await loadApiLibraryClaims();notice('API Library synchronized. New entries are catalogued as unclaimed and are not publicly executable until ownership and security review.');}catch(error){$('api-library-status').textContent=error.message;notice(error.message);}finally{button.disabled=false;button.textContent='Import / refresh catalog';}};$('refresh').onclick=()=>load().catch(e=>notice(e.message));
$('bank-form').onsubmit=async e=>{e.preventDefault();try{await api('/api/v1/owner/payout-destinations',{method:'POST',body:JSON.stringify({provider:$('payout-provider').value,bankCode:$('bank-code').value,accountName:$('account-name').value,accountNumber:$('account-number').value})});notice('Payout destination submitted for verification.');e.target.reset();await load()}catch(e){notice(e.message)}};
function syncSettlementForm(){
 const payoneer=$('provider').value==='payoneer_business';
 const method=$('payout-method');
 for(const option of method.options)option.disabled=payoneer?option.value!=='receiving_account':option.value==='receiving_account';
 if(payoneer)method.value='receiving_account';else if(method.value==='receiving_account')method.value='bank_transfer';
 $('settlement-currency').value=payoneer?'USD':$('settlement-currency').value||'USD';
 $('settlement-currency').readOnly=payoneer;
 $('external-reference').required=payoneer;
 $('account-email').required=false;
 $('external-reference').placeholder=payoneer?'Payoneer receiving account reference':'External account reference (optional)';
 $('account-email').placeholder=payoneer?'Verified Payoneer account email':'Account email (optional)';
}
$('provider').addEventListener('change',syncSettlementForm);
$('payout-method').addEventListener('change',syncSettlementForm);
syncSettlementForm();
$('settlement-form').onsubmit=async e=>{e.preventDefault();try{await api('/api/v1/owner/settlement-accounts',{method:'POST',body:JSON.stringify({provider:$('provider').value,payoutMethod:$('payout-method').value,accountLabel:$('account-label').value,settlementCurrency:$('settlement-currency').value,externalAccountReference:$('external-reference').value||undefined,accountEmail:$('account-email').value||undefined})});notice('Settlement account registered. Independent verification is still required.');e.target.reset();await load()}catch(e){notice(e.message)}};
function payoutRetryStorageKey(scope){return 'ioam-payout-retry:'+String(user?.id||'owner')+':'+scope;}
function payoutKey(payload,scope){
 const fingerprint=JSON.stringify(payload),storageKey=payoutRetryStorageKey(scope);
 try{const saved=JSON.parse(localStorage.getItem(storageKey)||'null');if(saved&&saved.fingerprint===fingerprint&&saved.key)return saved.key;}catch{}
 const key=crypto.randomUUID();
 try{localStorage.setItem(storageKey,JSON.stringify({fingerprint,key}))}catch{}
 return key;
}
$('payout-form').onsubmit=async e=>{
 e.preventDefault();
 const submit=e.submitter;if(submit)submit.disabled=true;
 const payload={destinationId:$('payout-destination').value,amountIdr:Number($('payout-amount').value)};
 const key=payoutKey(payload,'idr-bank');
 let created=false;
 try{
  await api('/api/v1/owner/payouts',{method:'POST',headers:{'Idempotency-Key':key},body:JSON.stringify(payload)});
  created=true;
  try{localStorage.removeItem(payoutRetryStorageKey('idr-bank'))}catch{}
  notice('Payout request submitted. It is not a completed transfer.');
  e.target.reset();
 }catch(err){
  notice(err.message+' If the result is uncertain, retry with the same payout details; the idempotency key will prevent a duplicate request.');
 }finally{if(submit)submit.disabled=false}
 if(created){
  try{await load()}
  catch{notice('Payout request submitted. Balance refresh failed; reload the page to update the status. Do not submit the payout again.')}
 }
};

function parseUsdMinor(value){
 const text=String(value||'').trim();if(!/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,2})?$/.test(text))throw new Error('Enter a valid USD amount with up to two decimal places');
 const [whole,fraction='']=text.split('.');const minor=BigInt(whole)*100n+BigInt((fraction+'00').slice(0,2));if(minor<1n||minor>1000000000n)throw new Error('USD payout amount is outside the allowed range');return Number(minor);
}
$('alternative-destination-form').onsubmit=async e=>{e.preventDefault();try{await api('/api/v1/owner/payout-destinations',{method:'POST',body:JSON.stringify({provider:$('alternative-provider').value,payoutIdentifier:$('alternative-identifier').value.trim()})});notice('Destination added as pending. Complete ownership proof and wait for independent admin review.');e.target.reset();await load()}catch(err){notice(err.message)}};
$('alternative-payout-form').onsubmit=async e=>{
 e.preventDefault();const submit=e.submitter;if(submit)submit.disabled=true;let created=false;
 try{const payload={destinationId:$('alternative-payout-destination').value,amountMinor:parseUsdMinor($('alternative-payout-amount').value)};const key=payoutKey(payload,'usd-alternative');await api('/api/v1/owner/payouts/alternative',{method:'POST',headers:{'Idempotency-Key':key},body:JSON.stringify(payload)});created=true;try{localStorage.removeItem(payoutRetryStorageKey('usd-alternative'))}catch{}notice('USD payout request submitted. It is not a completed transfer.');e.target.reset()}
 catch(err){notice(err.message+' If the result is uncertain, retry with the same details.')}
 finally{if(submit)submit.disabled=false}
 if(created){try{await load()}catch{notice('Payout request submitted; reload to refresh status. Do not submit again.')}}
};
$('alternative-destinations').addEventListener('click',async event=>{
 const challenge=event.target.closest('button[data-wallet-challenge]'),verify=event.target.closest('button[data-wallet-verify]');
 if(challenge){challenge.disabled=true;try{const result=await api('/api/v1/owner/payout-destinations/'+encodeURIComponent(challenge.dataset.walletChallenge)+'/ownership-challenge',{method:'POST',body:'{}'});const area=$('alternative-destinations').querySelector('[data-wallet-message="'+CSS.escape(challenge.dataset.walletChallenge)+'"]');if(area)area.value=result.message;notice('Challenge generated. Sign the exact message with the destination wallet, then paste the signature below.')}catch(err){notice(err.message)}finally{challenge.disabled=false}}
 if(verify){const id=verify.dataset.walletVerify,message=$('alternative-destinations').querySelector('[data-wallet-message="'+CSS.escape(id)+'"]')?.value||'',signature=$('alternative-destinations').querySelector('[data-wallet-signature="'+CSS.escape(id)+'"]')?.value.trim()||'';if(!message||!signature){notice('Generate the challenge and paste the wallet signature first.');return}verify.disabled=true;try{await api('/api/v1/owner/payout-destinations/'+encodeURIComponent(id)+'/verify-signature',{method:'POST',body:JSON.stringify({message,signature})});notice('Wallet signature verified. Destination is waiting for independent admin review.');await load()}catch(err){notice(err.message)}finally{verify.disabled=false}}
});
