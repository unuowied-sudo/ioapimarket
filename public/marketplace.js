let customerToken=null,customer=null,currentListing=null,activeTab='browse';
const $=id=>document.getElementById(id);
function escapeHtml(value){return String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function notice(message){$('notice').textContent=message;$('notice').style.display='block';clearTimeout(notice.timer);notice.timer=setTimeout(()=>$('notice').style.display='none',6500);}
async function api(path,options={}) {
 const headers={'Content-Type':'application/json',...(options.headers||{})};
 if(customerToken)headers.Authorization='Bearer '+customerToken;
 const response=await fetch(path,{...options,headers});
 const body=await response.json().catch(()=>({}));
 if(!response.ok)throw new Error(body.error||'Request failed ('+response.status+')');
 return body;
}
function money(minor,currency='USD'){
 const value=Number(minor||0)/(currency==='IDR'?1:100);
 return new Intl.NumberFormat('en-US',{style:'currency',currency,maximumFractionDigits:currency==='IDR'?0:2}).format(value);
}
function priceLabel(item){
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
  $('detail-price').textContent=priceLabel(item);
  $('detail-pricing-note').textContent=item.pricing_model==='subscription'?'Recurring subscription. Your wallet must hold the full amount in '+item.currency+'.':item.pricing_model==='freemium'?'Free access with the included call quota.':'Pay-as-you-go checkout is not enabled yet.';
  $('buy-api').disabled=item.pricing_model==='pay_as_you_go';$('buy-api').textContent=item.pricing_model==='freemium'?'Activate free access':'Purchase API';
  $('buy-note').textContent=customer?'Signed in as '+customer.email+'.':'Sign in to purchase. Subscription purchases use your matching wallet balance.';
  $('reviews').innerHTML=reviews.items.length?reviews.items.map(r=>'<article class="review"><div class="row"><strong>'+escapeHtml(r.title)+'</strong><span class="stars">'+'★'.repeat(r.rating)+'☆'.repeat(5-r.rating)+'</span></div><p>'+escapeHtml(r.body)+'</p><div class="muted small">'+escapeHtml(r.reviewer)+' · '+new Date(r.created_at).toLocaleDateString()+'</div></article>').join(''):'<div class="empty">No reviews yet.</div>';
  $('review-form').classList.toggle('hidden',!customer);
  $('detail-panel').scrollIntoView({behavior:'smooth',block:'start'});
 }catch(error){notice(error.message);}
}
function setCustomer(data){
 customerToken=data.token;customer=data.customer;
 $('auth-state').textContent='Signed in · '+customer.display_name;
 $('auth-panel').classList.add('hidden');$('buyer-panel').classList.remove('hidden');$('logout').classList.remove('hidden');
 if(currentListing){$('buy-note').textContent='Signed in as '+customer.email+'.';$('review-form').classList.remove('hidden');}
 loadBuyer().catch(e=>notice(e.message));
}
async function loadBuyer(){
 if(!customerToken)return;
 const pair=await Promise.all([api('/api/v1/customers/wallet'),api('/api/v1/customers/orders'),api('/api/v1/customers/entitlements')]);
 const wallet=pair[0],orders=pair[1],entitlements=pair[2];
 $('buyer-email').textContent=customer.email;
 $('wallet-idr').textContent=money(wallet.balances?.IDR||0,'IDR');
 $('wallet-usd').textContent=money(wallet.balances?.USD||0,'USD');
 const active=entitlements.items.filter(x=>x.status==='active'&&(!x.expires_at||new Date(x.expires_at)>new Date()));
 $('entitlement-count').textContent=active.length;
 $('orders').innerHTML=orders.items.length?orders.items.map(o=>'<div class="review row"><div><strong>'+escapeHtml(o.name)+'</strong><div class="muted small">'+new Date(o.created_at).toLocaleDateString()+' · '+escapeHtml(o.status)+'</div></div><strong>'+money(o.total_minor,o.currency)+'</strong></div>').join(''):'<div class="empty">No purchases yet.</div>';
 $('entitlements').innerHTML=active.length?active.map(e=>'<div class="review row"><div><strong>'+escapeHtml(e.name)+'</strong><div class="muted small">'+Number(e.calls_used).toLocaleString()+' / '+Number(e.call_limit).toLocaleString()+' calls · '+(e.expires_at?'Expires '+new Date(e.expires_at).toLocaleDateString():'No expiry')+'</div></div><span class="tag">Active</span></div>').join(''):'<div class="empty">No active API access.</div>';
}
$('search-btn').addEventListener('click',()=>loadListings().catch(e=>notice(e.message)));
$('search').addEventListener('keydown',e=>{if(e.key==='Enter')loadListings().catch(err=>notice(err.message));});
$('category').addEventListener('change',()=>loadListings().catch(e=>notice(e.message)));
$('sort').addEventListener('change',()=>loadListings().catch(e=>notice(e.message)));
$('tab-browse').addEventListener('click',()=>loadBrowse().catch(e=>notice(e.message)));
$('tab-popular').addEventListener('click',()=>loadPopular().catch(e=>notice(e.message)));
$('api-grid').addEventListener('click',e=>{const b=e.target.closest('[data-open]');if(b)openDetail(b.dataset.open);});
$('close-detail').addEventListener('click',()=>{$('detail-panel').classList.add('hidden');currentListing=null;});
$('login-form').addEventListener('submit',async e=>{
 e.preventDefault();try{const data=await api('/api/v1/customers/login',{method:'POST',body:JSON.stringify({email:$('login-email').value,password:$('login-password').value})});setCustomer(data);notice('Signed in successfully.');}
 catch(error){notice(error.message);}
});
$('register-form').addEventListener('submit',async e=>{
 e.preventDefault();try{const data=await api('/api/v1/customers/register',{method:'POST',body:JSON.stringify({email:$('register-email').value,password:$('register-password').value,displayName:$('register-name').value})});setCustomer(data);notice('Account created. Welcome to IO API Market.');}
 catch(error){notice(error.message);}
});
$('logout').addEventListener('click',async()=>{
 try{await api('/api/v1/customers/logout',{method:'POST',body:'{}'});}catch{}
 customerToken=null;customer=null;$('auth-state').textContent='Guest browsing';$('auth-panel').classList.remove('hidden');$('buyer-panel').classList.add('hidden');$('logout').classList.add('hidden');$('review-form').classList.add('hidden');if(currentListing)$('buy-note').textContent='Sign in to purchase or activate an API.';
});
$('refresh-buyer').addEventListener('click',()=>loadBuyer().then(()=>notice('Wallet and purchases refreshed.')).catch(e=>notice(e.message)));
$('buy-api').addEventListener('click',async()=>{
 if(!customerToken){$('auth-panel').scrollIntoView({behavior:'smooth'});notice('Sign in first to purchase or activate an API.');return;}
 if(!currentListing)return;
 try{
  const result=await api('/api/v1/customers/orders',{method:'POST',body:JSON.stringify({listingId:currentListing.id,idempotencyKey:crypto.randomUUID()})});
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


/* Shared theme preference: Pure Daylight by default, Obsidian optional. */
(function initTheme(){
 const root=document.documentElement;
 let saved='light';
 try{saved=localStorage.getItem('ioapimarket-theme')||'light';}catch{}
 const apply=theme=>{
  const dark=theme==='dark';
  root.dataset.theme=dark?'dark':'light';
  /* Keep mobile browser chrome synchronized with the active theme. */
const themeColorMeta=document.querySelector('meta[name="theme-color"]');
if(themeColorMeta)themeColorMeta.setAttribute('content',dark?'#09090b':'#fafafa');
  const toggle=document.getElementById('theme-toggle');
  if(toggle){toggle.innerHTML=dark?'<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"/></svg>':'<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20.2 15.2A8.5 8.5 0 0 1 8.8 3.8 8.7 8.7 0 1 0 20.2 15.2Z"/></svg>';toggle.setAttribute('aria-pressed',String(dark));toggle.setAttribute('aria-label',dark?'Switch to light mode':'Switch to dark mode');toggle.title=dark?'Switch to light mode':'Switch to dark mode';}
 };
 apply(saved);
 document.addEventListener('DOMContentLoaded',()=>{
  const toggle=document.getElementById('theme-toggle');
  if(!toggle)return;
  toggle.addEventListener('click',()=>{
   const next=root.dataset.theme==='dark'?'light':'dark';
   apply(next);
   try{localStorage.setItem('ioapimarket-theme',next);}catch{}
  });
 });
})();
