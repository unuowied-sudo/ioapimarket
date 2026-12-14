let customerToken=null,customer=null,currentListing=null,activeTab='browse',paymentMethods=[],activeTopupIntent=null,walletTopups=[];
function cookieValue(name){const row=document.cookie.split('; ').find(x=>x.startsWith(name+'='));return row?decodeURIComponent(row.slice(name.length+1)):'';}
const $=id=>document.getElementById(id);
function escapeHtml(value){return String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function notice(message){$('notice').textContent=message;$('notice').style.display='block';clearTimeout(notice.timer);notice.timer=setTimeout(()=>$('notice').style.display='none',6500);}
async function api(path,options={}) {
 const headers={'Content-Type':'application/json',...(options.headers||{})};
 const csrf=cookieValue('iom_csrf');if(csrf&&options.method&&options.method!=='GET')headers['x-csrf-token']=csrf;
 const response=await fetch(path,{...options,headers,credentials:'same-origin'});
 const body=await response.json().catch(()=>({}));
 if(!response.ok)throw new Error(body.error||'Request failed ('+response.status+')');
 return body;
}
function polarTopupIdempotency(amountMinor){
 const storageKey='iom-polar-topup:'+String(customer?.id||'buyer')+':'+String(amountMinor);
 let key='';
 try{key=localStorage.getItem(storageKey)||'';}catch{}
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(key)){
  key=crypto.randomUUID();
  try{localStorage.setItem(storageKey,key)}catch{}
 }
 return {key,storageKey};
}
function polarPurchaseIdempotency(listingId,planId){
 const storageKey='iom-polar-purchase:'+String(customer?.id||'buyer')+':'+String(listingId)+':'+String(planId);
 let key='';try{key=localStorage.getItem(storageKey)||'';}catch{}
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(key)){
  key=crypto.randomUUID();try{localStorage.setItem(storageKey,key)}catch{}
 }
 return {key,storageKey};
}
function money(minor,currency='USD'){
 const value=Number(minor||0)/(currency==='IDR'?1:100);
 return new Intl.NumberFormat('en-US',{style:'currency',currency,maximumFractionDigits:currency==='IDR'?0:2}).format(value);
}
function priceLabel(item){
 if(item.charge_model==='per_call')return money(item.price_per_call_minor,item.currency)+' / call · Basic';
 if(item.plan_tier&&item.pricing_model==='subscription')return money(item.unit_amount_minor,item.currency)+' / '+(item.billing_interval||'month')+' · Basic';
 if(item.pricing_model==='freemium')return 'Free · '+Number(item.free_calls||0).toLocaleString()+' calls';
 if(item.pricing_model==='subscription')return money(item.unit_amount_minor,item.currency)+' / '+(item.billing_interval||'month');
 if(item.pricing_model==='pay_as_you_go')return money(item.price_per_call_minor,item.currency)+' / call';
 return 'Pricing on request';
}
async function loadCategories(){
 const data=await api('/api/v1/storefront/categories');
 $('category').innerHTML='<option value="">All categories</option>'+data.items.map(x=>'<option value="'+escapeHtml(x.category)+'">'+escapeHtml(x.category)+' ('+x.listing_count+')</option>').join('');
 $('category-count').textContent=data.items.length;
}
function renderCards(items){
 if(!items.length){$('api-grid').innerHTML='<div class="empty">No APIs found. Try another search or category.</div>';return;}
 $('api-grid').innerHTML=items.map(item=>'<article class="api-card">'+
  '<div class="row"><span class="tag">'+escapeHtml(item.category)+'</span><span class="muted small">'+Number(item.usage_count||0).toLocaleString()+' calls / 30d</span></div>'+
  '<h3>'+escapeHtml(item.name)+'</h3><p class="muted">'+escapeHtml(item.description||'')+'</p>'+
  '<div class="meta"><span class="stars">★ '+Number(item.average_rating||0).toFixed(1)+'</span><span>'+Number(item.review_count||0)+' reviews</span></div>'+
  '<div class="card-bottom"><span class="price">'+escapeHtml(priceLabel(item))+'</span><button class="secondary" data-open="'+escapeHtml(item.slug)+'">Details</button></div></article>').join('');
}
async function loadListings(){
 const query=new URLSearchParams();
 query.set('q',$('search').value.trim());query.set('category',$('category').value);query.set('sort',$('sort').value);query.set('limit','48');
 const data=activeTab==='popular'?await api('/api/v1/storefront/apis/popular?limit=48'):await api('/api/v1/storefront/apis?'+query.toString());
 renderCards(data.items||[]);$('total-count').textContent=(data.total??data.items?.length??0).toLocaleString();
}
async function loadPopular(){activeTab='popular';$('tab-popular').classList.add('active');$('tab-browse').classList.remove('active');await loadListings();}
async function loadBrowse(){activeTab='browse';$('tab-browse').classList.add('active');$('tab-popular').classList.remove('active');await loadListings();}
async function openDetail(slug){
 try{
  const pair=await Promise.all([api('/api/v1/storefront/apis/'+encodeURIComponent(slug)),api('/api/v1/storefront/apis/'+encodeURIComponent(slug)+'/reviews')]);
  const item=pair[0],reviews=pair[1];currentListing=item;
  $('detail-panel').classList.remove('hidden');$('detail-name').textContent=item.name;$('detail-category').textContent=item.category;$('detail-description').textContent=item.description;
  const useCases=Array.isArray(item.use_cases)?item.use_cases:[];
  $('detail-usecases').innerHTML=useCases.length?'<strong>Use cases</strong>'+useCases.map(x=>'<div class="review">'+escapeHtml(x)+'</div>').join(''):'';
  $('detail-meta').textContent=Number(item.average_rating||0).toFixed(1)+' / 5 · '+Number(item.review_count||0)+' reviews · Published '+(item.published_at?new Date(item.published_at).toLocaleDateString():'—');
  $('detail-rating').textContent='★'.repeat(Math.round(Number(item.average_rating||0)))+' '+Number(item.average_rating||0).toFixed(1);
  const plans=Array.isArray(item.plans)?item.plans:[];
  $('plan-select').innerHTML=plans.length?plans.map(p=>'<option value="'+escapeHtml(p.id)+'">'+escapeHtml(p.tier.toUpperCase())+' · '+escapeHtml(p.billing_interval==='month'?'Monthly':'Yearly')+' · '+escapeHtml(p.charge_model==='per_skill'?'Per skill':'Per call')+'</option>').join(''):'<option value="">Legacy listing pricing</option>';
  const renderSelectedPlan=()=>{
   const plan=plans.find(p=>p.id===$('plan-select').value);
   const directPolar=Boolean(plan&&plan.charge_model==='per_skill'&&plan.currency==='USD');
   $('purchase-method-wrap').classList.toggle('hidden',!directPolar);
   if(!directPolar)$('purchase-method').value='wallet';
   if(plan){
    $('detail-price').textContent=plan.charge_model==='per_skill'?money(plan.price_minor,plan.currency)+' / '+(plan.billing_interval==='month'?'month':'year'):money(plan.per_call_price_minor,plan.currency)+' / call';
    const quota=Number(plan.included_calls||0).toLocaleString();
    const cap=plan.max_calls?Number(plan.max_calls).toLocaleString():(plan.charge_model==='per_skill'&&!plan.overage_enabled?'Included quota is the hard cap':'No hard cap');
    const over=plan.charge_model==='per_call'?'Calls are billed individually.':plan.overage_enabled?'Over-limit calls: '+money(plan.overage_price_minor,plan.currency)+' each.':'Over-limit calls are blocked.';
    $('detail-pricing-note').textContent=quota+' included calls · '+cap+' maximum · '+over+' '+(plan.billing_interval==='month'?'Monthly':'Yearly')+' access; renew manually at the end of the term.';
    $('buy-api').disabled=false;$('buy-api').textContent='Choose '+plan.tier.toUpperCase()+' plan';
   }else{
    $('detail-price').textContent=priceLabel(item);
    $('detail-pricing-note').textContent=item.pricing_model==='subscription'?'Recurring subscription. Your wallet must hold the full amount in '+item.currency+'.':item.pricing_model==='freemium'?'Free access with the included call quota.':'Pricing is not available for purchase yet.';
    $('buy-api').disabled=item.pricing_model==='pay_as_you_go';$('buy-api').textContent=item.pricing_model==='freemium'?'Activate free access':'Purchase API';
   }
  };
  $('plan-select').onchange=renderSelectedPlan;renderSelectedPlan();
  $('buy-note').textContent=customer?'Signed in as '+customer.email+'.':'Sign in to purchase. Subscription purchases use your matching wallet balance.';
  $('reviews').innerHTML=reviews.items.length?reviews.items.map(r=>'<article class="review"><div class="row"><strong>'+escapeHtml(r.title)+'</strong><span class="stars">'+'★'.repeat(r.rating)+'☆'.repeat(5-r.rating)+'</span></div><p>'+escapeHtml(r.body)+'</p><div class="muted small">'+escapeHtml(r.reviewer)+' · '+new Date(r.created_at).toLocaleDateString()+'</div></article>').join(''):'<div class="empty">No reviews yet.</div>';
  $('review-form').classList.toggle('hidden',!customer);
  $('detail-panel').scrollIntoView({behavior:'smooth',block:'start'});
 }catch(error){notice(error.message);}
}
function setCustomer(data){
 customerToken='cookie';customer=data.customer;

 $('auth-panel').classList.add('hidden');$('buyer-panel').classList.remove('hidden');$('logout').classList.remove('hidden');$('current-account').classList.remove('hidden');$('current-account-email').textContent=customer.email;
 if(currentListing){$('buy-note').textContent='Signed in as '+customer.email+'.';$('review-form').classList.remove('hidden');}
 loadBuyer().catch(e=>notice(e.message));
 handleCheckoutReturn().catch(e=>notice(e.message));
}
async function loadBuyer(){
 if(!customerToken)return;
 const pair=await Promise.all([api('/api/v1/customers/wallet'),api('/api/v1/customers/orders'),api('/api/v1/customers/entitlements'),api('/api/v1/customers/wallet/payment-methods')]);
 const wallet=pair[0],orders=pair[1],entitlements=pair[2];paymentMethods=pair[3].items||[];
 $('buyer-email').textContent=customer.email;
 $('wallet-idr').textContent=money(wallet.balances?.IDR||0,'IDR');
 $('wallet-usd').textContent=money(wallet.balances?.USD||0,'USD');
 const active=entitlements.items.filter(x=>x.status==='active'&&(!x.expires_at||new Date(x.expires_at)>new Date()));
 $('entitlement-count').textContent=active.length;
 $('orders').innerHTML=orders.items.length?orders.items.map(o=>'<div class="review row"><div><strong>'+escapeHtml(o.name)+'</strong><div class="muted small">'+new Date(o.created_at).toLocaleDateString()+' · '+escapeHtml(o.status)+'</div></div><strong>'+money(o.total_minor,o.currency)+'</strong></div>').join(''):'<div class="empty">No purchases yet.</div>';
 $('entitlements').innerHTML=active.length?active.map(e=>'<div class="review row"><div><strong>'+escapeHtml(e.name)+'</strong><div class="muted small">'+Number(e.calls_used).toLocaleString()+' / '+Number(e.call_limit).toLocaleString()+' calls · '+(e.expires_at?'Expires '+new Date(e.expires_at).toLocaleDateString():'No expiry')+'</div></div><span class="tag">Active</span></div>').join(''):'<div class="empty">No active API access.</div>';
 renderPaymentMethods();renderWalletTopups(wallet.topups||[]);
 $('mcp-endpoint').textContent=location.origin+'/mcp/v1';
 await loadMcpKeys();
}
function renderPaymentMethods(){
 const select=$('wallet-topup-method');
 select.innerHTML=paymentMethods.map(item=>'<option value="'+escapeHtml(item.id)+'" '+(!item.enabled?'disabled':'')+'>'+escapeHtml(item.label)+' · '+escapeHtml(item.currency)+(!item.enabled?' (not configured)':'')+'</option>').join('');
 const first=paymentMethods.find(x=>x.enabled);if(first)select.value=first.id;
 $('wallet-topup-submit').disabled=!first;
 const polarPortal=$('polar-portal');if(polarPortal){polarPortal.disabled=!paymentMethods.some(x=>x.id==='polar'&&x.portalEnabled);polarPortal.title=polarPortal.disabled?'Polar billing is not configured for this environment.':'Manage subscriptions and invoices in Polar.';}
 updateWalletTopupHint();
}
function updateWalletTopupHint(){
 const method=paymentMethods.find(x=>x.id===$('wallet-topup-method').value);
 const amount=$('wallet-topup-amount'),hint=$('wallet-topup-hint');
 if(!method){hint.textContent='No payment method is currently configured.';$('wallet-topup-submit').disabled=true;return;}
 const idr=method.currency==='IDR';amount.min=idr?'10000':'10';amount.step=idr?'1':'0.01';amount.placeholder=idr?'10000':'10.00';
 hint.textContent=(idr?'Minimum IDR 10,000. ':'Minimum USD 10.00. ')+(method.network?'Network: '+method.network+'. ':'')+(method.id==='payoneer_transfer'?'Only Payoneer-approved payers may use this receiving account; wallet credit requires independent payer and bank-statement review.':method.id==='polar'?'Polar checkout is hosted by Polar; wallet credit remains pending until the signed order is verified and reconciled.':method.id==='lemon_squeezy'?'Wallet credit waits for the signed Lemon Squeezy webhook.':method.id==='paypal'?'You will approve payment on PayPal and return here for capture.':method.id.startsWith('usdt_')||method.id==='usdc_solana'?'Send the exact network and token amount shown; transaction verification is required.':'');
 $('wallet-topup-submit').disabled=!method.enabled;
}
function renderWalletTopups(items){
 walletTopups=items;
 $('wallet-topups-list').innerHTML=items.length?items.map(item=>{
  const active=['pending','awaiting_payment'].includes(item.status)&&(!item.expires_at||new Date(item.expires_at)>new Date());
  const resume=active&&['polar','paypal','lemon_squeezy'].includes(item.payment_method)&&item.checkout_url?'<button type="button" class="secondary" data-resume-checkout="'+escapeHtml(item.id)+'">Continue checkout</button>':active&&['usdt_trc20','usdt_bep20','usdc_solana'].includes(item.payment_method)&&item.deposit_address?'<button type="button" class="secondary" data-resume-topup="'+escapeHtml(item.id)+'">Resume payment</button>':'';
  return '<div class="review row"><div><strong>'+escapeHtml(item.payment_method||item.provider||'Wallet funding')+'</strong><div class="muted small">'+new Date(item.created_at).toLocaleString()+' · '+escapeHtml(item.status)+(item.network?' · '+escapeHtml(item.network):'')+'</div></div><div class="row"><strong>'+money(item.amount_minor,item.currency)+'</strong>'+resume+'</div></div>';
 }).join(''):'<div class="muted small">No wallet funding yet.</div>';
}
function showTopupInstructions(html,{transactionForm=false}={}){
 $('wallet-topup-instructions').innerHTML=html;$('wallet-topup-instructions').classList.remove('hidden');
 $('wallet-tx-form').classList.toggle('hidden',!transactionForm);
}
async function handleCheckoutReturn(){
 const params=new URLSearchParams(location.search),paypal=params.get('paypal');
 if(paypal==='return'){
  const intentId=params.get('intent'),orderId=params.get('token');
  history.replaceState({},'',location.pathname);
  if(!intentId||!orderId){notice('PayPal returned without a valid payment reference. Contact support before retrying.');return;}
  try{await api('/api/v1/customers/wallet/paypal/capture',{method:'POST',body:JSON.stringify({intentId,orderId})});await loadBuyer();notice('PayPal payment verified and wallet credited.');}
  catch(error){notice('PayPal capture is not confirmed yet: '+error.message);}
 }else if(paypal==='cancel'){
  history.replaceState({},'',location.pathname);notice('PayPal checkout was cancelled; no wallet credit was issued.');
 }else if(params.get('polar_purchase')==='complete'){
  history.replaceState({},'',location.pathname);
  notice('Polar checkout returned. Payment must still pass server-side order verification and settlement review before API access is activated.');
 }else if(params.get('payment')==='complete'){
  history.replaceState({},'',location.pathname);notice('Checkout returned successfully. Wallet credit appears after the signed provider confirmation.');
  setTimeout(()=>loadBuyer().catch(()=>{}),1800);
 }
}
async function loadMcpKeys(){
 if(!customerToken)return;
 const data=await api('/api/v1/customers/api-keys');
 $('mcp-key-list').innerHTML=data.items.length?data.items.map(k=>'<div class="mcp-key-item"><div><strong>'+escapeHtml(k.name)+'</strong><div class="muted small"><code>'+escapeHtml(k.key_prefix)+'…</code> · '+escapeHtml(k.status)+(k.expires_at?' · expires '+new Date(k.expires_at).toLocaleDateString():'')+'</div></div>'+(k.status==='active'?'<button type="button" class="secondary" data-revoke-mcp-key="'+escapeHtml(k.id)+'">Revoke</button>':'<span class="muted small">Revoked</span>')+'</div>').join(''):'<div class="muted small">No MCP keys yet. Create one to connect an AI agent.</div>';
}
function claudeConfig(apiKey){
 return JSON.stringify({mcpServers:{'io-api-market':{command:'npx',args:['-y','mcp-remote',location.origin+'/mcp/v1','--header','Authorization: Bearer '+apiKey]}}},null,2);
}
async function copyText(value,label){
 try{await navigator.clipboard.writeText(value);notice(label+' copied.');}
 catch{notice('Clipboard access is unavailable in this browser. Select and copy the text manually.');}
}
$('search-btn').addEventListener('click',()=>loadListings().catch(e=>notice(e.message)));
$('search').addEventListener('keydown',e=>{if(e.key==='Enter')loadListings().catch(err=>notice(err.message));});
$('category').addEventListener('change',()=>loadListings().catch(e=>notice(e.message)));
$('sort').addEventListener('change',()=>loadListings().catch(e=>notice(e.message)));
$('tab-browse').addEventListener('click',()=>loadBrowse().catch(e=>notice(e.message)));
$('tab-popular').addEventListener('click',()=>loadPopular().catch(e=>notice(e.message)));
$('api-grid').addEventListener('click',e=>{const b=e.target.closest('[data-open]');if(b)openDetail(b.dataset.open);});
$('close-detail').addEventListener('click',()=>{$('detail-panel').classList.add('hidden');currentListing=null;});
async function restoreBuyer(){try{const data=await api('/api/v1/customers/me');setCustomer(data);}catch{customerToken=null;customer=null;$('buyer-panel').classList.add('hidden');$('logout').classList.add('hidden');$('current-account').classList.add('hidden');$('current-account-email').textContent='';$('auth-panel').classList.remove('hidden');}}
$('logout').addEventListener('click',async()=>{
 try{await api('/api/v1/customers/logout',{method:'POST',body:'{}'});}catch{}
 customerToken=null;customer=null;
 // Return to the public entry page where Buyer and Seller sign-in choices are presented.
 window.location.assign('/');
});
$('refresh-buyer').addEventListener('click',()=>loadBuyer().then(()=>notice('Wallet and purchases refreshed.')).catch(e=>notice(e.message)));
$('polar-portal').addEventListener('click',async()=>{
 const button=$('polar-portal');button.disabled=true;
 try{
  const result=await api('/api/v1/customers/polar/portal',{method:'POST',body:'{}'});
  const url=new URL(result.portalUrl);
  if(url.protocol!=='https:'||!(url.hostname==='polar.sh'||url.hostname.endsWith('.polar.sh')))throw new Error('Polar returned an untrusted billing portal URL.');
  location.assign(url.toString());
 }catch(error){notice(error.message);}finally{button.disabled=false;}
});
$('wallet-topup-method').addEventListener('change',updateWalletTopupHint);
$('wallet-topup-form').addEventListener('submit',async e=>{
 e.preventDefault();if(!customerToken)return;
 const method=paymentMethods.find(x=>x.id===$('wallet-topup-method').value);if(!method?.enabled){notice('This payment method is not configured.');return;}
 const amount=Number($('wallet-topup-amount').value),amountMinor=Math.round(amount*(method.currency==='IDR'?1:100));
 const minimum=method.currency==='IDR'?10000:1000;
 if(!Number.isFinite(amount)||!Number.isSafeInteger(amountMinor)||amountMinor<minimum||(method.currency==='USD'&&Math.abs(amount*100-amountMinor)>0.000001)){notice('Enter a valid amount. USD accepts two decimals; IDR uses whole rupiah.');return;}
 const button=$('wallet-topup-submit');button.disabled=true;
 try{
  const polarRequest=method.id==='polar'?polarTopupIdempotency(amountMinor):null;
  const result=await api('/api/v1/customers/wallet/alternative-topups',{method:'POST',headers:polarRequest?{'Idempotency-Key':polarRequest.key}:undefined,body:JSON.stringify({paymentMethod:method.id,amountMinor})});
  activeTopupIntent=result.id||null;
  if(method.id==='payoneer_transfer'){
   const bank=result.bankTransfer||{};
   showTopupInstructions('<strong>Payoneer receiving-account transfer</strong><p>Bank: '+escapeHtml(bank.bankName||'—')+'<br>Bank code: '+escapeHtml(bank.bankCode||'—')+'<br>Account name: '+escapeHtml(bank.accountName||'—')+'<br>Account number: '+escapeHtml(bank.accountNumber||'—')+'</p><p>Transfer exactly '+money(amountMinor,method.currency)+' and include this reference: <code>'+escapeHtml(result.reference||'')+'</code>.</p><p class="muted small">Only send if Payoneer has approved your payer account for this receiving account. Wallet credit remains pending until an independent admin confirms payer eligibility and the exact bank-statement amount/reference.</p>');
  }
  if(method.id==='polar'&&result.reconciliationRequired){
   showTopupInstructions('<strong>Polar checkout is being reconciled</strong><p>'+escapeHtml(result.message||'Do not submit another top-up while the provider outcome is uncertain.')+'</p>');
   return;
  }
  if(method.id==='polar'||method.id==='paypal'||method.id==='lemon_squeezy'){
   const url=new URL(result.checkoutUrl);
   const allowed=method.id==='polar'?(url.hostname==='polar.sh'||url.hostname.endsWith('.polar.sh')):method.id==='paypal'?(url.hostname==='www.paypal.com'||url.hostname==='www.sandbox.paypal.com'||url.hostname==='paypal.com'||url.hostname.endsWith('.paypal.com')):url.hostname.endsWith('.lemonsqueezy.com');
   if(url.protocol!=='https:'||!allowed)throw new Error('Provider returned an untrusted checkout URL.');
   location.assign(url.toString());return;
  }
  showTopupInstructions('<strong>Send exact token amount</strong><p>Network: '+escapeHtml(result.network||'')+'<br>Asset amount: <code>'+escapeHtml(result.assetAmount||'')+' '+escapeHtml(result.assetCode||'')+'</code><br>Deposit address: <code>'+escapeHtml(result.depositAddress||'')+'</code></p><p class="muted small">'+escapeHtml(result.instructions||'')+'</p>',{transactionForm:true});
   $('wallet-tx-reference').placeholder=method.id==='usdc_solana'?'Solana transaction signature':'Blockchain transaction hash';
  await loadBuyer();notice('Payment intent created. Follow the instructions below.');
 }catch(error){if(method.id==='polar'&&polarRequest&&/new Idempotency-Key/i.test(error.message)){try{localStorage.removeItem(polarRequest.storageKey)}catch{}}notice(error.message);}finally{button.disabled=false;}
});
$('wallet-topups-list').addEventListener('click',async e=>{
 const resume=e.target.closest('[data-resume-topup]'),checkout=e.target.closest('[data-resume-checkout]');
 if(resume){
  const item=walletTopups.find(x=>x.id===resume.dataset.resumeTopup);if(!item||!item.deposit_address)return;
  activeTopupIntent=item.id;
  showTopupInstructions('<strong>Resume on-chain payment</strong><p>Network: '+escapeHtml(item.network||'')+'<br>Asset amount: <code>'+escapeHtml(item.asset_amount||'')+' '+escapeHtml(item.asset_code||'')+'</code><br>Deposit address: <code>'+escapeHtml(item.deposit_address)+'</code></p><p class="muted small">Send the exact amount before expiry. The fractional payment identifier is not credited; only the displayed USD amount is added to your wallet.</p>',{transactionForm:true});
  $('wallet-tx-reference').placeholder=item.payment_method==='usdc_solana'?'Solana transaction signature':'Blockchain transaction hash';
 }
 if(checkout){
  const item=walletTopups.find(x=>x.id===checkout.dataset.resumeCheckout);if(!item?.checkout_url)return;
  try{const url=new URL(item.checkout_url);const allowed=item.payment_method==='polar'?(url.hostname==='polar.sh'||url.hostname.endsWith('.polar.sh')):item.payment_method==='paypal'?(url.hostname==='www.paypal.com'||url.hostname==='www.sandbox.paypal.com'||url.hostname==='paypal.com'||url.hostname.endsWith('.paypal.com')):url.hostname.endsWith('.lemonsqueezy.com');if(url.protocol!=='https:'||!allowed)throw new Error('Untrusted checkout URL');location.assign(url.toString());}
  catch(error){notice(error.message);}
 }
});
$('wallet-tx-form').addEventListener('submit',async e=>{
 e.preventDefault();if(!activeTopupIntent)return;
 const button=$('wallet-tx-submit');button.disabled=true;
 try{
  const result=await api('/api/v1/customers/wallet/alternative-topups/tx',{method:'POST',body:JSON.stringify({intentId:activeTopupIntent,transactionReference:$('wallet-tx-reference').value.trim()})});
  if(result.status==='paid'){showTopupInstructions('<strong>Payment verified.</strong><p>Your USD wallet has been credited.</p>');$('wallet-tx-form').classList.add('hidden');$('wallet-tx-reference').value='';activeTopupIntent=null;await loadBuyer();notice('On-chain payment verified and wallet credited.');}
  else notice('Transaction submitted. '+(result.status||'Waiting for finality')+'. Refresh or submit again after network confirmation.');
 }catch(error){notice(error.message);}finally{button.disabled=false;}
});

$('mcp-key-form').addEventListener('submit',async e=>{
 e.preventDefault();if(!customerToken)return;
 const button=$('mcp-key-create');button.disabled=true;
 try{
  const result=await api('/api/v1/customers/api-keys',{method:'POST',body:JSON.stringify({name:$('mcp-key-name').value.trim()})});
  $('mcp-key-value').textContent=result.apiKey;
  $('mcp-config-json').textContent=claudeConfig(result.apiKey);
  $('mcp-key-created').classList.remove('hidden');
  $('mcp-key-name').value='';
  await loadMcpKeys();
  notice('MCP key created. Copy and store it securely; it will not be shown again.');
 }catch(error){notice(error.message);}finally{button.disabled=false;}
});
$('mcp-key-copy').addEventListener('click',()=>copyText($('mcp-key-value').textContent,'MCP key'));
$('mcp-endpoint-copy').addEventListener('click',()=>copyText($('mcp-endpoint').textContent,'MCP endpoint'));
$('mcp-config-copy').addEventListener('click',()=>copyText($('mcp-config-json').textContent,'Claude Desktop configuration'));
$('mcp-key-list').addEventListener('click',async e=>{
 const button=e.target.closest('[data-revoke-mcp-key]');if(!button)return;
 if(!confirm('Revoke this MCP key? AI clients using it will lose access.'))return;
 button.disabled=true;
 try{await api('/api/v1/customers/api-keys/revoke',{method:'POST',body:JSON.stringify({id:button.dataset.revokeMcpKey})});await loadMcpKeys();notice('MCP key revoked.');}
 catch(error){notice(error.message);button.disabled=false;}
});

$('buy-api').addEventListener('click',async()=>{
 if(!customerToken){$('auth-panel').scrollIntoView({behavior:'smooth'});notice('Sign in first to purchase or activate an API.');return;}
 if(!currentListing)return;
 const button=$('buy-api');button.disabled=true;let polarRequest=null;
 try{
  const selectedPlan=currentListing.plans?.find(p=>p.id===$('plan-select').value);
  if(selectedPlan&&selectedPlan.charge_model==='per_skill'&&selectedPlan.currency==='USD'&&$('purchase-method').value==='polar'){
   polarRequest=polarPurchaseIdempotency(currentListing.id,selectedPlan.id);
   const result=await api('/api/v1/customers/orders/polar-checkout',{method:'POST',body:JSON.stringify({listingId:currentListing.id,planId:selectedPlan.id,idempotencyKey:polarRequest.key})});
   if(result.reconciliationRequired){notice(result.message||'Polar checkout is awaiting reconciliation. Retry only with this saved checkout request.');return;}
   if(!result.checkoutUrl)throw new Error('Polar did not return a checkout URL.');
   const url=new URL(result.checkoutUrl);
   if(url.protocol!=='https:'||!(url.hostname==='polar.sh'||url.hostname.endsWith('.polar.sh')))throw new Error('Polar returned an untrusted checkout URL.');
   location.assign(url.toString());return;
  }
  const result=await api('/api/v1/customers/orders',{method:'POST',body:JSON.stringify({listingId:currentListing.id,...(selectedPlan?{planId:selectedPlan.id}:{}),idempotencyKey:crypto.randomUUID()})});
  notice('Purchase completed. '+result.entitlement.call_limit+' API calls are now available.');
  await loadBuyer();await openDetail(currentListing.slug);
 }catch(error){if(polarRequest&&/previous Polar checkout attempt is closed|used for a different marketplace purchase/i.test(error.message)){try{localStorage.removeItem(polarRequest.storageKey)}catch{}}notice(error.message);}finally{button.disabled=false;}
});
$('review-form').addEventListener('submit',async e=>{
 e.preventDefault();if(!customerToken||!currentListing)return;
 try{
  await api('/api/v1/storefront/apis/'+encodeURIComponent(currentListing.slug)+'/reviews',{method:'POST',body:JSON.stringify({rating:Number($('review-rating').value),title:$('review-title').value,body:$('review-body').value})});
  $('review-form').reset();await openDetail(currentListing.slug);notice('Your verified-purchase review has been published.');
 }catch(error){notice(error.message);}
});
Promise.all([loadCategories(),loadListings()]).catch(e=>notice(e.message));
const params=new URLSearchParams(location.search);if(params.get('login')==='success'){history.replaceState({},'',location.pathname);notice('Google sign-in successful.');}restoreBuyer();



