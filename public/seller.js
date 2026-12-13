let token=null,user=null;const $=id=>document.getElementById(id);
function cookieValue(name){const row=document.cookie.split('; ').find(x=>x.startsWith(name+'='));return row?decodeURIComponent(row.slice(name.length+1)):'';}
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function notice(msg){$('notice').textContent=msg;$('notice').style.display='block';}
async function api(path,opts={}){const headers={'Content-Type':'application/json',...(opts.headers||{})};const csrf=cookieValue('iom_csrf');if(csrf&&opts.method&&opts.method!=='GET')headers['x-csrf-token']=csrf;const r=await fetch(path,{...opts,headers,credentials:'same-origin'});const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.error||'Request failed');return d;}
function money(minor,currency='IDR'){return new Intl.NumberFormat('en-US',{style:'currency',currency,maximumFractionDigits:currency==='IDR'?0:2}).format(Number(minor||0)/(currency==='IDR'?1:100))}
async function load(){const [d,finance]=await Promise.all([api('/api/v1/publisher/overview'),api('/api/v1/publisher/finance')]);const p=d.profile;renderSellerFinance(finance);if(!p){$('verification').textContent='Create your profile';$('listings').innerHTML='<p class="muted small">Create a developer profile to start submitting APIs.</p>';}else{$('legal-name').value=p.legal_name||'';$('display-name').value=p.display_name||'';$('technical-email').value=p.technical_email||'';$('support-url').value=p.support_url||'';$('docs-url').value=p.documentation_url||'';$('verification').textContent='Verification: '+p.verification_status;}
$('total-listings').textContent=d.summary.totalListings;$('pending-listings').textContent=d.summary.pendingListings;$('approved-listings').textContent=d.summary.approvedListings;$('mcp-count').textContent=d.summary.mcpServers;
$('listings').innerHTML=d.listings.length?d.listings.map(x=>{const plans=Array.isArray(x.plans)?x.plans:[];const summary=plans.map(p=>p.tier.toUpperCase()+' '+(p.charge_model==='per_skill'?money(p.price_minor,p.currency)+' / '+p.billing_interval:money(p.per_call_price_minor,p.currency)+' / call')).join(' · ');return '<article class="item"><div class="row"><h3>'+esc(x.name)+'</h3><span class="pill">'+esc(x.status)+'</span></div><p class="muted small">'+esc(x.slug)+' · '+esc(x.category)+' · '+new Date(x.created_at).toLocaleDateString()+'</p><p class="muted small">'+(summary?esc(summary):'No active packages configured')+'</p></article>'}).join(''):'<p class="muted small">No API listings submitted yet.</p>';
$('servers').innerHTML=d.mcpServers.length?d.mcpServers.map(x=>{const tools=Array.isArray(x.discovered_tools)?x.discovered_tools:[];const connected=Boolean(x.last_connected_at)&&!x.last_error_code;const label=connected?(x.status==='approved'?'Connected':'Connected · pending review'):x.status;return '<article class="item"><div class="row"><h3>'+esc(x.name)+'</h3><span class="pill '+(connected?'good':'')+'">'+esc(label)+'</span></div><p class="muted small">'+esc(x.endpoint)+' · '+tools.length+' tools discovered</p>'+(tools.length?'<ul class="mcp-tool-list">'+tools.map(t=>'<li><code>'+esc(t.name)+'</code></li>').join('')+'</ul>':'')+'<button class="secondary" data-test="'+esc(x.id)+'">Connect / refresh tools</button></article>'}).join(''):'<p class="muted small">No AI agent connections yet.</p>';
$('servers').querySelectorAll('[data-test]').forEach(b=>b.onclick=async()=>{try{const x=await api('/api/v1/publisher/mcp-servers/'+b.dataset.test+'/test',{method:'POST',body:'{}'});notice('MCP connected. Discovered '+x.toolCount+' tools.');await load()}catch(e){notice(e.message)}});
}
function payoutRetryStorageKey(){return 'ioam-seller-payout-retry:'+String(user?.id||'seller');}
function renderSellerFinance(data){
 const p=data.profile;$('seller-balance').textContent=money(data.availableBalanceMinor||0,'IDR');
 $('seller-verification').textContent='Verification: '+(p?.verification_status||'profile required');\n $('seller-balance-currencies').textContent=Object.entries(data.balances||{}).filter(([currency])=>currency!=='IDR').map(([currency,value])=>currency+' '+money(value,currency)).join(' · ')||'No other currency balances';
 const destinations=Array.isArray(data.destinations)?data.destinations:[];
 $('seller-destinations').innerHTML=destinations.length?destinations.map(x=>'<article class="item"><div class="row"><strong>'+esc(x.bank_code)+' ···· '+esc(x.account_last4)+'</strong><span class="pill '+(x.status==='verified'?'good':'warn')+'">'+esc(x.status)+'</span></div><p class="muted small">'+esc(x.account_name)+'</p></article>').join(''):'<p class="muted small">No bank destination added yet.</p>';
 const select=$('seller-payout-destination'),previous=select.value;
 select.innerHTML='<option value="">Select a verified bank account</option>'+destinations.filter(x=>x.status==='verified').map(x=>'<option value="'+esc(x.id)+'">'+esc(x.bank_code)+' ···· '+esc(x.account_last4)+' — '+esc(x.account_name)+'</option>').join('');
 if(destinations.some(x=>x.id===previous&&x.status==='verified'))select.value=previous;
 const verified=p?.verification_status==='verified';
 $('seller-destination-form').querySelector('button[type="submit"]').disabled=!verified;
 $('seller-payout-form').querySelector('button[type="submit"]').disabled=!verified||!destinations.some(x=>x.status==='verified');
 $('seller-payout-history').innerHTML=data.payouts?.length?data.payouts.map(x=>'<article class="item"><div class="row"><strong>'+money(x.amount_minor,x.currency)+'</strong><span class="pill '+(x.status==='paid'?'good':x.status==='failed'?'warn':'')+'">'+esc(x.status)+'</span></div><p class="muted small">'+new Date(x.requested_at).toLocaleString()+(x.provider_reference?' · '+esc(x.provider_reference):'')+'</p></article>').join(''):'<p class="muted small">No payout requests yet.</p>';
}
$('refresh-finance').onclick=()=>api('/api/v1/publisher/finance').then(renderSellerFinance).catch(e=>notice(e.message));
$('seller-destination-form').onsubmit=async e=>{e.preventDefault();const button=e.target.querySelector('button[type="submit"]');button.disabled=true;try{await api('/api/v1/publisher/payout-destinations',{method:'POST',body:JSON.stringify({bankCode:$('seller-bank-code').value.trim().toUpperCase(),accountName:$('seller-bank-name').value.trim(),accountNumber:$('seller-bank-number').value.trim()})});e.target.reset();notice('Bank destination submitted for independent verification.');await load();}catch(error){notice(error.message)}finally{button.disabled=false;}};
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
