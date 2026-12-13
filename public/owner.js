let token=null,user=null;const $=id=>document.getElementById(id);const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function notice(m){$('notice').textContent=m;$('notice').style.display='block'}
async function api(path,opts={}){const headers={'Content-Type':'application/json',...(opts.headers||{})};if(token)headers.Authorization='Bearer '+token;const r=await fetch(path,{...opts,headers});const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.error||'Request failed');return d}
function theme(){const root=document.documentElement;let v='light';try{v=localStorage.getItem('ioapimarket-theme')||'light'}catch{}const apply=x=>{const dark=x==='dark';root.dataset.theme=dark?'dark':'light';document.querySelector('meta[name="theme-color"]').content=dark?'#09090b':'#fafafa';$('theme-toggle').classList.toggle('is-dark',dark); $('theme-toggle').setAttribute('aria-label',dark?'Switch to light mode':'Switch to dark mode');$('theme-toggle').title=dark?'Switch to light mode':'Switch to dark mode';$('theme-toggle').setAttribute('aria-checked',String(dark))};apply(v);$('theme-toggle').onclick=()=>{v=root.dataset.theme==='dark'?'light':'dark';apply(v);try{localStorage.setItem('ioapimarket-theme',v)}catch{}}}
const idr=n=>new Intl.NumberFormat('id-ID',{style:'currency',currency:'IDR',maximumFractionDigits:0}).format(Number(n||0));
function formatMinor(value,currency){const amount=BigInt(String(value||'0'));if(currency==='IDR')return idr(amount.toString());const negative=amount<0n,absolute=negative?-amount:amount,whole=absolute/100n,fraction=String(absolute%100n).padStart(2,'0');return currency+' '+(negative?'-':'')+new Intl.NumberFormat('en-US',{maximumFractionDigits:0}).format(whole)+'.'+fraction;}
function isOwnerPayoutEligible(x){return x.status==='verified'&&x.destination_kind==='bank'&&x.payout_currency==='IDR'&&['bank_transfer','wise_business'].includes(x.provider);}
function payoutDestinationLabel(x){const provider=String(x.provider||'payout').replaceAll('_',' ');if(x.destination_kind==='bank')return provider+' · '+(x.bank_code||'Bank')+' ···· '+(x.account_last4||'—');if(x.destination_kind==='paypal')return provider+' · '+(x.payout_identifier_masked||'masked account')+' · '+(x.payout_currency||'USD');if(x.destination_kind==='crypto')return (x.payout_asset||'Crypto')+' '+(x.payout_network||'')+' · '+(x.payout_identifier_masked||'masked address')+' · '+(x.payout_currency||'USD');return provider+' · '+(x.payout_currency||'currency pending');}
function payoutDestinationDetail(x){if(x.destination_kind==='bank')return x.account_name||'Bank account';if(x.destination_kind==='paypal')return 'PayPal Business destination';if(x.destination_kind==='crypto')return 'Crypto payout destination';return 'Payout destination';}
async function load(){const d=await api('/api/v1/owner/finance');$('balance').textContent=idr(d.availableBalanceMinor);const nonIdr=Object.entries(d.balances||{}).filter(([c])=>c!=='IDR');$('balance-currencies').textContent=nonIdr.length?nonIdr.map(([c,v])=>formatMinor(v,c)).join(' · ')+' · Non-IDR accruals are not payout-eligible yet; payout requests support IDR only.':'Payout requests currently support IDR only.';$('dest-count').textContent=d.destinations.length;$('settlement-count').textContent=d.settlementAccounts.length;$('payout-count').textContent=d.payouts.length;
$('owner-profile').innerHTML=d.profile?'<div class="grid"><div><span class="muted small">Entity</span><p>'+esc(d.profile.entity_type||'—')+'</p></div><div><span class="muted small">Company</span><p>'+esc(d.profile.company_name||'—')+'</p></div><div><span class="muted small">NIB</span><p>'+esc(d.profile.nib||'—')+'</p></div><div><span class="muted small">Merchant verification</span><p><span class="pill">'+esc(d.profile.merchant_verification_status||'pending')+'</span></p></div><div><span class="muted small">Payout KYC</span><p><span class="pill">'+esc(d.profile.payout_kyc_status||'pending')+'</span></p></div></div>':'<p>No PT Perorangan owner profile found.</p>';
if(d.profile){$('legal-name').value=d.profile.legal_name||'';$('profile-email').value=d.profile.email||'';$('company-name').value=d.profile.company_name||'';$('nib').value=d.profile.nib||'';$('npwp-company').value=d.profile.npwp_company||'';$('ahu-number').value=d.profile.ahu_registration_number||'';$('registered-address').value=d.profile.registered_address||'';}
$('destinations').innerHTML=d.destinations.length?d.destinations.map(x=>'<article class="item"><div class="row"><b>'+esc(payoutDestinationLabel(x))+'</b><span class="pill">'+esc(x.status)+'</span></div><p class="muted small">'+esc(payoutDestinationDetail(x))+(x.is_default?' · Default':'')+'</p></article>').join(''):'<p class="muted small">No payout destinations.</p>';
$('payout-destination').innerHTML='<option value="">Select eligible IDR bank destination</option>'+d.destinations.filter(isOwnerPayoutEligible).map(x=>'<option value="'+esc(x.id)+'">'+esc(payoutDestinationLabel(x))+'</option>').join('');
$('settlement-accounts').innerHTML=d.settlementAccounts.length?d.settlementAccounts.map(x=>'<article class="item"><div class="row"><b>'+esc(x.provider.replaceAll('_',' '))+' · '+esc(x.account_label)+'</b><span class="pill">'+esc(x.verification_status)+'</span></div><p class="muted small">'+esc(x.payout_method)+' · '+esc(x.settlement_currency)+' · '+esc(x.eligibility_status)+'</p></article>').join(''):'<p class="muted small">No settlement accounts registered.</p>';
$('payouts').innerHTML=d.payouts.length?d.payouts.map(x=>'<article class="item"><div class="row"><b>'+idr(x.amount_minor)+'</b><span class="pill">'+esc(x.status)+'</span></div><p class="muted small">'+esc((x.payout_provider||'bank_transfer').replaceAll('_',' '))+' · '+new Date(x.requested_at).toLocaleString()+' · '+esc(x.provider_reference||'Awaiting provider reference')+'</p></article>').join(''):'<p class="muted small">No payout requests.</p>';
$('settlements').innerHTML=d.settlements.length?d.settlements.map(x=>'<article class="item"><div class="row"><b>'+esc(x.provider.replaceAll('_',' '))+' · '+formatMinor(x.net_amount_minor,x.currency)+'</b><span class="pill">'+esc(x.status)+'</span></div><p class="muted small">Gross '+formatMinor(x.gross_amount_minor,x.currency)+' · Fee '+formatMinor(x.fee_amount_minor,x.currency)+' · '+esc(x.currency)+'</p></article>').join(''):'<p class="muted small">No provider settlements recorded.</p>';
}
$('profile-form').onsubmit=async e=>{e.preventDefault();try{await api('/api/v1/owner/profile',{method:'PUT',body:JSON.stringify({legalName:$('legal-name').value,email:$('profile-email').value,companyName:$('company-name').value,nib:$('nib').value,npwpCompany:$('npwp-company').value,ahuRegistrationNumber:$('ahu-number').value,registeredAddress:$('registered-address').value})});notice('PT Perorangan profile saved. Verification status is pending independent admin review.');await load()}catch(e){notice(e.message)}};
$('login').onclick=async()=>{try{const d=await api('/api/v1/auth/login',{method:'POST',body:JSON.stringify({email:$('email').value,password:$('password').value})});if(d.user.role!=='owner')throw new Error('This portal requires an Owner account. Your role is '+d.user.role+'.');token=d.token;user=d.user;$('login-card').classList.add('hidden');$('workspace').classList.remove('hidden');$('logout').classList.remove('hidden');$('current-account').classList.remove('hidden');$('current-account-email').textContent=user.email;$('session').textContent=user.email+' · Owner';await load()}catch(e){$('login-message').textContent=e.message}};
$('logout').onclick=async()=>{try{await api('/api/v1/auth/logout',{method:'POST',body:'{}'})}catch{}token=null;user=null;$('workspace').classList.add('hidden');$('login-card').classList.remove('hidden');$('logout').classList.add('hidden');$('current-account').classList.add('hidden');$('current-account-email').textContent='';$('session').textContent='Not connected';$('password').value=''};
$('refresh').onclick=()=>load().catch(e=>notice(e.message));
$('bank-form').onsubmit=async e=>{e.preventDefault();try{await api('/api/v1/owner/payout-destinations',{method:'POST',body:JSON.stringify({provider:$('payout-provider').value,bankCode:$('bank-code').value,accountName:$('account-name').value,accountNumber:$('account-number').value})});notice('Payout destination submitted for verification.');e.target.reset();await load()}catch(e){notice(e.message)}};
$('settlement-form').onsubmit=async e=>{e.preventDefault();try{await api('/api/v1/owner/settlement-accounts',{method:'POST',body:JSON.stringify({provider:$('provider').value,payoutMethod:$('payout-method').value,accountLabel:$('account-label').value,settlementCurrency:$('settlement-currency').value,externalAccountReference:$('external-reference').value||undefined,accountEmail:$('account-email').value||undefined})});notice('Settlement account registered. Independent verification is still required.');e.target.reset();await load()}catch(e){notice(e.message)}};
let payoutRetry=null;
function payoutRetryStorageKey(){return 'ioam-payout-retry:'+String(user?.id||'owner');}
function payoutKey(payload){
 const fingerprint=JSON.stringify(payload),storageKey=payoutRetryStorageKey();
 try{const saved=JSON.parse(localStorage.getItem(storageKey)||'null');if(saved&&saved.fingerprint===fingerprint&&saved.key)return saved.key;}catch{}
 if(payoutRetry&&payoutRetry.fingerprint===fingerprint)return payoutRetry.key;
 const key=crypto.randomUUID();payoutRetry={fingerprint,key};
 try{localStorage.setItem(storageKey,JSON.stringify(payoutRetry))}catch{}
 return key;
}
$('payout-form').onsubmit=async e=>{
 e.preventDefault();
 const submit=e.submitter;if(submit)submit.disabled=true;
 const payload={destinationId:$('payout-destination').value,amountIdr:Number($('payout-amount').value)};
 const key=payoutKey(payload);
 let created=false;
 try{
  await api('/api/v1/owner/payouts',{method:'POST',headers:{'Idempotency-Key':key},body:JSON.stringify(payload)});
  created=true;
  payoutRetry=null;try{localStorage.removeItem(payoutRetryStorageKey())}catch{}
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
theme();
