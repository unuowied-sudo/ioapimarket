let token=null,user=null;const $=id=>document.getElementById(id);
function cookieValue(name){const row=document.cookie.split('; ').find(x=>x.startsWith(name+'='));return row?decodeURIComponent(row.slice(name.length+1)):'';}
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function notice(msg){$('notice').textContent=msg;$('notice').style.display='block';}
async function api(path,opts={}){const headers={'Content-Type':'application/json',...(opts.headers||{})};const csrf=cookieValue('iom_csrf');if(csrf&&opts.method&&opts.method!=='GET')headers['x-csrf-token']=csrf;const r=await fetch(path,{...opts,headers,credentials:'same-origin'});const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.error||'Request failed');return d;}
function money(minor,currency='IDR'){return new Intl.NumberFormat('en-US',{style:'currency',currency,maximumFractionDigits:currency==='IDR'?0:2}).format(Number(minor||0)/(currency==='IDR'?1:100))}
async function load(){const [d,finance]=await Promise.all([api('/api/v1/publisher/overview'),api('/api/v1/publisher/finance')]);const p=d.profile;renderSellerFinance(finance);if(!p){$('verification').textContent='Create your profile';$('listings').innerHTML='<p class="muted small">Create a developer profile to start submitting APIs.</p>';}else{$('legal-name').value=p.legal_name||'';$('display-name').value=p.display_name||'';$('technical-email').value=p.technical_email||'';$('support-url').value=p.support_url||'';$('docs-url').value=p.documentation_url||'';$('verification').textContent='Verification: '+p.verification_status;}
if(p)await loadApiLibrary();$('total-listings').textContent=d.summary.totalListings;$('pending-listings').textContent=d.summary.pendingListings;$('approved-listings').textContent=d.summary.approvedListings;$('mcp-count').textContent=d.summary.mcpServers;
$('listings').innerHTML=d.listings.length?d.listings.map(x=>{const plans=Array.isArray(x.plans)?x.plans:[];const summary=plans.map(p=>p.tier.toUpperCase()+' '+(p.charge_model==='per_skill'?money(p.price_minor,p.currency)+' / '+p.billing_interval:money(p.per_call_price_minor,p.currency)+' / call')).join(' · ');return '<article class="item"><div class="row"><h3>'+esc(x.name)+'</h3><span class="pill">'+esc({submitted:'Waiting for review',reviewing:'Changes requested',rejected:'Sent back',approved:'Live',draft:'Draft'}[x.status]||x.status)+'</span></div><p class="muted small">'+esc(x.slug)+' · '+esc(x.category)+' · '+new Date(x.created_at).toLocaleDateString()+'</p><p class="muted small">'+(summary?esc(summary):'No active packages configured')+'</p><p class="muted small">'+(x.seller_mcp_server_id?'Uses your connected MCP server':(x.upstream_auth_type==='none'?'No API key needed':x.upstream_auth_type==='env_ref'?'API key: platform-managed (legacy). Press Set API key to use your own.':'API key saved (encrypted)'))+'</p><div class="row" style="justify-content:flex-start;gap:8px">'+(x.seller_mcp_server_id?'':'<button type="button" class="secondary" data-listing-key="'+esc(x.id)+'">Set API key</button>')+'<button type="button" class="secondary" data-listing-packages="'+esc(x.id)+'">Save packages from the form</button></div></article>'}).join(''):'<p class="muted small">No API listings submitted yet.</p>';
$('servers').innerHTML=d.mcpServers.length?d.mcpServers.map(x=>{const tools=Array.isArray(x.discovered_tools)?x.discovered_tools:[];const connected=Boolean(x.last_connected_at)&&!x.last_error_code;const label=connected?(x.status==='approved'?'Connected':'Connected · pending review'):x.status;return '<article class="item"><div class="row"><h3>'+esc(x.name)+'</h3><span class="pill '+(connected?'good':'')+'">'+esc(label)+'</span></div><p class="muted small">'+esc(x.endpoint)+' · '+tools.length+' tools discovered</p>'+(tools.length?'<ul class="mcp-tool-list">'+tools.map(t=>'<li><code>'+esc(t.name)+'</code></li>').join('')+'</ul>':'')+'<button class="secondary" data-test="'+esc(x.id)+'">Connect / refresh tools</button>'+(connected?' <button type="button" class="secondary" data-mcp-sell="'+esc(x.id)+'">Sell on Marketplace</button>':'')+'</article>'}).join(''):'<p class="muted small">No AI agent connections yet.</p>';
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
 const p=data.profile;$('seller-balance').textContent=money(data.balances?.USD||0,'USD');
 $('seller-verification').textContent='Verification: '+(p?.verification_status||'profile required');
 $('seller-balance-currencies').textContent=Object.entries(data.balances||{}).filter(([currency,value])=>currency!=='USD'&&BigInt(String(value||'0'))!==0n).map(([currency,value])=>currency+' '+money(value,currency)).join(' · ')||'No other currency balances';
 const destinations=Array.isArray(data.destinations)?data.destinations:[];
 const approved=p?.verification_status==='verified';
 const usdWallets=destinations.filter(x=>x.destination_kind!=='bank'&&x.status!=='disabled');
 $('seller-destinations').innerHTML=usdWallets.length?usdWallets.map(x=>walletCard(x,approved)).join(''):'<p class="muted small">No payout wallet connected yet.</p>';
 window.__sellerPayoutPolicy=data.payoutPolicy||{minimumMinor:100,walletCoolingHours:24};if($('seller-cooling-hours'))$('seller-cooling-hours').textContent=String(window.__sellerPayoutPolicy.walletCoolingHours);
 scheduleTransferCheck(usdWallets.filter(x=>x.status==='pending'&&x.transfer_challenge));
 const altSelect=$('seller-alt-payout-destination'),altPrevious=altSelect.value,usdDestinations=destinations.filter(x=>x.status==='verified'&&x.payout_currency==='USD'&&['crypto','paypal'].includes(x.destination_kind));
 altSelect.innerHTML='<option value="">Select a verified USD destination</option>'+usdDestinations.map(x=>{const cooling=coolingUntil(x);return '<option value="'+esc(x.id)+'"'+(cooling?' disabled':'')+'>'+esc(x.label?x.label+' · ':'')+esc(networkName(x.provider))+' · '+esc(x.payout_identifier_masked||'protected')+(cooling?' (opens '+esc(cooling.toLocaleString())+')':'')+'</option>'}).join('');
 if(usdDestinations.some(x=>x.id===altPrevious&&!coolingUntil(x)))altSelect.value=altPrevious;syncFirstPayoutHint();
 const verified=p?.verification_status==='verified';
 const walletOnboarding=['unverified','pending','verified'].includes(p?.verification_status);
 $('seller-connect-wallet').disabled=!walletOnboarding;window.__sellerDestinations=destinations;
 $('seller-alt-payout-form').querySelector('button[type="submit"]').disabled=!verified||!usdDestinations.length;
 $('seller-payout-history').innerHTML=data.payouts?.length?data.payouts.map(x=>'<article class="item"><div class="row"><strong>'+money(x.amount_minor,x.currency)+'</strong><span class="pill '+(x.status==='paid'?'good':x.status==='failed'?'warn':'')+'">'+esc(x.status)+'</span></div><p class="muted small">'+new Date(x.requested_at).toLocaleString()+(x.provider_reference?' · '+esc(x.provider_reference):'')+'</p></article>').join(''):'<p class="muted small">No payout requests yet.</p>';
}

const NETWORK_NAMES={usdt_bep20:'USDT BEP-20',usdt_trc20:'USDT TRC-20',usdc_solana:'USDC Solana',paypal_business:'PayPal'};
function networkName(provider){return NETWORK_NAMES[provider]||String(provider||'').toUpperCase();}
function coolingUntil(x){const t=x?.payout_cooling_until?new Date(x.payout_cooling_until):null;return t&&t.getTime()>Date.now()?t:null;}
const PROOF_LABELS={wallet_signature:'Verified by signature',verification_transfer:'Verified by transfer',address_confirmation:'Address confirmed (not proven)',seller_paypal_email:'PayPal email confirmed'};
function walletCard(x,approved){
 const walletOk=x.status==='verified',challenge=x.transfer_challenge,cooling=coolingUntil(x);
 const walletPill='<span class="pill '+(walletOk?'good':'warn')+'">'+esc(walletOk?(PROOF_LABELS[x.ownership_proof_method]||'Wallet verified'):(challenge?'Waiting for transfer':(x.destination_kind==='crypto'?'Not verified yet':'Under review')))+'</span>';
 const ownerPill='<span class="pill '+(approved?'good':'warn')+'">'+(approved?'Approved':'Waiting approval')+'</span>';
 const coolPill=walletOk&&cooling?'<span class="pill warn">Payouts open '+esc(cooling.toLocaleString())+'</span>':'';
 let body='';
 if(challenge){
  body='<div class="small" style="margin-top:8px"><p>Send <b>exactly <code>'+esc(challenge.amount)+'</code> '+esc(challenge.asset)+'</b> on <b>'+esc(challenge.network)+'</b> from this wallet ('+esc(x.payout_identifier_masked||'')+') to:</p><p><code style="overflow-wrap:anywhere">'+esc(challenge.depositAddress)+'</code> <button type="button" class="secondary" data-copy="'+esc(challenge.depositAddress)+'">Copy address</button> <button type="button" class="secondary" data-copy="'+esc(challenge.amount)+'">Copy amount</button></p><p class="muted">It is detected automatically, even if you close this page. 0.10 USD is added to your balance. Expires '+esc(new Date(challenge.expiresAt).toLocaleString())+'. You need a little '+(challenge.network==='TRON'?'TRX':challenge.network==='BSC'?'BNB':'SOL')+' for the network fee.</p><div class="row" style="justify-content:flex-start;gap:8px;flex-wrap:wrap"><button type="button" data-transfer-check="'+esc(x.id)+'">I have sent it, check now</button><button type="button" class="secondary" data-transfer-txid="'+esc(x.id)+'">Paste transaction ID</button><button type="button" class="secondary" data-confirm-instead="'+esc(x.id)+'">Use without verification instead</button></div></div>';
 }else if(x.destination_kind==='crypto'&&!walletOk){
  body='<div class="row" style="justify-content:flex-start;gap:8px;flex-wrap:wrap;margin-top:8px"><button type="button" data-transfer-start="'+esc(x.id)+'">Verify by transfer</button><button type="button" class="secondary" data-confirm-instead="'+esc(x.id)+'">Use without verification</button></div>';
 }else if(walletOk&&!Number(x.paid_payouts||0)){
  body='<p class="muted small">First payout to this wallet: we suggest a small test amount first.</p>';
 }
 return '<article class="item"><div class="row"><strong>'+esc(x.label?x.label+' · ':'')+esc(networkName(x.provider))+' · '+esc(x.payout_identifier_masked||'protected')+'</strong>'+(x.status!=='disabled'?'<button type="button" class="secondary" data-wallet-label="'+esc(x.id)+'">'+(x.label?'Rename':'Add name')+'</button>':'')+'</div><div class="row" style="justify-content:flex-start;gap:8px;flex-wrap:wrap;margin-top:6px">'+walletPill+ownerPill+coolPill+'</div>'+body+'</article>';
}
function syncFirstPayoutHint(){
 const hint=$('seller-first-payout-hint');if(!hint)return;
 const d=(window.__sellerDestinations||[]).find(x=>x.id===$('seller-alt-payout-destination').value);
 const min=Number(window.__sellerPayoutPolicy?.minimumMinor||100);
 $('seller-alt-payout-amount').min=String(min/100);
 if(d&&!Number(d.paid_payouts||0)){hint.innerHTML='First payout to this wallet. Send a small test amount first (for example '+esc(money(min,'USD'))+') and check it arrives. <button type="button" class="secondary" id="seller-use-test-amount">Use '+esc(money(min,'USD'))+'</button>';hint.classList.remove('hidden');}
 else hint.classList.add('hidden');
}
$('seller-alt-payout-destination').addEventListener('change',syncFirstPayoutHint);
document.addEventListener('click',e=>{if(e.target.id==='seller-use-test-amount')$('seller-alt-payout-amount').value=(Number(window.__sellerPayoutPolicy?.minimumMinor||100)/100).toFixed(2);});
let transferTimer=null;
function scheduleTransferCheck(pending){
 clearTimeout(transferTimer);if(!pending.length)return;
 transferTimer=setTimeout(async()=>{
  for(const w of pending){try{const r=await api('/api/v1/publisher/payout-destinations/'+encodeURIComponent(w.id)+'/transfer-check',{method:'POST',body:'{}'});if(r.status==='verified'){toast('Wallet verified by transfer: '+(w.payout_identifier_masked||'')+'. 0.10 USD added to your balance.');await load();return;}}catch{}}
  scheduleTransferCheck(pending);
 },20000);
}
async function runTransferCheck(id,transactionId){
 const r=await api('/api/v1/publisher/payout-destinations/'+encodeURIComponent(id)+'/transfer-check',{method:'POST',body:JSON.stringify(transactionId?{transactionId}:{})});
 if(r.status==='verified'){toast('Wallet verified by transfer. 0.10 USD added to your balance.');await load();return;}
 if(r.status==='confirming'){toast('Transfer found, waiting for network confirmations ('+(r.confirmations||0)+'). It finishes automatically.','info');return;}
 if(r.status==='expired'){toast('Failed: this verification transfer expired. Press Verify by transfer to get a new amount.','error');await load();return;}
 toast('Not found yet. Transfers can take a few minutes to appear; we keep checking automatically.','info');
}
async function confirmWithoutProof(id){
 const address=(window.prompt('Type the full wallet address again to confirm it:')||'').trim();if(!address)return;
 if(!window.confirm('Use this address without ownership verification? If it is wrong, payouts sent to it cannot be recovered.'))return;
 await api('/api/v1/publisher/payout-destinations/'+encodeURIComponent(id)+'/confirm-address',{method:'POST',body:JSON.stringify({address,acknowledgeNoOwnershipProof:true})});
 toast('Wallet saved. Payouts to it open after the '+(window.__sellerPayoutPolicy?.walletCoolingHours??24)+'-hour security wait.');await load();
}
$('seller-destinations').addEventListener('click',async e=>{
 const btn=e.target.closest('button');if(!btn)return;
 try{
  if(btn.dataset.copy){await navigator.clipboard.writeText(btn.dataset.copy);toast('Copied.','info');return;}
  btn.disabled=true;
  if(btn.dataset.transferStart){const c=await api('/api/v1/publisher/payout-destinations/'+encodeURIComponent(btn.dataset.transferStart)+'/transfer-challenge',{method:'POST',body:'{}'});toast('Send exactly '+c.amount+' '+c.asset+' on '+c.network+' from this wallet. It is detected automatically.','info');await load();}
  else if(btn.dataset.transferCheck)await runTransferCheck(btn.dataset.transferCheck);
  else if(btn.dataset.transferTxid){const tx=(window.prompt('Paste the transaction ID (hash) of your transfer:')||'').trim();if(tx)await runTransferCheck(btn.dataset.transferTxid,tx);}
  else if(btn.dataset.confirmInstead)await confirmWithoutProof(btn.dataset.confirmInstead);
  else if(btn.dataset.walletLabel){const label=(window.prompt('Wallet name, for example "Binance USDT TRC20":')||'').trim();if(label){await api('/api/v1/publisher/payout-destinations/'+encodeURIComponent(btn.dataset.walletLabel)+'/label',{method:'POST',body:JSON.stringify({label})});toast('Wallet name saved.');await load();}}
 }catch(error){toast('Failed: '+(error?.message||'Something went wrong.'),'error');}
 finally{btn.disabled=false;}
});
$('refresh-finance').onclick=()=>api('/api/v1/publisher/finance').then(renderSellerFinance).catch(e=>notice(e.message));
$('seller-alt-payout-form').onsubmit=async e=>{e.preventDefault();const button=e.target.querySelector('button[type="submit"]'),destinationId=$('seller-alt-payout-destination').value,amountMinor=Math.round(Number($('seller-alt-payout-amount').value)*100),minimumMinor=Number(window.__sellerPayoutPolicy?.minimumMinor||100);if(!destinationId||!Number.isSafeInteger(amountMinor)||amountMinor<minimumMinor){notice('Choose a verified wallet and enter at least '+money(minimumMinor,'USD')+'.');return;}if(!$('seller-alt-payout-fee-ack').checked){notice('Acknowledge the provider and network fee notice first.');return;}const keyStore=payoutRetryStorageKey()+':usd',payload={destinationId,amountMinor};let saved=null;try{saved=JSON.parse(localStorage.getItem(keyStore)||'null')}catch{}const key=saved&&saved.destinationId===destinationId&&saved.amountMinor===amountMinor?saved.key:crypto.randomUUID();try{localStorage.setItem(keyStore,JSON.stringify({...payload,key}));}catch{notice('Payout retry protection needs browser storage. Enable local storage before submitting.');return;}button.disabled=true;try{const result=await api('/api/v1/publisher/payouts/alternative',{method:'POST',headers:{'Idempotency-Key':key},body:JSON.stringify({...payload,providerFeeAcknowledged:true,feeDisclosureVersion:'provider-fee-2026-12'})});try{localStorage.removeItem(keyStore)}catch{}notice(result.replayed?'Existing USD payout request recovered.':'USD payout request submitted for independent review.');try{await load()}catch{notice('Payout request was created, but balance refresh failed. Reload to update its status; do not submit a new request.');}}catch(error){notice(error.message+' Retry with the same amount and destination to safely reuse the request key.');}finally{button.disabled=false;}};
async function restoreSeller(){try{const d=await api('/api/v1/auth/me');if(d.user?.role!=='seller')return;user=d.user;$('login-card').classList.add('hidden');$('workspace').classList.remove('hidden');$('logout').classList.remove('hidden');$('current-account').classList.remove('hidden');$('current-account-email').textContent=user.email;await load();}catch{}}
$('logout').onclick=async()=>{const button=$('logout');button.disabled=true;try{await api('/api/v1/auth/logout',{method:'POST',body:'{}'})}catch{}token=null;user=null;window.location.replace('/');};
$('refresh').onclick=()=>load().catch(e=>notice(e.message));
$('profile-form').onsubmit=async e=>{e.preventDefault();try{const d=await api('/api/v1/publisher/profile',{method:'POST',body:JSON.stringify({legalName:$('legal-name').value,displayName:$('display-name').value,technicalEmail:$('technical-email').value,supportUrl:$('support-url').value||undefined,documentationUrl:$('docs-url').value||undefined})});notice('Developer profile saved. Verification: '+d.verification_status);await load()}catch(e){notice(e.message)}};
function buildListingPlans(){
 const plans=[];
 for(const tier of ['basic','plus','pro']){
  const model=$('plan-'+tier+'-model').value,currency=$('plan-'+tier+'-currency').value;
  const includedCalls=model==='per_call'?0:Number($('plan-'+tier+'-included').value||0),rawMax=$('plan-'+tier+'-max').value.trim(),maxCalls=rawMax?Number(rawMax):null;
  const cents=id=>Math.round(Number($(id).value||0)*100);
  const perCallPriceMinor=cents('plan-'+tier+'-percall'),overageEnabled=model==='per_skill'&&$('plan-'+tier+'-overage-on').checked,overagePriceMinor=cents('plan-'+tier+'-overage');
  for(const interval of ['month','year']){
   const priceMinor=cents('plan-'+tier+'-'+interval);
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
  const basisInput=(window.prompt('How do you hold the rights to sell this API? Type: owner, licensed, or reseller (written reseller agreement)','owner')||'').trim().toLowerCase();if(!basisInput)return;
  const rightsBasis=basisInput==='reseller'?'reseller_agreement':basisInput;
  if(!['owner','licensed','reseller_agreement'].includes(rightsBasis)){notice('Type owner, licensed or reseller.');return;}
  let licenseProofUrl='';
  if(rightsBasis!=='owner'){licenseProofUrl=(window.prompt('HTTPS link to the written license or permission (keep a copy; Admin reviews it):')||'').trim();if(!licenseProofUrl)return;}
  if(!window.confirm('Does the license or permission allow COMMERCIAL resale of this API? Press Cancel if it is non-commercial only or you are unsure.')){notice('This API cannot be sold on the Marketplace unless its license allows commercial resale.');return;}
  const modificationAllowed=window.confirm('Does the license allow modifying or repackaging the API (for example wrapping it as AI tools)? Press Cancel if it forbids changes.');
  const attributionRequired=window.confirm('Does the license require attribution (crediting the original provider)?');
  let attributionText='';
  if(attributionRequired){attributionText=(window.prompt('Attribution text to show buyers, exactly as the license requires (3-300 characters):')||'').trim();if(!attributionText)return;}
  const rightsExpiresAt=(window.prompt('Date your rights end (YYYY-MM-DD). Leave empty if they do not expire:')||'').trim();
  if(!window.confirm('Seller resale terms (full text: /seller-terms.html)\n\nI confirm that I hold the rights to sell and repackage this API within the license scope above, that I keep written proof, that I show any required attribution, and that I am responsible for claims from the API provider. ioapimarket may remove the listing if these rights are disputed or expire.'))return;
  const rights={rightsBasis,commercialResaleAllowed:true,modificationAllowed,attributionRequired,sellerTermsAccepted:true};
  if(licenseProofUrl)rights.licenseProofUrl=licenseProofUrl;if(attributionRequired)rights.attributionText=attributionText;if(rightsExpiresAt)rights.rightsExpiresAt=rightsExpiresAt;
  try{await api('/api/v1/publisher/api-library/'+encodeURIComponent(claim.dataset.libraryClaim)+'/claim',{method:'POST',body:JSON.stringify({evidenceUrl,attestation,...rights})});notice('Ownership claim submitted for independent Admin review.');await loadApiLibrary();}catch(error){notice(error.message)}
 }
 if(imp){
  const slug=window.prompt('Unique listing slug (lowercase letters, numbers and hyphens):');if(!slug)return;
  const baseUrl=window.prompt('Upstream API base URL (HTTPS):');if(!baseUrl)return;
  const healthCheckUrl=window.prompt('Health-check URL on the same upstream origin:');if(!healthCheckUrl)return;
  const privacyRaw=window.prompt('Privacy declaration JSON:',JSON.stringify({storesSensitiveData:false,usesThirdParties:true,prohibitedUseAttested:true}));if(!privacyRaw)return;
  try{
   const privacyDeclaration=JSON.parse(privacyRaw);
   const result=await api('/api/v1/publisher/api-library/'+encodeURIComponent(imp.dataset.libraryImport)+'/import',{method:'POST',body:JSON.stringify({slug,baseUrl,healthCheckUrl,privacyDeclaration,rateLimitPerMinute:60,timeoutMs:30000})});
   notice('API imported as a draft. In Listings, press Set API key, then fill the packages and press Save packages to send it for review.');
   document.querySelector('[data-tab="listings"]').click();await load();
  }catch(error){notice(error instanceof SyntaxError?'Privacy declaration must be valid JSON.':error.message)}
 }
});
$('api-form').onsubmit=async e=>{e.preventDefault();try{
 const openApiDocument=JSON.parse($('openapi').value),privacyDeclaration=JSON.parse($('privacy').value);
 const plans=buildListingPlans();
 const created=await api('/api/v1/publisher/apis',{method:'POST',body:JSON.stringify({slug:$('slug').value,name:$('api-name').value,category:$('category').value,description:$('description').value,baseUrl:$('base-url').value,healthCheckUrl:$('health-url').value,openApiDocument,...upstreamAuthPayload(),rateLimitPerMinute:Number($('rate-limit').value),timeoutMs:Number($('timeout').value),privacyDeclaration})});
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
function verifyMethod(){return document.querySelector('input[name="seller-verify-method"]:checked')?.value||'transfer';}
function syncPayoutMethod(){const provider=$('seller-alt-provider').value,paypal=provider==='paypal_business',method=verifyMethod();$('seller-alt-confirm-field').classList.toggle('hidden',paypal||method==='signature');$('seller-confirm-ack-field').classList.toggle('hidden',paypal||method!=='confirm');$('seller-verify-method').classList.toggle('hidden',paypal);$('seller-alt-identifier-confirm-field').classList.toggle('hidden',!paypal);$('seller-paypal-ack-field').classList.toggle('hidden',!paypal);$('seller-alt-identifier-field').classList.toggle('hidden',!paypal);$('seller-alt-identifier').required=paypal;$('seller-alt-address-field').classList.toggle('hidden',paypal);const app=window.IOMWallet?.appName(provider);$('seller-alt-address').placeholder=app?'Paste your '+app+' wallet address':'Paste your wallet address';$('seller-connect-wallet').textContent=paypal?'Save PayPal':method==='signature'?'Connect wallet & sign':'Connect wallet';if($('seller-wallet-open').dataset.provider!==provider)$('seller-wallet-open').classList.add('hidden');}
function showOpenInWallet(provider,address){if(verifyMethod()!=='signature')return;const W=window.IOMWallet,app=W.appName(provider),url=new URL('/seller.html',location.origin);url.searchParams.set('wallet',provider);url.searchParams.set('address',address);const box=$('seller-wallet-open');box.dataset.provider=provider;$('seller-wallet-open-text').textContent='Address saved. To finish, open this page in the '+app+' app, sign in, then press Connect wallet there.';const link=$('seller-wallet-open-link');link.href=W.openInAppUrl(provider,url.toString());link.textContent='Open in '+app;box.classList.remove('hidden');}
(function prefillFromLink(){const q=new URLSearchParams(location.search),provider=q.get('wallet'),address=q.get('address');if(!provider||!window.IOMWallet?.supports(provider))return;$('seller-alt-provider').value=provider;if(address&&window.IOMWallet.validAddress(provider,address))$('seller-alt-address').value=address;})();
$('seller-alt-provider').addEventListener('change',syncPayoutMethod);document.querySelectorAll('input[name="seller-verify-method"]').forEach(r=>r.addEventListener('change',syncPayoutMethod));syncPayoutMethod();
async function registerOrResumeWallet(provider,address){
 const label=($('seller-alt-label')?.value||'').trim();
 try{return await api('/api/v1/publisher/payout-destinations/alternative',{method:'POST',body:JSON.stringify(label?{provider,payoutIdentifier:address,label}:{provider,payoutIdentifier:address})});}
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
   const email=$('seller-alt-identifier').value.trim(),again=$('seller-alt-identifier-confirm').value.trim(),name=($('seller-alt-label')?.value||'').trim();
   if(!email)throw new Error('Enter your PayPal email.');
   if(email.toLowerCase()!==again.toLowerCase())throw new Error('The two PayPal emails do not match.');
   if(!$('seller-paypal-ack').checked)throw new Error('Tick the box to confirm this is your own PayPal email.');
   button.textContent='Saving…';
   const saved=await api('/api/v1/publisher/payout-destinations/paypal',{method:'POST',body:JSON.stringify(name?{email,emailConfirmation:again,acknowledgeEmailChecked:true,label:name}:{email,emailConfirmation:again,acknowledgeEmailChecked:true})});
   $('seller-alt-identifier').value='';$('seller-alt-identifier-confirm').value='';$('seller-paypal-ack').checked=false;$('seller-alt-label').value='';
   toast(saved.alreadyConnected?'This PayPal email is already connected.':'PayPal saved. Payouts to it open after the '+(saved.coolingHours??window.__sellerPayoutPolicy?.walletCoolingHours??24)+'-hour security wait.');
  }else{
   if(!W||!W.supports(provider))throw new Error('This payout method is not available yet.');
   const typed=$('seller-alt-address').value.trim(),method=verifyMethod();
   if(typed&&!W.validAddress(provider,typed))throw new Error('That is not a valid '+networkName(provider)+' address for this network.');
   if(method!=='signature'){
    if(!typed)throw new Error('Enter your wallet address first.');
    const again=$('seller-alt-address-confirm').value.trim();
    const same=provider==='usdt_bep20'?again.toLowerCase()===typed.toLowerCase():again===typed;
    if(!same)throw new Error('The two addresses do not match. Check every character.');
    if(method==='confirm'&&!$('seller-confirm-ack').checked)throw new Error('Tick the box to confirm you checked the address.');
    button.textContent='Saving…';
    const saved=await registerOrResumeWallet(provider,typed);
    if(saved.status==='verified'){toast('Wallet already connected: '+typed.slice(0,6)+'\u2026'+typed.slice(-4));}
    else if(method==='confirm'){
     await api('/api/v1/publisher/payout-destinations/'+encodeURIComponent(saved.id)+'/confirm-address',{method:'POST',body:JSON.stringify({address:again,acknowledgeNoOwnershipProof:true})});
     toast('Wallet saved: '+typed.slice(0,6)+'\u2026'+typed.slice(-4)+'. Payouts to it open after the '+(window.__sellerPayoutPolicy?.walletCoolingHours??24)+'-hour security wait.');
    }else{
     const c=await api('/api/v1/publisher/payout-destinations/'+encodeURIComponent(saved.id)+'/transfer-challenge',{method:'POST',body:'{}'});
     toast('Address saved. Now send exactly '+c.amount+' '+c.asset+' on '+c.network+' from this wallet. It is detected automatically.','info');
    }
    $('seller-alt-address').value='';$('seller-alt-address-confirm').value='';$('seller-alt-label').value='';$('seller-confirm-ack').checked=false;
    await load();
    return;
   }
   if(!W.available(provider)){
    // Normal browser without the wallet: save the typed address, then hand off to the wallet app to sign.
    if(!typed)throw new Error('Enter your wallet address first.');
    button.textContent='Saving…';
    const saved=await registerOrResumeWallet(provider,typed);
    await load();
    if(saved.status==='verified'){toast('Wallet already connected: '+typed.slice(0,6)+'\u2026'+typed.slice(-4));return;}
    showOpenInWallet(provider,typed);
    toast('Address saved. Open it in '+W.appName(provider)+' to sign and finish.','info');
    return;
   }
   button.textContent='Connecting wallet…';
   const address=await W.connect(provider);
   const same=provider==='usdt_bep20'?typed.toLowerCase()===String(address).toLowerCase():typed===address;
   if(typed&&!same)throw new Error('Your wallet is on '+address.slice(0,6)+'\u2026'+address.slice(-4)+', not the address you entered. Switch account in the wallet or clear the address field.');
   const destination=await registerOrResumeWallet(provider,address);
   if(destination.status!=='verified'){
    const challenge=await api('/api/v1/publisher/payout-destinations/'+encodeURIComponent(destination.id)+'/ownership-challenge',{method:'POST',body:'{}'});
    button.textContent='Approve in your wallet…';
    const signature=await W.sign(provider,address,challenge.message);
    button.textContent='Verifying…';
    await api('/api/v1/publisher/payout-destinations/'+encodeURIComponent(destination.id)+'/verify-signature',{method:'POST',body:JSON.stringify({message:challenge.message,signature:String(signature).trim()})});
   }
   $('seller-alt-address').value='';$('seller-wallet-open').classList.add('hidden');
   toast('Wallet connected: '+address.slice(0,6)+'\u2026'+address.slice(-4));
  }
  await load();
 }catch(error){
  const msg=error?.code===4001||/reject|denied|cancel/i.test(error?.message||'')?'You cancelled the request in your wallet.':(error?.message||'Something went wrong.');
  toast('Failed: '+msg,'error');
  try{await load()}catch{}
 }finally{button.disabled=false;button.textContent=label;syncPayoutMethod();}
};

// Seller-entered upstream credential (encrypted server-side).
function syncUpstreamAuth(){const type=$('upstream-auth-type').value;$('upstream-auth-name-field').classList.toggle('hidden',!['header','query'].includes(type));$('upstream-secret-field').classList.toggle('hidden',type==='none');$('upstream-auth-name').placeholder=type==='query'?'api_key':'X-API-Key';}
$('upstream-auth-type').addEventListener('change',syncUpstreamAuth);syncUpstreamAuth();
function upstreamAuthPayload(){const type=$('upstream-auth-type').value;if(type==='none')return {upstreamAuthType:'none'};const secret=$('upstream-secret').value;if(!secret)throw new Error('Enter your API key, or choose No key needed.');const out={upstreamAuthType:type,upstreamSecret:secret};if(type==='header'||type==='query'){const name=$('upstream-auth-name').value.trim();if(!name)throw new Error('Enter the header or query parameter name your API expects.');out.upstreamAuthName=name;}return out;}
async function setListingKey(id){
 const type=(window.prompt('How does your API check the key? Type: bearer, header, query or none','bearer')||'').trim().toLowerCase();if(!type)return;
 if(!['bearer','header','query','none'].includes(type)){notice('Choose bearer, header, query or none.');return;}
 const body={upstreamAuthType:type};
 if(type==='header'||type==='query'){const name=(window.prompt(type==='header'?'Header name (e.g. X-API-Key):':'Query parameter name (e.g. api_key):')||'').trim();if(!name)return;body.upstreamAuthName=name;}
 if(type!=='none'){const secret=window.prompt('Paste your API key. It is encrypted and never shown again:')||'';if(!secret)return;body.upstreamSecret=secret;}
 try{await api('/api/v1/publisher/apis/'+encodeURIComponent(id)+'/credential',{method:'POST',body:JSON.stringify(body)});notice('API key saved.');await load();}catch(e){notice(e.message)}
}
async function saveListingPackages(id){
 try{const plans=buildListingPlans();const r=await api('/api/v1/publisher/apis/'+encodeURIComponent(id)+'/plans',{method:'POST',body:JSON.stringify({plans})});notice(r.listingStatus==='submitted'?'Packages saved and listing sent for review.':'Packages saved.');await load();}catch(e){notice(e.message)}
}
async function sellMcpServer(id){
 const slug=(window.prompt('Listing slug (lowercase letters, numbers and hyphens):')||'').trim();if(!slug)return;
 const name=(window.prompt('Listing name:')||'').trim();if(!name)return;
 const category=(window.prompt('Category:','AI Tools')||'').trim();if(!category)return;
 const description=(window.prompt('Description for Buyers (at least 20 characters):')||'').trim();if(!description)return;
 try{await api('/api/v1/publisher/mcp-servers/'+encodeURIComponent(id)+'/listing',{method:'POST',body:JSON.stringify({slug,name,category,description,privacyDeclaration:{storesSensitiveData:false,usesThirdParties:true,prohibitedUseAttested:true}})});notice('Listing created. Fill the packages in Listings and press Save packages to send it for review.');await load();}catch(e){notice(e.message)}
}
document.addEventListener('click',e=>{
 const key=e.target.closest('[data-listing-key]'),pkg=e.target.closest('[data-listing-packages]'),sell=e.target.closest('[data-mcp-sell]');
 if(key)setListingKey(key.dataset.listingKey);
 if(pkg)saveListingPackages(pkg.dataset.listingPackages);
 if(sell)sellMcpServer(sell.dataset.mcpSell);
});
