let token=null,user=null;const $=id=>document.getElementById(id);
function cookieValue(name){const row=document.cookie.split('; ').find(x=>x.startsWith(name+'='));return row?decodeURIComponent(row.slice(name.length+1)):'';}
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function notice(msg){$('notice').textContent=msg;$('notice').style.display='block';}
async function api(path,opts={}){const headers={'Content-Type':'application/json',...(opts.headers||{})};const csrf=cookieValue('iom_csrf');if(csrf&&opts.method&&opts.method!=='GET')headers['x-csrf-token']=csrf;const r=await fetch(path,{...opts,headers,credentials:'same-origin'});const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.error||'Request failed');return d;}
function money(minor,currency='IDR'){return new Intl.NumberFormat('en-US',{style:'currency',currency,maximumFractionDigits:currency==='IDR'?0:2}).format(Number(minor||0)/(currency==='IDR'?1:100))}
async function load(){const [d,finance]=await Promise.all([api('/api/v1/publisher/overview'),api('/api/v1/publisher/finance')]);const p=d.profile;renderSellerFinance(finance);if(!p){$('verification').textContent='Create your profile';$('listings').innerHTML='<p class="muted small">Create a developer profile to start submitting APIs.</p>';}else{$('legal-name').value=p.legal_name||'';$('display-name').value=p.display_name||'';$('technical-email').value=p.technical_email||'';$('support-url').value=p.support_url||'';$('docs-url').value=p.documentation_url||'';$('verification').textContent='Verification: '+p.verification_status;}
if(p)await loadApiLibrary();$('total-listings').textContent=d.summary.totalListings;$('pending-listings').textContent=d.summary.pendingListings;$('approved-listings').textContent=d.summary.approvedListings;$('mcp-count').textContent=d.summary.mcpServers;
$('listings').innerHTML=d.listings.length?d.listings.map(x=>{const plans=Array.isArray(x.plans)?x.plans:[];const summary=plans.map(p=>p.tier.toUpperCase()+' '+(p.charge_model==='per_skill'?money(p.price_minor,p.currency)+' / '+p.billing_interval:money(p.per_call_price_minor,p.currency)+' / call')).join(' · ');return '<article class="item"><div class="row"><h3>'+esc(x.name)+'</h3><span class="pill">'+esc(x.status)+'</span></div><p class="muted small">'+esc(x.slug)+' · '+esc(x.category)+' · '+new Date(x.created_at).toLocaleDateString()+'</p><p class="muted small">'+(summary?esc(summary):'No active packages configured')+'</p></article>'}).join(''):'<p class="muted small">No API listings submitted yet.</p>';
$('servers').innerHTML=d.mcpServers.length?d.mcpServers.map(x=>{const tools=Array.isArray(x.discovered_tools)?x.discovered_tools:[];const connected=Boolean(x.last_connected_at)&&!x.last_error_code;const label=connected?(x.status==='approved'?'Connected':'Connected · pending review'):x.status;return '<article class="item"><div class="row"><h3>'+esc(x.name)+'</h3><span class="pill '+(connected?'good':'')+'">'+esc(label)+'</span></div><p class="muted small">'+esc(x.endpoint)+' · '+tools.length+' tools discovered</p>'+(tools.length?'<ul class="mcp-tool-list">'+tools.map(t=>'<li><code>'+esc(t.name)+'</code></li>').join('')+'</ul>':'')+'<button class="secondary" data-test="'+esc(x.id)+'">Connect / refresh tools</button></article>'}).join(''):'<p class="muted small">No AI agent connections yet.</p>';
$('servers').querySelectorAll('[data-test]').forEach(b=>b.onclick=async()=>{try{const x=await api('/api/v1/publisher/mcp-servers/'+b.dataset.test+'/test',{method:'POST',body:'{}'});notice('MCP connected. Discovered '+x.toolCount+' tools.');await load()}catch(e){notice(e.message)}});
}
async function loadApiLibrary(q=$('api-library-query')?.value||''){
 const target=$('api-library-results');if(!target)return;
 target.innerHTML='<p class="muted small">Loading API catalogue…</p>';
 try{
  const result=await api('/api/v1/publisher/api-library?q='+encodeURIComponent(q)+'&limit=50');
  target.innerHTML=result.items.length?result.items.map(x=>{
   const claim=x.claim_approved?'<span class="pill good">Ownership approved</span>':x.claim_pending?'<span class="pill">Claim pending review</span>':'<span class="pill">'+esc(x.status)+'</span>';
   const action=x.claim_approved?'<button type="button" class="secondary" data-library-import="'+esc(x.id)+'">Import OpenAPI into listings</button>':(x.claim_pending||x.status==='claimed')?'':'<button type="button" class="secondary" data-library-claim="'+esc(x.id)+'">Claim API ownership</button>'; 
   return '<article class="item"><div class="row"><h3>'+esc(x.name)+'</h3>'+claim+'</div><p class="muted small">'+esc(x.provider_name||'Public API')+' · '+esc(x.category)+' · '+esc(x.api_version||'Version unspecified')+'</p><p>'+esc(x.description||'No description supplied by source.')+'</p><p class="muted small">'+esc(x.license_name||'License not declared')+' · '+(x.documentation_url?'<a href="'+esc(x.documentation_url)+'" target="_blank" rel="noopener noreferrer">Documentation</a>':'Documentation unavailable')+'</p>'+action+'</article>';
  }).join(''):'<p class="muted small">No matching importable API definitions found.</p>';
 }catch(error){target.innerHTML='<p class="muted small">'+esc(error.message)+'</p>';}
}
function payoutRetryStorageKey(){return 'ioam-seller-payout-retry:'+String(user?.id||'seller');}
function renderSellerFinance(data){
 const p=data.profile;$('seller-balance').textContent=money(data.availableBalanceMinor||0,'IDR');
 $('seller-verification').textContent='Verification: '+(p?.verification_status||'profile required');
 $('seller-balance-currencies').textContent=Object.entries(data.balances||{}).filter(([currency])=>currency!=='IDR').map(([currency,value])=>currency+' '+money(value,currency)).join(' · ')||'No other currency balances';
 const destinations=Array.isArray(data.destinations)?data.destinations:[];
 $('seller-destinations').innerHTML=destinations.length?destinations.map(x=>{const label=x.destination_kind==='bank'?(x.bank_code+' ···· '+x.account_last4):(x.provider+' · '+(x.payout_identifier_masked||'protected'));const proof=x.ownership_proof_method||'ownership review pending';return '<article class="item"><div class="row"><strong>'+esc(label)+'</strong><span class="pill '+(x.status==='verified'?'good':'warn')+'">'+esc(x.status)+'</span></div><p class="muted small">'+esc(x.account_name||proof)+' · '+esc(proof)+' · '+esc(x.payout_currency||'IDR')+'</p></article>'}).join(''):'<p class="muted small">No payout destination added yet.</p>';
 const select=$('seller-payout-destination'),previous=select.value,bankDestinations=destinations.filter(x=>x.status==='verified'&&x.destination_kind==='bank'&&x.payout_currency==='IDR');
 select.innerHTML='<option value="">Select a verified bank account</option>'+bankDestinations.map(x=>'<option value="'+esc(x.id)+'">'+esc(x.bank_code)+' ···· '+esc(x.account_last4)+' — '+esc(x.account_name)+'</option>').join('');
 if(bankDestinations.some(x=>x.id===previous))select.value=previous;
 const altSelect=$('seller-alt-payout-destination'),altPrevious=altSelect.value,usdDestinations=destinations.filter(x=>x.status==='verified'&&x.payout_currency==='USD'&&['paypal','crypto'].includes(x.destination_kind));
 altSelect.innerHTML='<option value="">Select a verified USD destination</option>'+usdDestinations.map(x=>'<option value="'+esc(x.id)+'">'+esc(x.provider)+' · '+esc(x.payout_identifier_masked||'protected')+'</option>').join('');
 if(usdDestinations.some(x=>x.id===altPrevious))altSelect.value=altPrevious;
 const verified=p?.verification_status==='verified';
 $('seller-destination-form').querySelector('button[type="submit"]').disabled=!verified;
 const walletOnboarding=['unverified','pending','verified'].includes(p?.verification_status);
 $('seller-connect-wallet').disabled=!walletOnboarding;window.__sellerDestinations=destinations;
 $('seller-payout-form').querySelector('button[type="submit"]').disabled=!verified||!bankDestinations.length;
 $('seller-alt-payout-form').querySelector('button[type="submit"]').disabled=!verified||!usdDestinations.length;
 $('seller-payout-history').innerHTML=data.payouts?.length?data.payouts.map(x=>'<article class="item"><div class="row"><strong>'+money(x.amount_minor,x.currency)+'</strong><span class="pill '+(x.status==='paid'?'good':x.status==='failed'?'warn':'')+'">'+esc(x.status)+'</span></div><p class="muted small">'+new Date(x.requested_at).toLocaleString()+(x.provider_reference?' · '+esc(x.provider_reference):'')+'</p></article>').join(''):'<p class="muted small">No payout requests yet.</p>';
}
$('refresh-finance').onclick=()=>api('/api/v1/publisher/finance').then(renderSellerFinance).catch(e=>notice(e.message));
$('seller-destination-form').onsubmit=async e=>{e.preventDefault();const button=e.target.querySelector('button[type="submit"]');button.disabled=true;try{await api('/api/v1/publisher/payout-destinations',{method:'POST',body:JSON.stringify({bankCode:$('seller-bank-code').value.trim().toUpperCase(),accountName:$('seller-bank-name').value.trim(),accountNumber:$('seller-bank-number').value.trim()})});e.target.reset();notice('Bank destination submitted for independent verification.');await load();}catch(error){notice(error.message)}finally{button.disabled=false;}};
$('seller-alt-payout-form').onsubmit=async e=>{e.preventDefault();const button=e.target.querySelector('button[type="submit"]'),destinationId=$('seller-alt-payout-destination').value,amountMinor=Number($('seller-alt-payout-amount').value);if(!destinationId||!Number.isSafeInteger(amountMinor)||amountMinor<100){notice('Choose a verified USD destination and enter at least USD 1.00.');return;}if(!$('seller-alt-payout-fee-ack').checked){notice('Acknowledge the provider and network fee notice first.');return;}const keyStore=payoutRetryStorageKey()+':usd',payload={destinationId,amountMinor};let saved=null;try{saved=JSON.parse(localStorage.getItem(keyStore)||'null')}catch{}const key=saved&&saved.destinationId===destinationId&&saved.amountMinor===amountMinor?saved.key:crypto.randomUUID();try{localStorage.setItem(keyStore,JSON.stringify({...payload,key}));}catch{notice('Payout retry protection needs browser storage. Enable local storage before submitting.');return;}button.disabled=true;try{const result=await api('/api/v1/publisher/payouts/alternative',{method:'POST',headers:{'Idempotency-Key':key},body:JSON.stringify({...payload,providerFeeAcknowledged:true,feeDisclosureVersion:'provider-fee-2026-12'})});try{localStorage.removeItem(keyStore)}catch{}notice(result.replayed?'Existing USD payout request recovered.':'USD payout request submitted for independent review.');try{await load()}catch{notice('Payout request was created, but balance refresh failed. Reload to update its status; do not submit a new request.');}}catch(error){notice(error.message+' Retry with the same amount and destination to safely reuse the request key.');}finally{button.disabled=false;}};
$('seller-payout-form').onsubmit=async e=>{e.preventDefault();const button=e.target.querySelector('button[type="submit"]'),destinationId=$('seller-payout-destination').value,amountIdr=Number($('seller-payout-amount').value);if(!destinationId||!Number.isSafeInteger(amountIdr)||amountIdr<10000){notice('Choose a verified destination and enter a valid payout amount.');return;}
 const keyStore=payoutRetryStorageKey(),payload={destinationId,amountIdr};let saved=null;try{saved=JSON.parse(localStorage.getItem(keyStore)||'null')}catch{}
 const key=saved&&saved.destinationId===destinationId&&saved.amountIdr===amountIdr?saved.key:crypto.randomUUID();
 try{localStorage.setItem(keyStore,JSON.stringify({...payload,key}));}catch{notice('Payout retry protection needs browser storage. Enable local storage before submitting.');return;}button.disabled=true;
 try{const result=await api('/api/v1/publisher/payouts',{method:'POST',headers:{'Idempotency-Key':key},body:JSON.stringify(payload)});try{localStorage.removeItem(keyStore)}catch{}notice(result.replayed?'Existing payout request recovered.':'Payout request submitted for independent review.');try{await load()}catch{notice('Payout request was created, but balance refresh failed. Reload the page to update its status; do not submit a new request.');}}
 catch(error){notice(error.message+' Retry with the same amount and destination to safely reuse the request key.');}
 finally{button.disabled=false;}
};
async function restoreSeller(){try{const d=await api('/api/v1/auth/me');if(d.user?.role!=='seller')return;user=d.user;$('login-card').classList.add('hidden');$('workspace').classList.remove('hidden');$('logout').classList.remove('hidden');$('current-account').classList.remove('hidden');$('current-account-email').textContent=user.email;await load();}catch{}}
$('logout').onclick=async()=>{const button=$('logout');button.disabled=true;try{await api('/api/v1/auth/logout',{method:'POST',body:'{}'})}catch{}token=null;user=null;window.location.replace('/');};
$('refresh').onclick=()=>load().catch(e=>notice(e.message));
$('profile-form').onsubmit=async e=>{e.preventDefault();try{const d=await api('/api/v1/publisher/profile',{method:'POST',body:JSON.stringify({legalName:$('legal-name').value,displayName:$('display-name').value,technicalEmail:$('technical-email').value,supportUrl:$('support-url').value||undefined,documentationUrl:$('docs-url').value||undefined})});notice('Developer profile saved. Verification: '+d.verification_status);await load()}catch(e){notice(e.message)}};
function buildListingPlans(){
 const plans=[];
 for(const tier of ['basic','plus','pro']){
  const model=$('plan-'+tier+'-model').value,currency=$('plan-'+tier+'-currency').value;
  const includedCalls=model==='per_call'?0:Number($('plan-'+tier+'-included').value||0),rawMax=$('plan-'+tier+'-max').value.trim(),maxCalls=rawMax?Number(rawMax):null;
  const perCallPriceMinor=Number($('plan-'+tier+'-percall').value||0),overageEnabled=model==='per_skill'&&$('plan-'+tier+'-overage-on').checked,overagePriceMinor=Number($('plan-'+tier+'-overage').value||0);
  for(const interval of ['month','year']){
   const priceMinor=Number($('plan-'+tier+'-'+interval).value||0);
   if(model==='per_skill'&&priceMinor<=0)throw new Error(tier.toUpperCase()+' needs a positive monthly and yearly per-skill price.');
   if(model==='per_call'&&perCallPriceMinor<=0)throw new Error(tier.toUpperCase()+' needs a positive per-call price.');
   if(maxCalls!==null&&maxCalls<includedCalls)throw new Error(tier.toUpperCase()+' maximum calls cannot be below included calls.');
   if(overageEnabled&&overagePriceMinor<=0)throw new Error(tier.toUpperCase()+' over-limit price must be positive.');
   plans.push({tier,chargeModel:model,currency,billingInterval:interval,priceMinor:model==='per_skill'?priceMinor:0,includedCalls,maxCalls,perCallPriceMinor:model==='per_call'?perCallPriceMinor:0,overageEnabled,overagePriceMinor:model==='per_skill'&&overageEnabled?overagePriceMinor:0});
  }
 }
 return plans;
}
$('api-library-search').onsubmit=async e=>{e.preventDefault();await loadApiLibrary($('api-library-query').value)};
$('api-library-refresh').onclick=()=>loadApiLibrary().catch(e=>notice(e.message));
$('api-library-results').addEventListener('click',async e=>{
 const claim=e.target.closest('[data-library-claim]'),imp=e.target.closest('[data-library-import]');
 if(claim){
  const evidenceUrl=window.prompt('Public HTTPS URL proving API ownership or distribution authorization:');if(!evidenceUrl)return;
  const attestation=window.prompt('Attest that you own or are authorized to distribute this API, including evidence details (minimum 30 characters):');if(!attestation)return;
  try{await api('/api/v1/publisher/api-library/'+encodeURIComponent(claim.dataset.libraryClaim)+'/claim',{method:'POST',body:JSON.stringify({evidenceUrl,attestation})});notice('Ownership claim submitted for independent Admin review.');await loadApiLibrary();}catch(error){notice(error.message)}
 }
 if(imp){
  const slug=window.prompt('Unique listing slug (lowercase letters, numbers and hyphens):');if(!slug)return;
  const baseUrl=window.prompt('Upstream API base URL (HTTPS):');if(!baseUrl)return;
  const healthCheckUrl=window.prompt('Health-check URL on the same upstream origin:');if(!healthCheckUrl)return;
  const upstreamAuthRef=window.prompt('Existing server secret reference (e.g. MCP_SECRET_VENDOR_API):');if(!upstreamAuthRef)return;
  const privacyRaw=window.prompt('Privacy declaration JSON:',JSON.stringify({storesSensitiveData:false,usesThirdParties:true,prohibitedUseAttested:true}));if(!privacyRaw)return;
  try{
   const privacyDeclaration=JSON.parse(privacyRaw);
   const result=await api('/api/v1/publisher/api-library/'+encodeURIComponent(imp.dataset.libraryImport)+'/import',{method:'POST',body:JSON.stringify({slug,baseUrl,healthCheckUrl,upstreamAuthRef,privacyDeclaration,rateLimitPerMinute:60,timeoutMs:30000})});
   notice('API imported as '+result.listing.status+' draft. Configure all six Basic/Plus/Pro plans, then submit for security review.');
   document.querySelector('[data-tab="listings"]').click();await load();
  }catch(error){notice(error instanceof SyntaxError?'Privacy declaration must be valid JSON.':error.message)}
 }
});
$('api-form').onsubmit=async e=>{e.preventDefault();try{
 const openApiDocument=JSON.parse($('openapi').value),privacyDeclaration=JSON.parse($('privacy').value);
 const plans=buildListingPlans();
 const created=await api('/api/v1/publisher/apis',{method:'POST',body:JSON.stringify({slug:$('slug').value,name:$('api-name').value,category:$('category').value,description:$('description').value,baseUrl:$('base-url').value,healthCheckUrl:$('health-url').value,openApiDocument,upstreamAuthRef:$('secret-ref').value,rateLimitPerMinute:Number($('rate-limit').value),timeoutMs:Number($('timeout').value),privacyDeclaration})});
 await api('/api/v1/publisher/apis/'+created.id+'/plans',{method:'POST',body:JSON.stringify({plans})});
 notice('API listing and Basic, Plus, Pro monthly/yearly packages submitted for review.');e.target.reset();await load();
}catch(e){notice(e instanceof SyntaxError?'OpenAPI and privacy declaration must be valid JSON.':e.message)}};
$('mcp-form').onsubmit=async e=>{e.preventDefault();const submit=e.target.querySelector('button[type="submit"],button:not([type])');if(submit){submit.disabled=true;submit.textContent='Connecting…'}try{const authType=$('mcp-auth-type').value;const bearerToken=$('mcp-token').value;if(authType==='bearer'&&!bearerToken)throw new Error('Enter the Bearer token for this MCP server.');const created=await api('/api/v1/publisher/mcp-servers',{method:'POST',body:JSON.stringify({name:$('mcp-name').value,endpoint:$('mcp-endpoint').value,authType,bearerToken:authType==='bearer'?bearerToken:undefined})});try{const result=await api('/api/v1/publisher/mcp-servers/'+created.id+'/test',{method:'POST',body:'{}'});notice('Connected successfully. '+result.toolCount+' tools discovered.');e.target.reset()}catch(connectError){notice('Connection saved, but handshake failed: '+connectError.message)}await load()}catch(e){notice(e.message)}finally{if(submit){submit.disabled=false;submit.textContent='Register MCP connection'}}};
for(const tier of ['basic','plus','pro']){
 const model=$('plan-'+tier+'-model'),perCall=$('plan-'+tier+'-percall').parentElement,overage=$('plan-'+tier+'-overage-on').parentElement,overagePrice=$('plan-'+tier+'-overage').parentElement,included=$('plan-'+tier+'-included').parentElement,month=$('plan-'+tier+'-month').parentElement,year=$('plan-'+tier+'-year').parentElement;
 const sync=()=>{const payPerCall=model.value==='per_call';perCall.hidden=!payPerCall;overage.hidden=payPerCall;overagePrice.hidden=payPerCall;included.hidden=payPerCall;month.hidden=payPerCall;year.hidden=payPerCall;};
 model.addEventListener('change',sync);sync();
}
document.querySelectorAll('[data-tab]').forEach(tab=>tab.addEventListener('click',()=>{
 const target=tab.dataset.tab;
 document.querySelectorAll('[data-tab]').forEach(item=>{const active=item===tab;item.classList.toggle('active',active);item.setAttribute('aria-selected',String(active));});
 document.querySelectorAll('.workspace-tab-panel').forEach(panel=>panel.classList.toggle('hidden',panel.id!=='tab-'+target));
}));
const params=new URLSearchParams(location.search);if(params.get('login')==='success'){history.replaceState({},'',location.pathname);notice('Google sign-in successful.');}restoreSeller();
function toast(message,kind='success'){const t=$('toast');t.textContent=message;t.className='toast '+kind;clearTimeout(toast.timer);toast.timer=setTimeout(()=>t.classList.add('hidden'),kind==='error'?8000:5000);}
function syncPayoutMethod(){const paypal=$('seller-alt-provider').value==='paypal_business';$('seller-alt-identifier-field').classList.toggle('hidden',!paypal);$('seller-alt-identifier').required=paypal;$('seller-connect-wallet').textContent=paypal?'Save PayPal':'Connect wallet';}
$('seller-alt-provider').addEventListener('change',syncPayoutMethod);syncPayoutMethod();
async function registerOrResumeWallet(provider,address){
 try{return await api('/api/v1/publisher/payout-destinations/alternative',{method:'POST',body:JSON.stringify({provider,payoutIdentifier:address})});}
 catch(error){
  // The same wallet may already be registered from an earlier attempt that was not signed; resume it.
  const masked=address.slice(0,6)+'\u2026'+address.slice(-4);
  const finance=await api('/api/v1/publisher/finance');
  const existing=(finance.destinations||[]).find(x=>x.provider===provider&&x.payout_identifier_masked===masked&&['pending','verified'].includes(x.status));
  if(existing)return existing;
  throw error;
 }
}
$('seller-alternative-destination-form').onsubmit=async e=>{
 e.preventDefault();
 const provider=$('seller-alt-provider').value,button=$('seller-connect-wallet'),W=window.IOMWallet,label=button.textContent;
 button.disabled=true;
 try{
  if(provider==='paypal_business'){
   const email=$('seller-alt-identifier').value.trim();
   if(!email)throw new Error('Enter your PayPal email.');
   button.textContent='Saving…';
   await api('/api/v1/publisher/payout-destinations/alternative',{method:'POST',body:JSON.stringify({provider,payoutIdentifier:email})});
   $('seller-alt-identifier').value='';
   toast('PayPal saved. It will be checked before the first PayPal payout.');
  }else{
   if(!W||!W.supports(provider))throw new Error('This payout method is not available yet.');
   if(!W.available(provider))throw new Error('No '+W.walletName(provider)+' found. On a phone, open this page inside the wallet app\'s browser.');
   button.textContent='Connecting wallet…';
   const address=await W.connect(provider);
   const destination=await registerOrResumeWallet(provider,address);
   if(destination.status!=='verified'){
    const challenge=await api('/api/v1/publisher/payout-destinations/'+encodeURIComponent(destination.id)+'/ownership-challenge',{method:'POST',body:'{}'});
    button.textContent='Approve in your wallet…';
    const signature=await W.sign(provider,address,challenge.message);
    button.textContent='Verifying…';
    await api('/api/v1/publisher/payout-destinations/'+encodeURIComponent(destination.id)+'/verify-signature',{method:'POST',body:JSON.stringify({message:challenge.message,signature:String(signature).trim()})});
   }
   toast('Wallet connected: '+address.slice(0,6)+'\u2026'+address.slice(-4));
  }
  await load();
 }catch(error){
  const msg=error?.code===4001||/reject|denied|cancel/i.test(error?.message||'')?'You cancelled the request in your wallet.':(error?.message||'Something went wrong.');
  toast('Failed: '+msg,'error');
  try{await load()}catch{}
 }finally{button.disabled=false;button.textContent=label;syncPayoutMethod();}
};
