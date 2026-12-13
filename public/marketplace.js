let customerToken=null,customer=null,currentListing=null,activeTab='browse';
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
}
async function loadBuyer(){
 if(!customerToken)return;
 const pair=await Promise.all([api('/api/v1/customers/wallet'),api('/api/v1/customers/orders'),api('/api/v1/customers/entitlements')]);
 const wallet=pair[0],orders=pair[1],entitlements=pair[2];
 renderWalletTopups(wallet.alternativeTopups||[]);
 await loadWalletPaymentMethods();
 $('buyer-email').textContent=customer.email;
 $('wallet-idr').textContent=money(wallet.balances?.IDR||0,'IDR');
 $('wallet-usd').textContent=money(wallet.balances?.USD||0,'USD');
 const active=entitlements.items.filter(x=>x.status==='active'&&(!x.expires_at||new Date(x.expires_at)>new Date()));
 $('entitlement-count').textContent=active.length;
 $('orders').innerHTML=orders.items.length?orders.items.map(o=>'<div class="review row"><div><strong>'+escapeHtml(o.name)+'</strong><div class="muted small">'+new Date(o.created_at).toLocaleDateString()+' · '+escapeHtml(o.status)+'</div></div><strong>'+money(o.total_minor,o.currency)+'</strong></div>').join(''):'<div class="empty">No purchases yet.</div>';
 $('entitlements').innerHTML=active.length?active.map(e=>'<div class="review row"><div><strong>'+escapeHtml(e.name)+'</strong><div class="muted small">'+Number(e.calls_used).toLocaleString()+' / '+Number(e.call_limit).toLocaleString()+' calls · '+(e.expires_at?'Expires '+new Date(e.expires_at).toLocaleDateString():'No expiry')+'</div></div><span class="tag">Active</span></div>').join(''):'<div class="empty">No active API access.</div>';
 $('mcp-endpoint').textContent=location.origin+'/mcp/v1';
 await loadMcpKeys();
}
async function loadWalletPaymentMethods(){
 const data=await api('/api/v1/customers/wallet/payment-methods');
 const enabled=(data.items||[]).filter(x=>x.enabled);
 $('wallet-payment-method').innerHTML=enabled.map(x=>'<option value="'+escapeHtml(x.id)+'" data-currency="'+escapeHtml(x.currency)+'">'+escapeHtml(x.label)+' · '+escapeHtml(x.currency)+'</option>').join('');
 $('wallet-topup-submit').disabled=!enabled.length;$('wallet-payment-method').disabled=!enabled.length;
 if(!enabled.length){$('wallet-topup-instructions').classList.remove('hidden');$('wallet-topup-instructions').textContent='No payment methods are currently enabled. Please try again later.';}
 else{$('wallet-topup-instructions').classList.add('hidden');}
 updateWalletTopupAmount();
}
function updateWalletTopupAmount(){
 const selected=$('wallet-payment-method').selectedOptions[0],currency=selected?.dataset.currency||'USD';
 const amount=$('wallet-topup-amount');amount.min=currency==='IDR'?'10000':'1000';amount.value=currency==='IDR'?'10000':'1000';
 const label=amount.previousElementSibling;if(label)label.textContent='Amount ('+(currency==='IDR'?'IDR rupiah':'USD cents')+')';
}
function renderWalletTopups(items){
 $('wallet-topup-history').innerHTML=items.length?items.map(item=>{
  const currency=item.wallet_currency||item.currency||'USD',amount=money(item.amount_minor,currency);
  const method=String(item.payment_method||'').replaceAll('_',' ').toUpperCase();
  let action='';
  if(item.checkout_url&&['pending','awaiting_payment'].includes(item.status))action='<a class="button-link" href="'+escapeHtml(item.checkout_url)+'" target="_blank" rel="noopener noreferrer">Open checkout</a>';
  if(['usdt_trc20','usdt_bep20','usdc_solana'].includes(item.payment_method)&&item.status==='awaiting_payment')action+='<form class="topup-tx-form" data-topup-tx-form="'+escapeHtml(item.id)+'"><label class="small">Blockchain transaction hash / signature</label><input name="transactionReference" minlength="32" maxlength="120" required placeholder="Paste transaction hash"><button type="submit">Verify deposit</button></form>';
  if(item.payment_method==='wise_transfer'&&item.status==='awaiting_payment')action+='<div class="muted small">Transfer reference: <code>'+escapeHtml(item.provider_reference||'')+'</code>. Credit follows independent bank-statement review.</div>';
  return '<article class="review"><div class="row"><strong>'+escapeHtml(method)+'</strong><span class="tag">'+escapeHtml(item.status)+'</span></div><div class="muted small">'+escapeHtml(amount)+' · '+new Date(item.created_at).toLocaleString()+'</div>'+(item.asset_amount?'<div class="muted small">'+escapeHtml(item.asset_amount)+' '+escapeHtml(item.asset_code)+' · '+escapeHtml(item.network||'')+'</div>':'')+(item.deposit_address?'<div class="muted small">Deposit address: <code>'+escapeHtml(item.deposit_address)+'</code></div>':'')+(item.expires_at?'<div class="muted small">Expires: '+new Date(item.expires_at).toLocaleString()+'</div>':'')+action+'</article>';
 }).join(''):'<div class="empty">No wallet funding attempts yet.</div>';
}
async function createWalletTopup(event){
 event.preventDefault();if(!customerToken)return;
 const button=$('wallet-topup-submit'),paymentMethod=$('wallet-payment-method').value,amountMinor=Number($('wallet-topup-amount').value);
 if(!paymentMethod||!Number.isSafeInteger(amountMinor)){notice('Enter a valid top-up amount.');return;}
 button.disabled=true;
 try{
  const result=await api('/api/v1/customers/wallet/alternative-topups',{method:'POST',body:JSON.stringify({paymentMethod,amountMinor})});
  const panel=$('wallet-topup-instructions');panel.classList.remove('hidden');
  if(result.checkoutUrl){
   panel.innerHTML='Payment created. Continue securely with the provider: <a href="'+escapeHtml(result.checkoutUrl)+'" target="_blank" rel="noopener noreferrer">Open checkout</a>. Wallet credit is confirmed by the provider webhook/capture, not by the return page.';
  }else if(result.depositAddress){
   panel.innerHTML='<strong>Send exactly '+escapeHtml(result.assetAmount)+' '+escapeHtml(result.assetCode)+' on '+escapeHtml(result.network)+'</strong><p class="muted small">Deposit address: <code>'+escapeHtml(result.depositAddress)+'</code></p><p class="muted small">'+escapeHtml(result.instructions||'')+'</p><form id="new-topup-tx-form" class="topup-tx-form" data-topup-tx-form="'+escapeHtml(result.id)+'"><label class="small">Blockchain transaction hash / signature</label><input name="transactionReference" minlength="32" maxlength="120" required placeholder="Paste transaction hash"><button type="submit">Verify deposit</button></form>';
  }else if(result.bankTransfer){
   panel.innerHTML='<strong>Wise bank transfer instructions</strong><p class="muted small">'+escapeHtml(result.bankTransfer.bankName)+' · '+escapeHtml(result.bankTransfer.accountName)+'</p><p>Account: <code>'+escapeHtml(result.bankTransfer.accountNumber)+'</code></p><p>Amount: <strong>'+escapeHtml(money(result.amount_minor,'IDR'))+'</strong></p><p>Reference: <code>'+escapeHtml(result.provider_reference||result.reference||'')+'</code></p><p class="muted small">'+escapeHtml(result.instructions||'')+'</p>';
  }
  await loadBuyer();
 }catch(error){notice(error.message);}finally{button.disabled=false;}
}
$('wallet-payment-method').addEventListener('change',updateWalletTopupAmount);
$('wallet-topup-form').addEventListener('submit',createWalletTopup);
$('wallet-topup-history').addEventListener('submit',async event=>{
 const form=event.target.closest('[data-topup-tx-form]');if(!form)return;
 event.preventDefault();const button=form.querySelector('button');button.disabled=true;
 try{
  const transactionReference=new FormData(form).get('transactionReference');
  await api('/api/v1/customers/wallet/alternative-topups/tx',{method:'POST',body:JSON.stringify({intentId:form.dataset.topupTxForm,transactionReference})});
  notice('Blockchain deposit verified and credited.');await loadBuyer();
 }catch(error){notice(error.message);}finally{button.disabled=false;}
});
$('wallet-topup-instructions').addEventListener('submit',async event=>{
 const form=event.target.closest('[data-topup-tx-form]');if(!form)return;
 event.preventDefault();const button=form.querySelector('button');button.disabled=true;
 try{
  const transactionReference=new FormData(form).get('transactionReference');
  await api('/api/v1/customers/wallet/alternative-topups/tx',{method:'POST',body:JSON.stringify({intentId:form.dataset.topupTxForm,transactionReference})});
  notice('Blockchain deposit verified and credited.');await loadBuyer();
 }catch(error){notice(error.message);}finally{button.disabled=false;}
});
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
 try{
  const selectedPlan=currentListing.plans?.find(p=>p.id===$('plan-select').value);
  const result=await api('/api/v1/customers/orders',{method:'POST',body:JSON.stringify({listingId:currentListing.id,...(selectedPlan?{planId:selectedPlan.id}:{}),idempotencyKey:crypto.randomUUID()})});
  notice('Purchase completed. '+result.entitlement.call_limit+' API calls are now available.');
  await loadBuyer();await openDetail(currentListing.slug);
 }catch(error){notice(error.message);}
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



