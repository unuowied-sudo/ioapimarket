let token=null,user=null;const $=id=>document.getElementById(id);const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function notice(m){$('notice').textContent=m;$('notice').style.display='block'}
window.__ioapiAuthHeaders=()=>token?{Authorization:'Bearer '+token}:{};
async function api(path,opts={}){const headers={'Content-Type':'application/json',...(opts.headers||{})};if(token)headers.Authorization='Bearer '+token;const r=await fetch(path,{...opts,headers});const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.error||'Request failed');return d}
const idr=n=>new Intl.NumberFormat('id-ID',{style:'currency',currency:'IDR',maximumFractionDigits:0}).format(Number(n||0));
function formatMinor(value,currency){const amount=BigInt(String(value||'0'));if(currency==='IDR')return idr(amount.toString());const negative=amount<0n,absolute=negative?-amount:amount,whole=absolute/100n,fraction=String(absolute%100n).padStart(2,'0');return currency+' '+(negative?'-':'')+new Intl.NumberFormat('en-US',{maximumFractionDigits:0}).format(whole)+'.'+fraction;}
const usd=v=>formatMinor(String(v||'0'),'USD');
async function load(){const d=await api('/api/v1/owner/finance');$('balance').textContent=usd(d.balances?.USD);$('balance-currencies').textContent='Your 15% commission on USD sales. Buyer top-ups land directly in your own PayPal and crypto deposit wallets.';}
async function loadAll(){
 const tasks=[['Owner earnings',load],['Sellers',loadSellers],['API listings',loadListingReviews],['Seller payouts',loadSellerPayouts],['Failed calls',loadRefunds],['API Library claims',loadApiLibraryClaims]];
 const results=await Promise.allSettled(tasks.map(([,fn])=>fn()));
 const failed=results.map((r,i)=>r.status==='rejected'?tasks[i][0]+': '+r.reason.message:null).filter(Boolean);
 if(failed.length)notice('Some sections could not be loaded. '+failed.join(' · '));
 loadInbox().catch(()=>{});window.loadModernizationQueue?.();
}
$('login').onclick=async()=>{try{const d=await api('/api/v1/auth/login',{method:'POST',body:JSON.stringify({email:$('email').value,password:$('password').value})});if(d.user.role!=='owner')throw new Error('This portal requires an Owner account. Your role is '+d.user.role+'.');token=d.token;user=d.user;$('login-card').classList.add('hidden');$('workspace').classList.remove('hidden');$('logout').classList.remove('hidden');$('current-account').classList.remove('hidden');$('current-account-email').textContent=user.email;}catch(e){$('login-message').textContent=e.message;return}
 await loadAll();clearInterval(window.__inboxTimer);window.__inboxTimer=setInterval(()=>{if(token)loadInbox().catch(()=>{})},60000);};
$('logout').onclick=async()=>{try{await api('/api/v1/auth/logout',{method:'POST',body:'{}'})}catch{}token=null;user=null;$('workspace').classList.add('hidden');$('login-card').classList.remove('hidden');$('logout').classList.add('hidden');$('current-account').classList.add('hidden');$('current-account-email').textContent='';$('password').value=''};
$('refresh').onclick=async()=>{const b=$('refresh');b.disabled=true;try{await loadAll()}finally{b.disabled=false}};

// API listings submitted by Sellers. Approving publishes the listing to the Marketplace.
async function loadListingReviews(){
 const d=await api('/api/v1/admin/apis?status=submitted');const items=d.items||[];
 $('listing-review-count').textContent=items.length;
 $('listing-reviews').innerHTML=items.length?items.map(x=>'<article class="item"><div class="row"><b>'+esc(x.name)+'</b><span class="pill">'+esc(x.seller_status==='verified'?'Seller verified':'Seller not verified')+'</span></div><p class="muted small">'+esc(x.seller_name)+' · '+esc(x.category)+' · '+esc(x.slug)+' · '+Number(x.active_plans||0)+' packages</p><p class="small">'+esc(x.description)+'</p><p class="muted small">'+(x.seller_mcp_server_id?'MCP server: '+esc(x.mcp_endpoint):'API: '+esc(x.base_url))+'</p>'+(x.modernization_blocked?'<p class="small">Resolve the API modernization review below before approving.</p>':'')+'<div class="row" style="justify-content:flex-start;gap:8px"><button data-listing-approve="'+esc(x.id)+'" data-mcp="'+esc(x.seller_mcp_server_id&&x.mcp_server_status!=='approved'?x.seller_mcp_server_id:'')+'"'+(x.seller_status!=='verified'||x.modernization_blocked?' disabled':'')+'>Approve &amp; publish</button><button class="secondary" data-listing-reject="'+esc(x.id)+'">Send back</button></div></article>').join(''):'<p class="muted small">No API listings waiting for review.</p>';
}
$('listing-reviews').onclick=async e=>{
 const approve=e.target.closest('[data-listing-approve]'),reject=e.target.closest('[data-listing-reject]'),b=approve||reject;if(!b)return;
 if(approve&&!window.confirm('Publish this API to the Marketplace? Confirm you checked that it uses HTTPS, the right upstream auth and a working health check.'))return;
 b.disabled=true;
 try{
  if(approve){
   if(approve.dataset.mcp)await api('/api/v1/admin/seller-mcp-servers/'+encodeURIComponent(approve.dataset.mcp)+'/review',{method:'POST',body:JSON.stringify({decision:'approved',notes:'Approved with its Marketplace listing from the Owner console'})});
   await api('/api/v1/admin/apis/'+encodeURIComponent(approve.dataset.listingApprove)+'/review',{method:'POST',body:JSON.stringify({decision:'pass',checklist:{ssrfEgress:true,tlsVerification:true,upstreamAuthentication:true,healthCheck:true},findings:['Approved by Owner console review']})});
   ownerToast('API approved and published.');
  }else{
   const reason=window.prompt('What should the Seller change? (shown in your audit log)')||'Sent back by Owner';
   await api('/api/v1/admin/apis/'+encodeURIComponent(reject.dataset.listingReject)+'/review',{method:'POST',body:JSON.stringify({decision:'fail',checklist:{ssrfEgress:false,tlsVerification:false,upstreamAuthentication:false,healthCheck:false},findings:[reason.slice(0,500)]})});
   ownerToast('Listing sent back to the Seller.');
  }
  await Promise.allSettled([loadListingReviews(),loadInbox()]);
 }catch(err){ownerToast('Failed: '+err.message,'error');b.disabled=false}
};

// Seller payout requests: send from your payout treasury wallet, then paste the transaction hash.
async function loadSellerPayouts(){
 const d=await api('/api/v1/owner/seller-payouts');const items=d.items||[];
 $('seller-payout-count').textContent=items.length;
 $('seller-payouts').innerHTML=items.length?items.map(x=>x.destination_kind==='paypal'?paypalPayoutCard(x):cryptoPayoutCard(x)).join(''):'<p class="muted small">No Seller payout requests.</p>';
}
function cryptoPayoutCard(x){return '<article class="item"><div class="row"><b>'+esc(x.seller_name)+' · '+usd(x.amount_minor)+'</b><span class="pill">'+esc(x.payout_asset+' '+x.payout_network)+'</span></div><p class="small">Send exactly <b>'+esc(tokenAmount(x))+' '+esc(x.payout_asset)+'</b> on '+esc(x.payout_network)+' to:</p><p><code style="word-break:break-all">'+esc(x.destination_address||'address unavailable')+'</code></p>'+(x.treasury_ready?'':'<p class="small">Set the '+esc(x.payout_network)+' payout treasury address in Railway first; the transfer must come from that wallet.</p>')+(x.auto_send_tx_hash?'<p class="small">Sent automatically · <code style="word-break:break-all">'+esc(x.auto_send_tx_hash)+'</code></p>':'')+'<div class="row" style="justify-content:flex-start;gap:8px">'+(x.auto_send_ready||x.auto_send_tx_hash?'<button data-payout-send="'+esc(x.id)+'">'+(x.auto_send_tx_hash?'Check payout status':'Confirm payout')+'</button>':'')+(x.auto_send_tx_hash?'':'<button class="secondary" data-payout-reject="'+esc(x.id)+'">Reject</button>')+'</div>'+(x.auto_send_tx_hash?'':'<details'+(x.auto_send_ready?'':' open')+'><summary class="small">'+(x.auto_send_ready?'Pay manually instead':'Pay manually (no hot wallet key set for this network)')+'</summary><div class="form"><div class="wide"><label>Transaction hash</label><input data-payout-hash="'+esc(x.id)+'" maxlength="120" autocomplete="off" placeholder="Paste the transaction hash after sending"></div></div><button data-payout-pay="'+esc(x.id)+'"'+(x.treasury_ready?'':' disabled')+'>Confirm paid</button></details>')+'</article>';}
function paypalPayoutCard(x){
 const sent=Boolean(x.auto_send_tx_hash),inFlight=Boolean(x.paypal_sending);
 return '<article class="item"><div class="row"><b>'+esc(x.seller_name)+' · '+usd(x.amount_minor)+'</b><span class="pill">PayPal</span></div><p class="small">Send <b>'+esc(usd(x.amount_minor))+'</b> from your PayPal Business balance to the Seller\'s PayPal:</p><p><code style="word-break:break-all">'+esc(x.destination_address||'email unavailable')+'</code></p>'+(x.treasury_ready?'':'<p class="small">Set PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET in Railway first.</p>')+(sent?'<p class="small">Sent with PayPal Payouts · batch <code>'+esc(x.auto_send_tx_hash)+'</code></p>':inFlight?'<p class="small">Sending started; PayPal has not confirmed it yet. Press Confirm payout again: PayPal never pays the same batch twice.</p>':'')+'<div class="row" style="justify-content:flex-start;gap:8px">'+(x.auto_send_ready||sent?'<button data-payout-send="'+esc(x.id)+'" data-payout-rail="paypal">'+(sent?'Check payout status':'Confirm payout')+'</button>':'')+(sent||inFlight?'':'<button class="secondary" data-payout-reject="'+esc(x.id)+'">Reject</button>')+'</div></article>';
}
function tokenAmount(x){const decimals=x.payout_network==='BEP20'?18:6;const units=BigInt(String(x.payout_amount_units||'0'));const base=10n**BigInt(decimals);const frac=String(units%base).padStart(decimals,'0').replace(/0+$/,'');return (units/base).toString()+(frac?'.'+frac:'');}
$('seller-payouts').onclick=async e=>{
 const send=e.target.closest('[data-payout-send]'),pay=e.target.closest('[data-payout-pay]'),reject=e.target.closest('[data-payout-reject]'),b=send||pay||reject;if(!b)return;
 b.disabled=true;
 try{
  if(send){
   const id=send.dataset.payoutSend;
   const viaPayPal=send.dataset.payoutRail==='paypal';
   if(!send.textContent.startsWith('Check')&&!window.confirm(viaPayPal?'Send this payout now from your PayPal Business balance?':'Send this payout now from the hot wallet?')){b.disabled=false;return;}
   send.textContent='Sending…';
   const sent=await api('/api/v1/owner/seller-payouts/'+encodeURIComponent(id)+'/send',{method:'POST',body:'{}'});
   if(sent.status==='broadcast_uncertain')ownerToast(sent.error,'info');
   if(!sent.transactionHash){await Promise.allSettled([loadSellerPayouts(),loadInbox()]);return;}
   send.textContent='Waiting for confirmation…';
   let done=false,note='';
   for(let i=0;i<18&&!done;i++){
    const r=await api('/api/v1/owner/seller-payouts/'+encodeURIComponent(id)+'/pay',{method:'POST',body:JSON.stringify({transactionHash:sent.transactionHash})});
    if(r.status==='paid'){done=true;break;}
    if(r.message){note=r.message;break;}
    await new Promise(res=>setTimeout(res,10000));
   }
   ownerToast(done?(viaPayPal?'Payout sent and confirmed by PayPal.':'Payout sent and verified on-chain.'):(note||'Payout sent. Confirmation is taking longer; press Check payout status later.'),done?'success':'info');
  }else if(pay){
   const hash=$('seller-payouts').querySelector('[data-payout-hash="'+CSS.escape(pay.dataset.payoutPay)+'"]')?.value.trim()||'';
   if(hash.length<32)throw new Error('Paste the transaction hash first.');
   const r=await api('/api/v1/owner/seller-payouts/'+encodeURIComponent(pay.dataset.payoutPay)+'/pay',{method:'POST',body:JSON.stringify({transactionHash:hash})});
   if(r.status==='pending_chain_confirmation'){ownerToast('Transaction found but not confirmed yet. Try again in a minute.','info');b.disabled=false;return;}
   ownerToast('Payout verified on-chain and marked paid.');
  }else{
   if(!window.confirm('Reject this payout request? The amount returns to the Seller balance.')){b.disabled=false;return;}
   await api('/api/v1/owner/seller-payouts/'+encodeURIComponent(reject.dataset.payoutReject)+'/reject',{method:'POST',body:JSON.stringify({note:'Rejected in Owner console'})});
   ownerToast('Payout request rejected.');
  }
  await Promise.allSettled([loadSellerPayouts(),loadInbox()]);
 }catch(err){ownerToast('Failed: '+err.message,'error');b.disabled=false}
};

// Buyer calls whose upstream outcome is unknown (timeout or error after the request may have run).
async function loadRefunds(){
 const d=await api('/api/v1/admin/marketplace-refunds');const jobs=d.jobs||[];
 $('refund-count').textContent=jobs.length;
 $('refunds').innerHTML=jobs.length?jobs.map(x=>'<article class="item"><div class="row"><b>'+(x.billable?formatMinor(x.amount_minor,x.currency||'USD'):'Included call')+'</b><span class="pill">'+new Date(x.created_at).toLocaleString()+'</span></div><p class="muted small">'+esc(x.last_error)+'</p><div class="row" style="justify-content:flex-start;gap:8px"><button data-refund="'+esc(x.usage_id)+'" data-decision="'+(x.billable?'refund':'failure')+'">Refund buyer</button><button class="secondary" data-refund="'+esc(x.usage_id)+'" data-decision="'+(x.billable?'no_refund':'success')+'">Call succeeded</button></div></article>').join(''):'<p class="muted small">No calls need a decision.</p>';
}
$('refunds').onclick=async e=>{
 const b=e.target.closest('[data-refund]');if(!b)return;b.disabled=true;
 try{await api('/api/v1/admin/marketplace-refunds/'+encodeURIComponent(b.dataset.refund)+'/resolve',{method:'POST',body:JSON.stringify({decision:b.dataset.decision,note:'Resolved in Owner console'})});ownerToast(['refund','failure'].includes(b.dataset.decision)?'Buyer refunded.':'Marked as successful.');await Promise.allSettled([loadRefunds(),loadInbox()]);}
 catch(err){ownerToast('Failed: '+err.message,'error');b.disabled=false}
};

function claimRights(x){
 if(!x.seller_terms_version||x.commercial_resale_allowed!==true)return '<p class="small"><b>No resale permission declared.</b> Reject and ask the Seller to claim again with the license scope.</p>';
 const basis={owner:'API owner',licensed:'Licensed',reseller_agreement:'Reseller agreement'}[x.rights_basis]||x.rights_basis;
 return '<p class="small">Rights: '+esc(basis)+' · Commercial resale allowed · '+(x.modification_allowed?'Repackaging allowed':'<b>No modification allowed</b>')+' · '+(x.attribution_required?'Attribution: “'+esc(x.attribution_text)+'”':'No attribution required')+' · '+(x.rights_expires_at?'Expires '+esc(new Date(x.rights_expires_at).toLocaleDateString()):'No expiry')+(x.license_name?' · Catalogue license: '+esc(x.license_name):'')+'</p>';
}
async function loadApiLibraryClaims(){
 const data=await api('/api/v1/admin/api-library/claims');
 $('api-library-claims').innerHTML=data.items.length?data.items.map(x=>'<article class="item"><div class="row"><b>'+esc(x.api_name)+'</b><span class="pill">'+esc(x.status)+'</span></div><p class="muted small">'+esc(x.seller_name)+' · '+esc(x.technical_email)+' · '+esc(x.provider_name)+'</p><p>'+esc(x.attestation)+'</p>'+claimRights(x)+'<p class="small"><a href="'+esc(x.evidence_url)+'" target="_blank" rel="noopener noreferrer">Review ownership evidence</a>'+(x.license_proof_url?' · <a href="'+esc(x.license_proof_url)+'" target="_blank" rel="noopener noreferrer">Review written license</a>':'')+'</p><div class="row"><button type="button" data-api-claim-review="approved" data-id="'+esc(x.id)+'">Approve claim</button><button type="button" class="secondary" data-api-claim-review="rejected" data-id="'+esc(x.id)+'">Reject claim</button></div></article>').join(''):'<p class="muted small">No pending API ownership claims.</p>';
}
$('api-library-claims').addEventListener('click',async e=>{
 const button=e.target.closest('[data-api-claim-review]');if(!button)return;
 const decision=button.dataset.apiClaimReview;
 if(!window.confirm((decision==='approved'?'Approve':'Reject')+' this API ownership claim?'))return;
 button.disabled=true;
 try{await api('/api/v1/admin/api-library/claims/'+encodeURIComponent(button.dataset.id)+'/review',{method:'POST',body:JSON.stringify({decision})});notice('API ownership claim '+decision+'.');await loadApiLibraryClaims();}
 catch(error){notice(error.message);button.disabled=false;}
});
$('api-library-url-form').onsubmit=async e=>{e.preventDefault();const button=e.target.querySelector('button[type="submit"]');button.disabled=true;try{const result=await api('/api/v1/admin/api-library/import-url',{method:'POST',body:JSON.stringify({specUrl:$('api-library-spec-url').value.trim(),providerName:$('api-library-provider').value.trim()||undefined,category:$('api-library-category').value.trim()||undefined})});notice(result.name+' added to API Library as '+result.status+'.');e.target.reset();const catalogue=await api('/api/v1/admin/api-library?limit=1');$('api-library-summary').innerHTML=(catalogue.summary||[]).map(x=>'<article class="item"><div class="row"><b>'+esc(x.status.replaceAll('_',' '))+'</b><span class="pill">'+Number(x.count).toLocaleString()+'</span></div></article>').join('');await loadApiLibraryClaims();}catch(error){notice(error.message)}finally{button.disabled=false;}};$('api-library-import').onclick=async()=>{const button=$('api-library-import');button.disabled=true;button.textContent='Importing…';$('api-library-status').textContent='Fetching and validating APIs.guru and OpenAPI Catalog directories…';try{const outcomes=await Promise.allSettled(['apis_guru','openapi_catalog'].map(source=>api('/api/v1/admin/api-library/import',{method:'POST',body:JSON.stringify({source})})));const results=outcomes.filter(x=>x.status==='fulfilled').map(x=>x.value);const failures=outcomes.filter(x=>x.status==='rejected').map((x,i)=>({source:['apis_guru','openapi_catalog'][outcomes.indexOf(x)],message:x.reason?.message||'Import failed'}));$('api-library-status').textContent=[...results.map(result=>result.source+' · '+result.discovered.toLocaleString()+' discovered · '+result.inserted.toLocaleString()+' new · '+result.updated.toLocaleString()+' refreshed'),...failures.map(x=>x.source+' · FAILED · '+x.message)].join(' | ');if(!results.length)throw new Error('All API catalog sources failed to import.');const catalogue=await api('/api/v1/admin/api-library?limit=1');$('api-library-summary').innerHTML=(catalogue.summary||[]).map(x=>'<article class="item"><div class="row"><b>'+esc(x.status.replaceAll('_',' '))+'</b><span class="pill">'+Number(x.count).toLocaleString()+'</span></div></article>').join('');await loadApiLibraryClaims();notice(failures.length?'Some API sources failed; successful sources were imported.':'API Library synchronized. New entries are catalogued as unclaimed and are not publicly executable until ownership and security review.');}catch(error){$('api-library-status').textContent=error.message;notice(error.message);}finally{button.disabled=false;button.textContent='Import / refresh catalog';}};$('refresh').onclick=async()=>{const b=$('refresh');b.disabled=true;b.textContent='Refreshing…';try{await load();notice('Owner finance updated '+new Date().toLocaleTimeString()+'.')}catch(e){notice('Owner finance could not be loaded: '+e.message)}finally{b.disabled=false;b.textContent='Refresh'}};
async function loadSellers(){
 const d=await api('/api/v1/admin/publisher-profiles');
 const rows=d.profiles||[];
 $('sellers-list').innerHTML=rows.length?rows.map(p=>{const open=p.status==='unverified'||p.status==='pending';return '<article class="item"><div class="row"><b>'+esc(p.displayName)+'</b><span class="pill">'+esc(p.status)+'</span></div><div class="small muted">'+esc(p.accountEmail)+' · '+esc(p.legalName)+' · joined '+esc(new Date(p.createdAt).toLocaleString())+(p.active?'':' · account inactive')+'</div>'+'<div class="small">'+((p.wallets||[]).length?(p.wallets||[]).map(w=>(w.label?esc(w.label)+' · ':'')+esc(w.provider)+' · '+esc(w.masked||'protected')+' · '+esc(w.status==='verified'?({wallet_signature:'connected (signed by Seller)',verification_transfer:'connected (verification transfer received)',address_confirmation:'connected (address typed twice, ownership not proven)'}[w.proofMethod]||'connected'):'waiting for Seller verification')).join('<br>'):'<span class="muted">No wallet entered yet</span>')+'</div>'+(open?'<div class="row"><button data-seller-approve data-id="'+esc(p.id)+'">Verify Seller</button>'+(open?'<button class="secondary" data-seller-review="rejected" data-id="'+esc(p.id)+'">Reject</button>':'')+'</div>':'')+'</article>'}).join(''):'No Sellers have signed up yet.';
}
$('sellers-list').onclick=async e=>{const a=e.target.closest('[data-seller-approve]');if(a){a.disabled=true;try{const r=await api('/api/v1/admin/publisher-profiles/'+encodeURIComponent(a.dataset.id)+'/approve',{method:'POST',body:'{}'});notice('Seller verified'+'. Their signed wallets are connected automatically.');await loadSellers()}catch(err){notice(err.message);a.disabled=false}return}const b=e.target.closest('[data-seller-review]');if(!b)return;b.disabled=true;try{await api('/api/v1/admin/publisher-profiles/'+encodeURIComponent(b.dataset.id)+'/review',{method:'POST',body:JSON.stringify({decision:b.dataset.sellerReview})});notice('Seller '+b.dataset.sellerReview+'.');await loadSellers()}catch(err){notice(err.message);b.disabled=false}};
$('sellers-refresh').onclick=async()=>{const b=$('sellers-refresh');b.disabled=true;b.textContent='Refreshing…';try{await loadSellers()}catch(e){notice('Sellers could not be loaded: '+e.message)}finally{b.disabled=false;b.textContent='Refresh'}};

function ownerToast(message,kind='success'){const t=$('toast');if(!t)return notice(message);t.textContent=message;t.className='toast '+kind;clearTimeout(ownerToast.timer);ownerToast.timer=setTimeout(()=>t.classList.add('hidden'),kind==='error'?8000:5000);}
// Approval requests: Sellers waiting for owner approval who have already connected and signed a payout wallet.
async function loadInbox(){
 const [sellers,listings,payouts,refunds]=await Promise.all([api('/api/v1/admin/publisher-profiles'),api('/api/v1/admin/apis?status=submitted').catch(()=>({items:[]})),api('/api/v1/owner/seller-payouts').catch(()=>({items:[]})),api('/api/v1/admin/marketplace-refunds').catch(()=>({jobs:[]}))]);
 const requests=(sellers.profiles||[]).filter(p=>(p.status==='unverified'||p.status==='pending')&&(p.wallets||[]).some(w=>w.status==='verified'));
 const extra=[[listings.items?.length||0,'API listing(s) waiting for review','listing-reviews-card'],[payouts.items?.length||0,'Seller payout request(s) to pay','seller-payouts-card'],[refunds.jobs?.length||0,'Buyer call(s) need a refund decision','refunds-card']].filter(x=>x[0]>0);
 const total=requests.length+extra.reduce((n,x)=>n+x[0],0);
 const badge=$('owner-inbox-badge');badge.textContent=String(total);badge.classList.toggle('hidden',!total);
 $('owner-inbox').innerHTML=total?extra.map(([n,label,card])=>'<article class="item"><a href="#'+card+'"><b>'+n+'</b> '+esc(label)+'</a></article>').join('')+requests.map(p=>'<article class="item"><b>'+esc(p.displayName)+'</b><div class="small muted">'+esc(p.accountEmail)+'</div><div class="small">'+(p.wallets||[]).filter(w=>w.status==='verified').map(w=>esc(w.provider)+' · '+esc(w.masked||'protected')).join('<br>')+'</div><div class="row" style="justify-content:flex-start;gap:8px"><button data-inbox-accept data-id="'+esc(p.id)+'">Accept</button><button class="secondary" data-inbox-reject data-id="'+esc(p.id)+'">Reject</button></div></article>').join(''):'<p class="muted small">You’re all caught up. New Seller approval requests will appear here.</p>';
}
$('owner-inbox').onclick=async e=>{
 const accept=e.target.closest('[data-inbox-accept]'),reject=e.target.closest('[data-inbox-reject]'),b=accept||reject;if(!b)return;
 e.preventDefault();b.disabled=true;
 try{
  if(accept)await api('/api/v1/admin/publisher-profiles/'+encodeURIComponent(b.dataset.id)+'/approve',{method:'POST',body:'{}'});
  else await api('/api/v1/admin/publisher-profiles/'+encodeURIComponent(b.dataset.id)+'/review',{method:'POST',body:JSON.stringify({decision:'rejected'})});
  ownerToast(accept?'Seller approved. Their wallet can now receive payouts.':'Seller rejected.');
  await Promise.allSettled([loadInbox(),loadSellers()]);
 }catch(err){ownerToast('Failed: '+err.message,'error');b.disabled=false}
};
