    const $ = id => document.getElementById(id);
    let sessionToken = null;
    let editingCampaignId = null;
    let currentUser = null;
    let metricCampaignId = null;
    const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
    async function api(path, options = {}) {
      const headers = {'Content-Type':'application/json', ...(options.headers || {})};
      if (sessionToken) headers.Authorization = 'Bearer ' + sessionToken;
      const response = await fetch(path, {...options, headers});
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Request failed');
      return data;
    }
    function statusPill(status) { return '<span class="status">' + esc(String(status).replaceAll('_',' ')) + '</span>'; }
    async function loadWorkspace() {
      const [overview, campaigns, channels, contentDrafts, researchItems, analytics] = await Promise.all([
        api('/api/v1/overview'), api('/api/v1/campaigns'), api('/api/v1/marketing/channels'), api('/api/v1/content/drafts'), api('/api/v1/research/communities'), api('/api/v1/analytics/summary')
      ]);
      if (currentUser.role === 'viewer') $('mcp-skills-card').classList.add('hidden');
      if (currentUser.role === 'admin') { await Promise.all([loadRefundQueue(),loadPayoutQueue(),loadPayoutDestinationQueue(),loadWalletPaymentQueue(),loadWalletPaymentHolds(),loadSettlementAccountQueue(),loadOwnerCommissionReconciliation()]); }
      else { const mcpData = await api('/api/v1/mcp/connections'); await loadMcpWorkspace(mcpData.items); }
      $('mcps').textContent = overview.mcpConnections;
      $('drafts').textContent = overview.campaigns.drafts;
      $('approvals').textContent = overview.campaigns.pendingApproval;
      $('published').textContent = overview.campaigns.published;
      renderCampaigns(campaigns.items);
      renderChannels(channels.items);
      renderContentDrafts(contentDrafts.items);
      renderResearchItems(researchItems.items);
      renderAnalytics(analytics.byCurrency, campaigns.items);
      const selectedCampaign = $('metric-campaign').value;
      if (selectedCampaign) { const history = await api('/api/v1/campaigns/' + encodeURIComponent(selectedCampaign) + '/metrics'); renderMetricHistory(history.items); } else { $('metric-history').innerHTML = '<p class="muted small">Create a campaign to start tracking performance.</p>'; }
    }
    async function loadMcpWorkspace(connections) {
      const permissionSets = await Promise.all(connections.map(async item => {
        if (currentUser.role === 'viewer') return [item.id,{}];
        try { const result = await api('/api/v1/mcp/connections/' + encodeURIComponent(item.id) + '/permissions'); return [item.id,Object.fromEntries(result.items.map(x => [x.tool_name,x]))]; }
        catch { return [item.id,{}]; }
      }));
      const permissions = Object.fromEntries(permissionSets);
      renderMcpConnections(connections,permissions);
      $('mcp-create-card').classList.toggle('hidden',!['owner','admin'].includes(currentUser.role));
      $('mcp-approvals-card').classList.toggle('hidden',!['owner','admin'].includes(currentUser.role));
      if (['owner','admin'].includes(currentUser.role)) await loadMcpApprovals();
      else $('mcp-approvals').innerHTML = '<p class="muted small">Approval review is restricted to administrators.</p>';
    }
    function renderMcpConnections(items,permissions) {
      $('mcp-connections').innerHTML = items.length ? items.map(connection => {
        const tools = (connection.tools || []).length ? (connection.tools || []).map(tool => {
          const permission = permissions[connection.id]?.[tool.name];
          const selected = permission?.permission || 'read';
          const approval = permission ? permission.requires_approval !== false : true;
          const admin = ['owner','admin'].includes(currentUser.role);
          const canCall = currentUser.role !== 'viewer';
          return '<article class="item"><div class="row"><strong>' + esc(tool.name) + '</strong>' + statusPill(permission ? selected : 'not_configured') + '</div><p class="muted small">' + esc(tool.description || 'No description supplied by MCP server') + '</p>' +
            (admin ? '<div class="form-grid"><div><label>Permission</label><select data-mcp-permission="' + esc(tool.name) + '" data-connection="' + esc(connection.id) + '">' + ['read','draft','publish','admin'].map(x => '<option value="' + x + '"' + (selected === x ? ' selected' : '') + '>' + x + '</option>').join('') + '</select></div><div class="check"><label><input type="checkbox" data-mcp-approval="' + esc(tool.name) + '" data-connection="' + esc(connection.id) + '"' + (approval ? ' checked' : '') + '> Require approval</label></div></div><div class="actions"><button class="secondary" data-mcp-action="permission" data-connection="' + esc(connection.id) + '" data-tool="' + esc(tool.name) + '">Save permission</button></div>' : '') +
            (canCall ? '<label>Tool arguments (JSON object)</label><textarea data-mcp-args="' + esc(tool.name) + '" data-connection="' + esc(connection.id) + '" rows="3">{}</textarea><div class="actions"><button data-mcp-action="call" data-connection="' + esc(connection.id) + '" data-tool="' + esc(tool.name) + '">Request tool execution</button></div>' : '') +
            '</article>';
        }).join('') : '<p class="muted small">Connected server has not exposed any tools yet.</p>';
        const admin = ['owner','admin'].includes(currentUser.role);
        return '<article class="item"><div class="row"><strong>' + esc(connection.name) + '</strong>' + statusPill(connection.status) + '</div><p class="muted small">' + esc(connection.endpoint) + '</p><p class="muted small">' + (connection.hasSecretReference ? 'Server-side secret reference configured' : 'No secret reference') + ' · ' + esc((connection.tools || []).length) + ' tools</p>' +
          (admin ? '<div class="actions">' + (connection.enabled ? '<button class="secondary" data-mcp-action="disconnect" data-connection="' + esc(connection.id) + '">Disconnect</button>' : '<button data-mcp-action="connect" data-connection="' + esc(connection.id) + '">Connect & discover tools</button>') + '<button class="danger" data-mcp-action="delete" data-connection="' + esc(connection.id) + '">Delete</button></div>' : '') +
          '<div class="stack">' + tools + '</div></article>';
      }).join('') : '<p class="muted small">No MCP connections registered yet.</p>';
    }
    async function loadRefundQueue() {
      if (currentUser?.role !== 'admin') return;
      const result = await api('/api/v1/admin/marketplace-refunds');
      renderRefundQueue(result.jobs || []);
    }
    function renderRefundQueue(items) {
      $('refund-review-items').innerHTML = items.length ? items.map(job => {
        const billable = job.billable !== false;
        const amount = Number(job.amount_minor || 0) / (job.currency === 'IDR' ? 1 : 100);
        const amountLabel = billable
          ? new Intl.NumberFormat('en-US',{style:'currency',currency:job.currency,minimumFractionDigits:job.currency === 'IDR' ? 0 : 2,maximumFractionDigits:job.currency === 'IDR' ? 0 : 2}).format(amount)
          : 'No charge · included/free call';
        const reviewable = job.status === 'manual_review';
        const actions = billable
          ? '<button data-refund-decision="refund" data-usage="' + esc(job.usage_id) + '">Approve refund</button><button class="danger" data-refund-decision="no_refund" data-usage="' + esc(job.usage_id) + '">Confirm success · no refund</button>'
          : '<button data-refund-decision="failure" data-usage="' + esc(job.usage_id) + '">Confirm failure · restore quota</button><button class="danger" data-refund-decision="success" data-usage="' + esc(job.usage_id) + '">Confirm success</button>';
        return '<article class="item"><div class="row"><strong>' + esc(amountLabel) + '</strong>' + statusPill(job.status) + '</div>' +
          '<p class="muted small">Usage ' + esc(job.usage_id) + ' · Entitlement ' + esc(job.entitlement_id || 'Not linked') + '</p>' +
          '<p class="muted small">Attempts: ' + esc(job.attempts) + ' · Updated: ' + esc(job.updated_at) + '</p>' +
          (job.last_error ? '<p class="muted small">Review context: ' + esc(job.last_error) + '</p>' : '') +
          (reviewable ? '<label for="refund-note-' + esc(job.usage_id) + '">Evidence / decision note (minimum 8 characters)</label><textarea id="refund-note-' + esc(job.usage_id) + '" maxlength="500" rows="2" placeholder="Record provider verification and reason…"></textarea><div class="actions">' + actions + '</div>' : '<p class="muted small">No manual decision available for this status.</p>') +
          '</article>';
      }).join('') : '<p class="muted small">No refund or call-outcome cases require attention.</p>';
    }
    let ownerReconciliationRetryKey=null;
    function formatLedgerBalance(value,currency) {
      let amount=BigInt(String(value||'0')),negative=amount<0n;if(negative)amount=-amount;
      if(currency==='IDR')return 'IDR '+(negative?'-':'')+new Intl.NumberFormat('id-ID').format(amount);
      const whole=amount/100n,fraction=String(amount%100n).padStart(2,'0');
      return currency+' '+(negative?'-':'')+new Intl.NumberFormat('en-US').format(whole)+'.'+fraction;
    }
    async function loadOwnerCommissionReconciliation() {
      if(currentUser?.role!=='admin')return;
      const button=$('owner-commission-reconcile');
      button.disabled=true;
      const data=await api('/api/v1/admin/finance/owner-commission-reconciliation');
      const rows=data.preview||[];
      const hasNegative=rows.some(item=>BigInt(item.platformRevenueBalanceMinor)<0n);
      const hasPositive=rows.some(item=>BigInt(item.platformRevenueBalanceMinor)>0n);
      $('owner-commission-preview-results').innerHTML='<p class="muted small">Owner accounts found: '+esc(data.ownerCount)+' · Reconciliation requires exactly one Owner.</p>'+
        (rows.length?rows.map(item=>'<article class="item"><div class="row"><strong>'+esc(item.currency)+'</strong><span>'+esc(formatLedgerBalance(item.platformRevenueBalanceMinor,item.currency))+'</span></div><p class="muted small">Residual platform revenue · Existing Owner payable: '+esc(formatLedgerBalance((data.ownerBalances||[]).find(x=>x.currency===item.currency)?.ownerPayableBalanceMinor||'0',item.currency))+'</p></article>').join(''):'<p class="muted small">No platform revenue accounts found.</p>')+
        (hasNegative?'<p class="muted">Negative platform revenue requires manual accounting review. Reconciliation is blocked.</p>':'');
      button.disabled=data.ownerCount!==1||!hasPositive||hasNegative;
      button.dataset.ownerId=data.ownerId||'';
    }
    async function loadPayoutQueue() {
      if (currentUser?.role !== 'admin') return;
      const params = new URLSearchParams();
      if ($('payout-status').value) params.set('status',$('payout-status').value);
      if ($('payout-beneficiary').value) params.set('beneficiaryType',$('payout-beneficiary').value);
      const result = await api('/api/v1/admin/payouts' + (params.size ? '?' + params.toString() : ''));
      renderPayoutQueue(result.items || []);
    }
    async function loadWalletPaymentQueue(){
      if(currentUser?.role!=='admin')return;
      const result=await api('/api/v1/admin/wallet-payments');
      const items=result.items||[];
      $('wallet-payment-review-items').innerHTML=items.length?items.map(item=>{
       const active=item.status==='awaiting_payment';
       const prefix=active?'wallet-bank':'wallet-late';
       const action=active?'<button data-wallet-payment-confirm="'+esc(item.id)+'">Confirm & credit Buyer</button>':'<button class="secondary" data-wallet-payment-late="'+esc(item.id)+'">Record late evidence (no credit)</button>';
       const prior=item.late_transfer_reference?'<p class="muted small">Late evidence: '+esc(item.late_transfer_reference)+' · '+esc(item.late_transfer_status||'pending')+' · not credited</p>':'';
       return '<article class="item"><div class="row"><strong>'+esc(formatLedgerBalance(item.amount_minor,item.wallet_currency||'USD'))+'</strong>'+statusPill(item.status)+'</div><p class="muted small">'+esc(item.customer_email||item.customer_id)+' · '+esc(item.provider_reference||'')+' · '+esc(item.created_at)+'</p>'+prior+'<label>Exact bank statement reference</label><input maxlength="200" data-'+prefix+'-reference="'+esc(item.id)+'" placeholder="Statement transaction reference"><label>Payoneer approved-payer evidence reference</label><input maxlength="200" data-'+prefix+'-payer="'+esc(item.id)+'" placeholder="Payoneer payer approval / verification record"><label>Independent review note</label><input maxlength="500" data-'+prefix+'-note="'+esc(item.id)+'" placeholder="Statement date, amount, payer and account match">'+action+'</article>';
      }).join(''):'<p class="muted small">No Payoneer Buyer deposits or late-transfer exceptions.</p>';
    }
    async function loadWalletPaymentHolds(){
      if(currentUser?.role!=='admin')return;
      const result=await api('/api/v1/admin/wallet-payment-holds');
      const items=result.items||[],unlinked=result.unlinkedEvents||[];
      const orphanHtml=unlinked.length?'<article class="item"><strong>Unlinked provider exceptions</strong><p class="muted small">Signed refund/dispute events without a linked wallet intent. Verify the provider record before documenting a disposition.</p>'+unlinked.map(item=>'<div class="review"><p class="muted small">'+esc(item.event_type)+' · '+esc(item.external_event_id)+'</p><label>Resolution reference</label><input maxlength="500" data-wallet-exception-reference="'+esc(item.external_event_id)+'" placeholder="Provider case / order reference"><label>Resolution note</label><input maxlength="1000" data-wallet-exception-note="'+esc(item.external_event_id)+'" placeholder="Explain the independent reconciliation"><button data-wallet-exception-resolve="'+esc(item.external_event_id)+'">Resolve exception</button></div>').join('')+'</article>':'';
      const holdsHtml=items.length?items.map(item=>'<article class="item"><div class="row"><strong>'+esc(formatLedgerBalance(item.amount_minor,item.currency))+'</strong>'+statusPill(item.reason)+'</div><p class="muted small">'+esc(item.email)+' · '+esc(item.provider)+' · '+esc(item.external_event_id)+'</p><label>Independent resolution reference</label><input maxlength="500" data-wallet-hold-reference="'+esc(item.id)+'" placeholder="Provider case / refund reconciliation evidence"><label>Resolution note</label><input maxlength="1000" data-wallet-hold-note="'+esc(item.id)+'" placeholder="Why Buyer spending can safely resume"><div class="actions"><button data-wallet-hold-release="'+esc(item.id)+'">Release wallet hold</button></div></article>').join(''):'<p class="muted small">No active Buyer wallet payment holds.</p>';
      $('wallet-hold-review-items').innerHTML=orphanHtml+holdsHtml;
    }
    async function loadSettlementAccountQueue(){
      if(currentUser?.role!=='admin')return;
      const result=await api('/api/v1/admin/settlement-accounts?status=pending');
      const items=result.items||[];
      $('settlement-account-review-items').innerHTML=items.length?items.map(item=>{
       const payoneer=item.provider==='payoneer_business';
       const disabled=payoneer&&!result.payoneerReceivingAccountEnabled;
       return '<article class="item"><div class="row"><strong>'+esc(item.account_label||item.provider)+'</strong>'+statusPill(item.eligibility_status+'/'+item.verification_status)+'</div><p class="muted small">'+esc(item.company_name||item.legal_name||item.owner_user_id)+' · '+esc(item.provider)+' · '+esc(item.payout_method)+' · '+esc(item.settlement_currency)+'</p><p class="muted small">'+esc(item.account_email||'')+' · '+esc(item.external_account_reference||'')+'</p><label>Independent ownership / eligibility review note</label><input maxlength="500" data-settlement-account-note="'+esc(item.id)+'" placeholder="Provider account and legal entity verification evidence"><div class="actions"><button data-settlement-account-review="eligible" data-id="'+esc(item.id)+'" '+(disabled?'disabled':'')+'>Verify & enable</button><button class="danger" data-settlement-account-review="disabled" data-id="'+esc(item.id)+'">Disable / reject</button></div>'+(disabled?'<p class="muted small">Payoneer receiving-account gate is disabled.</p>':'')+'</article>';
      }).join(''):'<p class="muted small">No pending Owner settlement accounts.</p>';
    }
    async function loadPayoutDestinationQueue(){
      if(currentUser?.role!=='admin')return;
      const result=await api('/api/v1/admin/payout-destinations?status=pending');
      const items=result.items||[];
      $('payout-destination-review-items').innerHTML=items.filter(x=>(x.beneficiary_type==='owner'&&['paypal','payoneer','crypto'].includes(x.destination_kind))||(x.beneficiary_type==='developer'&&['bank','paypal','crypto'].includes(x.destination_kind))).map(item=>{
        const isPaypal=item.destination_kind==='paypal',isPayoneer=item.destination_kind==='payoneer',isCrypto=item.destination_kind==='crypto',isSellerBank=item.beneficiary_type==='developer'&&item.destination_kind==='bank';
        const proof=isPaypal?'<label>PayPal ownership evidence reference (required)</label><input maxlength="500" data-destination-proof="'+esc(item.id)+'" placeholder="External verification record / evidence URL">':isPayoneer?'<label>Payoneer Console payee verification evidence reference (required)</label><input maxlength="500" data-destination-proof="'+esc(item.id)+'" placeholder="Payee ID / Console verification reference">':isCrypto?'<p class="muted small">Wallet signature proof: '+(item.ownership_proof_verified_at?'verified':'missing')+'</p>':'<p class="muted small">Seller bank destination · '+esc(item.bank_code||'')+' · '+esc(item.account_name||'')+' · •••• '+esc(item.account_last4||'')+'</p><label>Independent bank/provider evidence reference (required)</label><input maxlength="500" data-destination-proof="'+esc(item.id)+'" placeholder="Bank validation record or provider evidence URL">';
        const canVerify=isPaypal||isPayoneer||isCrypto&&item.ownership_proof_method==='wallet_signature'&&item.ownership_proof_verified_at||isSellerBank;
        const gateDisabled=isPayoneer&&!result.payoneerOutgoingPayoutEnabled;
        const reveal=(isPaypal||isPayoneer||isCrypto)?'<div class="actions"><button class="secondary" data-destination-reveal="'+esc(item.id)+'">Reveal identifier for independent verification</button></div><pre class="small" data-destination-identifier="'+esc(item.id)+'" hidden></pre>':'';
        const beneficiaryLabel=item.beneficiary_type==='developer'?'Seller':'Owner';
        return '<article class="item"><div class="row"><strong>'+esc(item.provider)+' · '+esc(item.payout_identifier_masked||item.account_last4&&('•••• '+item.account_last4)||'masked destination')+'</strong>'+statusPill(item.status)+'</div><p class="muted small">'+esc(beneficiaryLabel)+' · '+esc(item.beneficiary_name||beneficiaryLabel)+' · '+esc(item.payout_asset||item.payout_currency||'USD')+' · '+esc(item.payout_network||item.destination_kind)+'</p>'+reveal+proof+'<label>Review note</label><input maxlength="500" data-destination-note="'+esc(item.id)+'" placeholder="Independent verification notes"><div class="actions">'+(canVerify?'<button data-destination-review="verified" data-id="'+esc(item.id)+'" '+(gateDisabled?'disabled':'')+'>Verify destination</button>':'<button disabled>Wallet proof required</button>')+(gateDisabled?'<p class="muted small">Payoneer Mass Payout program gate is disabled.</p>':'')+'<button class="danger" data-destination-review="disabled" data-id="'+esc(item.id)+'">Disable</button></div></article>';
      }).join('')||'<p class="muted small">No pending Owner or Seller payout destinations.</p>';
    }
    function renderPayoutQueue(items) {
      const amount = item => new Intl.NumberFormat('id-ID',{style:'currency',currency:item.currency||'IDR',maximumFractionDigits:item.currency==='IDR'?0:2}).format(Number(item.amount_minor||0)/(item.currency==='IDR'?1:100));
      const formatTokenUnits=(raw,network)=>{const decimals=network==='BEP20'?18:6,value=BigInt(String(raw||'0')),scale=10n**BigInt(decimals),whole=value/scale,fraction=(value%scale).toString().padStart(decimals,'0').replace(/0+$/,'');return fraction?whole.toString()+'.'+fraction:whole.toString();};
      $('payout-review-items').innerHTML = items.length ? items.map(item => {
        const beneficiary = item.beneficiary_type === 'owner' ? 'Owner' : 'Seller';
        const destination = [esc(item.payout_provider||'bank_transfer'),esc(item.bank_code),esc(item.account_name),item.account_last4 ? '•••• '+esc(item.account_last4) : esc(item.payout_identifier_masked||'')].filter(Boolean).join(' · ');
        const review = item.status === 'requested' ? '<label>Review note</label><input maxlength="500" data-payout-note="'+esc(item.id)+'" placeholder="Reason or verification notes"><div class="actions"><button data-payout-review="approve" data-id="'+esc(item.id)+'">Approve & reserve</button><button class="danger" data-payout-review="cancel" data-id="'+esc(item.id)+'">Cancel request</button></div>' : '';
        const isExecutionOwner=item.execution_claimed_by===currentUser.id;
        const claimBlocked=[item.reviewed_by,item.reconciliation_hold_created_by,item.reconciliation_hold_previous_executor,item.reconciliation_resolved_by].includes(currentUser.id);\n        const claim = item.status==='approved' ? (claimBlocked?'<p class="muted small">The reviewer, prior executor, hold creator or reconciliation resolver cannot execute this payout.</p>':'<div class="actions"><button data-payout-claim="true" data-id="'+esc(item.id)+'">Claim for execution</button></div>') : '';
        const claimInfo=item.status==='processing'?'<p class="muted small">Execution claimed by '+esc(item.execution_claimed_by||'unknown admin')+' · '+esc(item.execution_claimed_at||'')+'</p>':'';
        const release=item.status==='processing'&&!isExecutionOwner?'<label>Independent reconciliation evidence (required; claim must be at least 30 minutes old)</label><input maxlength="500" data-payout-release-evidence="'+esc(item.id)+'" placeholder="Bank/provider dashboard or chain reconciliation reference"><label>Reason to release another admin’s claim (confirm no transfer was sent)</label><input maxlength="500" data-payout-release-note="'+esc(item.id)+'" placeholder="Independent check and reason"><div class="actions"><button class="danger" data-payout-release="true" data-id="'+esc(item.id)+'">Release execution claim</button></div>':'';
        const reveal = item.status === 'processing'&&isExecutionOwner ? '<div class="actions"><button data-payout-reveal="true" data-id="'+esc(item.id)+'">Reveal destination (claimed executor only)</button></div><pre class="small" data-payout-details="'+esc(item.id)+'" hidden></pre>' : '';
        let settle='';
        if(item.status==='processing'&&isExecutionOwner){
         const referenceField=item.payout_asset?'<label>Outgoing blockchain transaction hash / signature</label><input maxlength="120" data-payout-tx="'+esc(item.id)+'" placeholder="Transaction hash / Solana signature">':item.payout_provider==='paypal_business'?'<label>PayPal payout batch ID (API verification required; sender_item_id must equal this payout request ID)</label><input maxlength="200" data-payout-provider="'+esc(item.id)+'" placeholder="PayPal batch ID">':item.payout_provider==='payoneer_business'?'<label>Payoneer batch reference</label><input maxlength="200" data-payout-provider-batch="'+esc(item.id)+'" placeholder="Shared Mass Payout batch reference"><label>Completed Payoneer per-payee payment/item reference (must differ from batch ID)</label><input maxlength="200" data-payout-provider="'+esc(item.id)+'" placeholder="Payoneer per-payee item reference">':'<label>Provider transfer reference (required for paid)</label><input maxlength="200" data-payout-provider="'+esc(item.id)+'" placeholder="Bank/provider transfer reference">';
         settle=referenceField+'<label>Settlement evidence reference (minimum 8 characters)</label><input maxlength="500" data-payout-evidence="'+esc(item.id)+'" placeholder="Provider evidence URL or explorer transaction link"><label>Failure code (only for failed settlement)</label><input maxlength="80" data-payout-failure="'+esc(item.id)+'" placeholder="PAYOUT_FAILED"><div class="actions"><button data-payout-settle="paid" data-id="'+esc(item.id)+'">Mark paid</button><button class="danger" data-payout-settle="failed" data-id="'+esc(item.id)+'">Mark failed & hold funds</button></div>';
        }
        const held=item.status==='reconciliation_hold'?'<p class="muted small">Reconciliation hold · created by '+esc(item.reconciliation_hold_created_by||'unknown')+' · prior executor '+esc(item.reconciliation_hold_previous_executor||'unknown')+' · held '+esc(item.reconciliation_hold_created_at||'legacy hold')+'</p>'+(item.reconciliation_hold_evidence_reference?'<p class="muted small">Hold evidence: '+esc(item.reconciliation_hold_evidence_reference)+'</p>':'')+(item.reconciliation_hold_note?'<p class="muted small">Hold note: '+esc(item.reconciliation_hold_note)+'</p>':''):''; 
        const canResolveHold=!([item.reviewed_by,item.settled_by,item.reconciliation_hold_created_by,item.reconciliation_hold_previous_executor,item.reconciliation_resolved_by].includes(currentUser.id));\n        const reconciliation=item.status==='reconciliation_hold'?(item.reconciliation_hold_created_by&&item.reconciliation_hold_previous_executor&&canResolveHold?'<label>Independent resolution evidence reference (required)</label><input maxlength="500" data-payout-reconcile-evidence="'+esc(item.id)+'" placeholder="Provider dashboard / bank statement / explorer evidence"><label>Independent reconciliation note (required)</label><input maxlength="500" data-payout-reconcile-note="'+esc(item.id)+'" placeholder="What evidence confirms the final transfer outcome?">'+(item.payout_asset?'<label>Outgoing transaction hash / signature</label><input maxlength="120" data-payout-reconcile-tx="'+esc(item.id)+'" placeholder="Exact on-chain transaction hash">':item.payout_provider==='paypal_business'?'<label>PayPal payout batch ID (exact sender item verification)</label><input maxlength="200" data-payout-reconcile-provider="'+esc(item.id)+'" placeholder="PayPal batch ID">':item.payout_provider==='payoneer_business'?'<label>Payoneer per-payee item reference</label><input maxlength="200" data-payout-reconcile-provider="'+esc(item.id)+'" placeholder="Completed payee item reference"><label>Payoneer batch reference</label><input maxlength="200" data-payout-reconcile-batch="'+esc(item.id)+'" placeholder="Shared Mass Payout batch ID">':'<label>Bank / provider transfer reference</label><input maxlength="200" data-payout-reconcile-provider="'+esc(item.id)+'" placeholder="Exact statement transfer reference">')+'<div class="actions"><button data-payout-reconcile="not_sent" data-id="'+esc(item.id)+'">Confirm not sent · return to queue</button><button class="danger" data-payout-reconcile="paid" data-id="'+esc(item.id)+'">Confirm paid · reconcile ledger</button></div>':'<p class="muted small">This hold requires complete reviewer/executor provenance and an independent administrator; the current account cannot resolve it.</p>'):'';

        return '<article class="item"><div class="row"><strong>'+esc(amount(item))+'</strong>'+statusPill(item.status)+'</div><p class="muted small">'+esc(beneficiary)+' · '+esc(item.beneficiary_name||'Unknown beneficiary')+' · '+esc(item.beneficiary_legal_name||'')+'</p><p class="muted small">'+esc(destination||'No destination details')+' · Destination '+esc(item.destination_status||'unknown')+(item.payout_asset?' · Exact send '+esc(formatTokenUnits(item.payout_amount_units,item.payout_network))+' '+esc(item.payout_asset)+' / '+esc(item.payout_network)+' ('+esc(item.payout_amount_units)+' raw units)':'')+'</p><p class="muted small">Requested '+esc(item.requested_at)+' · Reviewed by '+esc(item.reviewed_by||'—')+' · Settled by '+esc(item.settled_by||'—')+'</p>'+(item.review_note?'<p class="muted small">Review: '+esc(item.review_note)+'</p>':'')+(item.failure_code?'<p class="muted small">Failure: '+esc(item.failure_code)+'</p>':'')+(item.settlement_evidence_reference?'<p class="muted small">Evidence: '+esc(item.settlement_evidence_reference)+'</p>':'')+held+review+claim+claimInfo+release+reveal+settle+held+reconciliation+'</article>';
      }).join('') : '<p class="muted small">No payout requests match these filters.</p>';
    }
    async function loadMcpApprovals() {
      const status = $('mcp-approval-status').value;
      const result = await api('/api/v1/mcp/approvals?status=' + encodeURIComponent(status));
      renderMcpApprovals(result.items);
    }
    function renderMcpApprovals(items) {
      $('mcp-approvals').innerHTML = items.length ? items.map(item => '<article class="item"><div class="row"><strong>' + esc(item.tool_name) + '</strong>' + statusPill(item.status) + '</div><p class="muted small">' + esc(item.requester_email) + ' · ' + esc(item.permission) + ' · ' + esc(item.created_at) + '</p><pre class="small">' + esc(JSON.stringify(item.arguments,null,2)) + '</pre>' +
        (item.status === 'pending' ? '<div class="actions"><button data-approval-action="approved" data-id="' + esc(item.id) + '">Approve</button><button class="danger" data-approval-action="rejected" data-id="' + esc(item.id) + '">Reject</button></div>' : '') +
        (item.status === 'approved' ? '<div class="actions"><button data-approval-action="execute" data-id="' + esc(item.id) + '">Execute approved tool</button></div>' : '') + '</article>').join('') : '<p class="muted small">No approvals in this queue.</p>';
    }
    function renderAnalytics(rows, campaigns) {
      const allowed = campaigns.filter(x => x.created_by === currentUser.id || ['owner','admin'].includes(currentUser.role));
      const select = $('metric-campaign'), previous = metricCampaignId || select.value;
      select.innerHTML = allowed.map(x => '<option value="' + esc(x.id) + '">' + esc(x.title) + '</option>').join('');
      if (previous && allowed.some(x => x.id === previous)) select.value = previous;
      metricCampaignId = select.value || null;
      $('metric-form').classList.toggle('hidden', currentUser.role === 'viewer');
      $('analytics-summary').innerHTML = rows.length ? rows.map(row => '<article class="card"><div class="muted small">' + esc(row.currency) + ' · ' + esc(row.campaigns) + ' campaigns</div><div class="metric">' + esc(Number(row.impressions).toLocaleString()) + '</div><div class="muted small">Impressions · ' + esc(row.clicks) + ' clicks · CTR ' + esc(row.ctr ?? '—') + '%</div><p class="muted small">Conversions: ' + esc(row.conversions) + ' · Spend: ' + esc(row.spend) + ' · Revenue: ' + esc(row.revenue) + ' · ROI: ' + esc(row.roi ?? '—') + '%</p></article>').join('') : '<p class="muted small">No performance data recorded in the last 30 days.</p>';
      $('metric-form').querySelector('button[type=submit]').disabled = !campaigns.length;
    }
    function renderMetricHistory(items) {
      $('metric-history').innerHTML = items.length ? items.map(row => '<article class="item"><div class="row"><strong>' + esc(String(row.metric_date).slice(0,10)) + '</strong>' + statusPill(row.source) + '</div><p class="muted small">' + esc(row.impressions) + ' views · ' + esc(row.clicks) + ' clicks · CTR ' + esc(row.ctr ?? '—') + '% · ' + esc(row.conversions) + ' conversions</p><p class="muted small">' + esc(row.currency) + ' ' + esc(row.spend) + ' spend · ' + esc(row.revenue) + ' revenue · ROI ' + esc(row.roi ?? '—') + '%</p>' + (row.notes ? '<p>' + esc(row.notes) + '</p>' : '') + '</article>').join('') : '<p class="muted small">No daily metrics for this campaign yet.</p>';
    }
    function renderCampaigns(items) {
      $('campaigns').innerHTML = items.length ? items.map(item => {
        const canReview = ['owner','admin'].includes(currentUser.role) && item.status === 'pending_approval' && item.created_by !== currentUser.id;
        const canSubmit = ['owner','admin','operator'].includes(currentUser.role) && item.status === 'draft';
        const canEdit = ['draft','rejected'].includes(item.status) && (item.created_by === currentUser.id || ['owner','admin'].includes(currentUser.role));
        return '<article class="item"><div class="row"><h3>' + esc(item.title) + '</h3>' + statusPill(item.status) + '</div>' +
          '<p class="muted small">' + esc(item.platform) + ' · ' + esc(item.external_channel_id) + ' · ' + esc(item.created_by_email || '') + '</p>' +
          '<p>' + esc(item.objective || '') + '</p><p>' + esc(item.content) + '</p>' +
          '<div class="actions">' + (canEdit ? '<button class="secondary" data-action="edit" data-id="' + esc(item.id) + '">Edit draft</button>' : '') +
          (canSubmit ? '<button data-action="submit" data-id="' + esc(item.id) + '">Submit for review</button>' : '') +
          (canReview ? '<button data-action="approve" data-id="' + esc(item.id) + '">Approve</button><button class="danger" data-action="reject" data-id="' + esc(item.id) + '">Reject</button>' : '') +
          '</div></article>';
      }).join('') : '<p class="muted">No campaigns yet. Create a draft above.</p>';
    }
    function renderChannels(items) {
      $('channels').innerHTML = items.length ? items.map(item =>
        '<article class="item"><div class="row"><strong>' + esc(item.display_name) + '</strong>' + statusPill(item.permission_status) + '</div>' +
        '<p class="muted small">' + esc(item.platform) + ' · ' + esc(item.external_channel_id) + '</p>' +
        '<p class="muted small">' + (item.verification_method === 'admin_attestation' ? 'Admin-confirmed' : 'Not confirmed') + '</p></article>'
      ).join('') : '<p class="muted small">No channel permissions registered.</p>';
    }
    function renderContentDrafts(items) {
      $('content-drafts').innerHTML = items.length ? items.map(item => '<article class="item"><div class="row"><strong>' + esc(item.output.headline) + '</strong>' + statusPill(item.status) + '</div><p class="muted small">' + esc(item.platform) + ' · ' + esc(item.model) + '</p><p>' + esc(item.output.body) + '</p>' + (item.output.missingFacts?.length ? '<p class="muted small">Needs verification: ' + esc(item.output.missingFacts.join('; ')) + '</p>' : '') + '<p class="muted small">' + esc((item.output.hashtags || []).join(' ')) + '</p></article>').join('') : '<p class="muted small">No generated drafts yet.</p>';
    }
    function renderResearchItems(items) {
      $('research-items').innerHTML = items.length ? items.map(item => '<article class="item"><div class="row"><strong>' + esc(item.community_name) + '</strong>' + statusPill(item.fit_tier + ' · ' + item.fit_score + '/100') + '</div><p class="muted small">' + esc(item.platform) + ' · ' + esc(item.language) + ' · ' + esc(item.audience_size ?? 'Audience unknown') + ' members</p><p><a href="' + esc(item.source_url) + '" target="_blank" rel="noopener noreferrer">' + esc(item.source_url) + '</a></p><p class="muted small">' + esc((item.topics || []).join(', ')) + ' · ' + esc(item.status) + '</p></article>').join('') : '<p class="muted small">No community candidates yet.</p>';
    }
    function showWorkspace(user) {
      currentUser = user;
      $('login-card').classList.add('hidden');
      $('workspace').classList.remove('hidden');
      $('logout').classList.remove('hidden');
      $('current-account').classList.remove('hidden');
      $('current-account-email').textContent = user.email;
      $('session-state').textContent = user.email + ' · ' + user.role;
      if (!['owner','admin'].includes(user.role)) $('channel-card').classList.add('hidden');
      if (!['owner','admin'].includes(user.role)) $('mcp-create-card').classList.add('hidden');
      if (!['owner','admin'].includes(user.role)) $('mcp-approvals-card').classList.add('hidden');
      $('refund-review-card').classList.toggle('hidden', user.role !== 'admin');
      $('payout-review-card').classList.toggle('hidden', user.role !== 'admin');$('payout-destination-review-card').classList.toggle('hidden', user.role !== 'admin');$('settlement-account-review-card').classList.toggle('hidden',user.role!=='admin');$('wallet-payment-review-card').classList.toggle('hidden',user.role!=='admin');$('wallet-hold-review-card').classList.toggle('hidden',user.role!=='admin');
      if (user.role === 'viewer') $('campaign-form-card').classList.add('hidden');
    }
    $('login').addEventListener('click', async () => {
      $('login-message').textContent = 'Signing in…';
      try {
        const data = await api('/api/v1/auth/login', {method:'POST',body:JSON.stringify({email:$('email').value,password:$('password').value})});
        sessionToken = data.token;
        showWorkspace(data.user);
        await loadWorkspace();
        $('login-message').textContent = '';
      } catch (error) { $('login-message').textContent = error.message; }
    });
    $('logout').addEventListener('click', async () => {
      try { await api('/api/v1/auth/logout',{method:'POST',body:'{}'}); } catch {}
      sessionToken = null; currentUser = null;
      $('workspace').classList.add('hidden'); $('login-card').classList.remove('hidden');
      $('logout').classList.add('hidden'); $('current-account').classList.add('hidden'); $('current-account-email').textContent = ''; $('session-state').textContent = 'Not connected';
      $('password').value = '';
    });
    $('mcp-create-form').addEventListener('submit',async event=>{
      event.preventDefault();
      try {
        await api('/api/v1/mcp/connections',{method:'POST',body:JSON.stringify({name:$('mcp-name').value,transport:$('mcp-transport').value,endpoint:$('mcp-endpoint').value,secretEnv:$('mcp-secret').value || undefined})});
        $('mcp-create-form').reset(); await loadWorkspace(); $('message').textContent='MCP connection registered. Connect it to discover tools.';
      } catch(error){$('message').textContent=error.message;}
    });
    $('mcp-refresh').addEventListener('click',async()=>{try{await loadWorkspace();$('message').textContent='MCP registry refreshed.';}catch(error){$('message').textContent=error.message;}});
    $('mcp-connections').addEventListener('click',async event=>{
      const button=event.target.closest('button[data-mcp-action]');if(!button)return;
      const action=button.dataset.mcpAction,id=button.dataset.connection,tool=button.dataset.tool;
      try{
        if(action==='connect')await api('/api/v1/mcp/connections/'+encodeURIComponent(id)+'/connect',{method:'POST',body:'{}'});
        if(action==='disconnect')await api('/api/v1/mcp/connections/'+encodeURIComponent(id)+'/disconnect',{method:'POST',body:'{}'});
        if(action==='delete'&&!confirm('Delete this MCP connection and its saved permissions?'))return;
        if(action==='delete')await api('/api/v1/mcp/connections/'+encodeURIComponent(id),{method:'DELETE'});
        if(action==='permission'){
          const select=$('mcp-connections').querySelector('select[data-mcp-permission="'+CSS.escape(tool)+'"][data-connection="'+CSS.escape(id)+'"]');
          const checkbox=$('mcp-connections').querySelector('input[data-mcp-approval="'+CSS.escape(tool)+'"][data-connection="'+CSS.escape(id)+'"]');
          await api('/api/v1/mcp/connections/'+encodeURIComponent(id)+'/permissions/'+encodeURIComponent(tool),{method:'PUT',body:JSON.stringify({permission:select.value,requiresApproval:checkbox.checked})});
        }
        if(action==='call'){
          const area=$('mcp-connections').querySelector('textarea[data-mcp-args="'+CSS.escape(tool)+'"][data-connection="'+CSS.escape(id)+'"]');
          let args;try{args=JSON.parse(area.value);}catch{throw new Error('Tool arguments must be valid JSON.');}
          if(!args||typeof args!=='object'||Array.isArray(args))throw new Error('Tool arguments must be a JSON object.');
          const result=await api('/api/v1/mcp/connections/'+encodeURIComponent(id)+'/tools/'+encodeURIComponent(tool)+'/call',{method:'POST',body:JSON.stringify({arguments:args})});
          $('message').textContent=result.approval?'Tool request queued for human approval.':'Tool executed. Check the returned response in the API client or server log.';
        } else $('message').textContent='MCP action completed.';
        await loadWorkspace();
      }catch(error){$('message').textContent=error.message;}
    });
    $('mcp-approval-refresh').addEventListener('click',async()=>{try{await loadMcpApprovals();}catch(error){$('message').textContent=error.message;}});
    $('refund-refresh').addEventListener('click',async()=>{try{await loadRefundQueue();}catch(error){$('message').textContent=error.message;}});
    $('payout-refresh').addEventListener('click',async()=>{try{await loadPayoutQueue();}catch(error){$('message').textContent=error.message;}});
    $('wallet-payment-refresh').addEventListener('click',async()=>{try{await loadWalletPaymentQueue();}catch(error){$('message').textContent=error.message;}});
    $('wallet-payment-review-items').addEventListener('click',async event=>{
      const confirmButton=event.target.closest('[data-wallet-payment-confirm]');
      const lateButton=event.target.closest('[data-wallet-payment-late]');
      if(!confirmButton&&!lateButton)return;
      const button=confirmButton||lateButton,isLate=Boolean(lateButton),id=isLate?button.dataset.walletPaymentLate:button.dataset.walletPaymentConfirm;
      const prefix=isLate?'wallet-late':'wallet-bank',root=$('wallet-payment-review-items');
      const reference=root.querySelector('[data-'+prefix+'-reference="'+CSS.escape(id)+'"]')?.value.trim()||'';
      const payer=root.querySelector('[data-'+prefix+'-payer="'+CSS.escape(id)+'"]')?.value.trim()||'';
      const note=root.querySelector('[data-'+prefix+'-note="'+CSS.escape(id)+'"]')?.value.trim()||'';
      if(reference.length<3||payer.length<3||note.length<8){$('message').textContent='Bank reference and payer evidence must be 3+ characters; independent note must be 8+ characters.';return;}
      if(!window.confirm(isLate?'Record this expired Payoneer transfer for manual reconciliation? No wallet credit will be issued.':'Confirm the exact Payoneer bank statement and approved-payer evidence, then credit this Buyer IDR wallet?'))return;
      button.disabled=true;
      try{
       const path='/api/v1/admin/wallet-payments/'+encodeURIComponent(id)+(isLate?'/late-review':'/confirm');
       await api(path,{method:'POST',body:JSON.stringify({bankStatementReference:reference,payerApprovalReference:payer,note})});
       await loadWalletPaymentQueue();$('message').textContent=isLate?'Late transfer evidence recorded. No wallet credit was made.':'Payoneer Buyer deposit confirmed and credited.';
      }catch(error){$('message').textContent=error.message;button.disabled=false;}
    });
    $('wallet-hold-refresh').addEventListener('click',async()=>{try{await loadWalletPaymentHolds();}catch(error){$('message').textContent=error.message;}});
    $('wallet-hold-review-items').addEventListener('click',async event=>{
      const releaseButton=event.target.closest('[data-wallet-hold-release]');
      const resolveButton=event.target.closest('[data-wallet-exception-resolve]');
      if(!releaseButton&&!resolveButton)return;
      const button=releaseButton||resolveButton,isException=Boolean(resolveButton);
      const id=isException?button.dataset.walletExceptionResolve:button.dataset.walletHoldRelease;
      const prefix=isException?'wallet-exception':'wallet-hold';
      const reference=$('wallet-hold-review-items').querySelector('[data-'+prefix+'-reference="'+CSS.escape(id)+'"]')?.value.trim()||'';
      const note=$('wallet-hold-review-items').querySelector('[data-'+prefix+'-note="'+CSS.escape(id)+'"]')?.value.trim()||'';
      if(reference.length<3||note.length<8){$('message').textContent='Resolution reference (3+) and note (8+) are required.';return;}
      if(!window.confirm(isException?'Resolve this unlinked exception after checking provider evidence?':'Release this Buyer wallet hold after independently reconciling the refund/dispute?'))return;
      button.disabled=true;
      try{
       if(isException)await api('/api/v1/admin/wallet-payment-exceptions/'+encodeURIComponent(id)+'/resolve',{method:'POST',body:JSON.stringify({resolutionReference:reference,resolutionNote:note})});
       else await api('/api/v1/admin/wallet-payment-holds/'+encodeURIComponent(id)+'/release',{method:'POST',body:JSON.stringify({resolutionReference:reference,resolutionNote:note})});
       await loadWalletPaymentHolds();$('message').textContent=isException?'Provider exception disposition saved and audited.':'Wallet spending hold released and audited.';
      }catch(error){$('message').textContent=error.message;button.disabled=false;}
    });
    $('settlement-account-refresh').addEventListener('click',async()=>{try{await loadSettlementAccountQueue();}catch(error){$('message').textContent=error.message;}});
    $('settlement-account-review-items').addEventListener('click',async event=>{
      const button=event.target.closest('[data-settlement-account-review]');if(!button)return;
      const id=button.dataset.id,decision=button.dataset.settlementAccountReview;
      const note=$('settlement-account-review-items').querySelector('[data-settlement-account-note="'+CSS.escape(id)+'"]')?.value.trim()||'';
      if(note.length<8){$('message').textContent='Independent review evidence note must contain at least 8 characters.';return;}
      if(!window.confirm(decision==='eligible'?'Enable this Owner settlement account after independent verification?':'Disable/reject this Owner settlement account?'))return;
      button.disabled=true;
      try{
       await api('/api/v1/admin/settlement-accounts/'+encodeURIComponent(id)+'/review',{method:'POST',body:JSON.stringify({eligibilityStatus:decision==='eligible'?'eligible':'disabled',verificationStatus:decision==='eligible'?'verified':'rejected',note})});
       await loadSettlementAccountQueue();$('message').textContent='Owner settlement account review saved and audited.';
      }catch(error){$('message').textContent=error.message;button.disabled=false;}
    });
    $('payout-destination-refresh').addEventListener('click',async()=>{try{await loadPayoutDestinationQueue();}catch(error){$('message').textContent=error.message;}});
    $('payout-destination-review-items').addEventListener('click',async event=>{const revealButton=event.target.closest('button[data-destination-reveal]');if(revealButton){const id=revealButton.dataset.destinationReveal,output=$('payout-destination-review-items').querySelector('[data-destination-identifier="'+CSS.escape(id)+'"]');revealButton.disabled=true;try{const result=await api('/api/v1/admin/payout-destinations/'+encodeURIComponent(id)+'/reveal',{method:'POST'});output.textContent=result.identifier;output.hidden=false;setTimeout(()=>{output.textContent='';output.hidden=true;},60000);}catch(error){$('message').textContent=error.message;}finally{revealButton.disabled=false;}return;}const button=event.target.closest('button[data-destination-review]');if(!button)return;const id=button.dataset.id,decision=button.dataset.destinationReview,proofReference=$('payout-destination-review-items').querySelector('[data-destination-proof="'+CSS.escape(id)+'"]')?.value.trim()||'',note=$('payout-destination-review-items').querySelector('[data-destination-note="'+CSS.escape(id)+'"]')?.value.trim()||'';if(decision==='verified'&&button.closest('.item')?.querySelector('[data-destination-proof]')&&proofReference.length<8){$('message').textContent='Independent ownership evidence reference is required (minimum 8 characters).';return;}if(decision==='verified'&&button.closest('.item')?.querySelector('[data-destination-proof]')&&note.length<8){$('message').textContent='Independent review note is required (minimum 8 characters).';return;}if(!window.confirm(decision==='verified'?'Confirm independent destination ownership verification?':'Disable this payout destination?'))return;button.disabled=true;try{await api('/api/v1/admin/payout-destinations/'+encodeURIComponent(id)+'/review',{method:'POST',body:JSON.stringify({decision,proofReference:proofReference||undefined,note})});await loadPayoutDestinationQueue();$('message').textContent='Payout destination review saved.';}catch(error){$('message').textContent=error.message;button.disabled=false;}});
    $('owner-commission-preview').addEventListener('click',async()=>{try{await loadOwnerCommissionReconciliation();$('message').textContent='Historical commission preview refreshed.';}catch(error){$('message').textContent=error.message;}});
    $('owner-commission-reconcile').addEventListener('click',async event=>{
      const button=event.currentTarget;
      if(button.disabled)return;
      if(!window.confirm('Transfer all positive residual platform commission balances to the single Owner payable ledger? This is a ledger reconciliation only; it does not send money.'))return;
      button.disabled=true;
      ownerReconciliationRetryKey=ownerReconciliationRetryKey||crypto.randomUUID();
      try{
        const result=await api('/api/v1/admin/finance/owner-commission-reconciliation',{method:'POST',headers:{'Idempotency-Key':ownerReconciliationRetryKey},body:JSON.stringify({confirm:true})});
        ownerReconciliationRetryKey=null;
        const moved=(result.reconciled||[]).map(item=>item.currency+' '+item.amountMinor).join(' · ');
        $('message').textContent=result.replayed?'Reconciliation already completed for this request.':(moved?'Historical commission reconciled: '+moved:'No residual commission balance to reconcile.');
        try{await loadOwnerCommissionReconciliation();}
        catch(refreshError){button.disabled=true;$('message').textContent+=' Reconciliation was submitted; preview refresh failed. Reload the admin page to verify the new balances.';}
      }catch(error){
        $('message').textContent=error.message+' Retry this operation without changing its scope; the same idempotency key will be reused.';
        button.disabled=false;
      }
    });
    $('payout-status').addEventListener('change',async()=>{try{await loadPayoutQueue();}catch(error){$('message').textContent=error.message;}});
    $('payout-beneficiary').addEventListener('change',async()=>{try{await loadPayoutQueue();}catch(error){$('message').textContent=error.message;}});
    $('payout-review-items').addEventListener('click',async event=>{
      const button=event.target.closest('button[data-payout-review],button[data-payout-settle],button[data-payout-reveal],button[data-payout-claim],button[data-payout-release],button[data-payout-reconcile]');if(!button)return;
      const id=button.dataset.id;
      if(button.dataset.payoutClaim){if(!window.confirm('Claim this payout for single-admin execution?'))return;button.disabled=true;try{await api('/api/v1/admin/payouts/'+encodeURIComponent(id)+'/claim',{method:'POST',body:JSON.stringify({})});await loadPayoutQueue();$('message').textContent='Payout execution claimed. Only you can reveal the destination and settle it.';}catch(error){$('message').textContent=error.message;button.disabled=false;}return;}
      if(button.dataset.payoutRelease){const reason=$('payout-review-items').querySelector('[data-payout-release-note="'+CSS.escape(id)+'"]')?.value.trim()||'';const reconciliationReference=$('payout-review-items').querySelector('[data-payout-release-evidence="'+CSS.escape(id)+'"]')?.value.trim()||'';if(reason.length<8){$('message').textContent='An independent release reason of at least 8 characters is required.';return;}if(reconciliationReference.length<8){$('message').textContent='Independent reconciliation evidence of at least 8 characters is required.';return;}if(!window.confirm('Release this other admin’s claim? Confirm the claim is at least 30 minutes old and independent provider/bank/chain evidence shows no transfer was sent.'))return;button.disabled=true;try{await api('/api/v1/admin/payouts/'+encodeURIComponent(id)+'/release-claim',{method:'POST',body:JSON.stringify({reason,reconciliationReference})});await loadPayoutQueue();$('message').textContent='Execution claim released and audited.';}catch(error){$('message').textContent=error.message;button.disabled=false;}return;}
      if(button.dataset.payoutReveal){
        if(!window.confirm('Reveal full bank destination details for this approved payout? Access is audited and requires a different administrator from the reviewer.'))return;
        button.disabled=true;
        try{
          const details=await api('/api/v1/admin/payouts/'+encodeURIComponent(id)+'/reveal-destination',{method:'POST',body:JSON.stringify({})});
          const panel=$('payout-review-items').querySelector('[data-payout-details="'+CSS.escape(id)+'"]');
          if(panel){panel.textContent='Provider: '+details.provider+'\nDestination type: '+details.destinationKind+'\nBank / routing code: '+(details.bankCode||'—')+'\nAccount holder: '+(details.accountName||'—')+'\nAccount number: '+(details.accountNumber||'—')+'\nPayPal / wallet destination: '+(details.payoutIdentifier||'—')+'\nAsset / network: '+(details.payoutAsset||'—')+' / '+(details.payoutNetwork||'—')+'\nExact send amount: '+(details.payoutAmountUnits?formatTokenUnits(details.payoutAmountUnits,details.payoutNetwork)+' '+details.payoutAsset:'—')+'\nExact token amount (raw units): '+(details.payoutAmountUnits||'—')+'\nAmount: '+details.amountMinor+' '+details.currency+'\n\nSensitive details. Use only for this approved transfer.';panel.hidden=false;}
          $('message').textContent='Destination details revealed and audit-logged. Complete the transfer in the provider portal, then record its reference and evidence.';
        }catch(error){$('message').textContent=error.message;button.disabled=false;}
        return;
      }
      if(button.dataset.payoutReconcile){
        const decision=button.dataset.payoutReconcile,evidenceReference=$('payout-review-items').querySelector('[data-payout-reconcile-evidence="'+CSS.escape(id)+'"]')?.value.trim()||'',note=$('payout-review-items').querySelector('[data-payout-reconcile-note="'+CSS.escape(id)+'"]')?.value.trim()||'',providerReference=$('payout-review-items').querySelector('[data-payout-reconcile-provider="'+CSS.escape(id)+'"]')?.value.trim()||'',providerBatchReference=$('payout-review-items').querySelector('[data-payout-reconcile-batch="'+CSS.escape(id)+'"]')?.value.trim()||'',transactionHash=$('payout-review-items').querySelector('[data-payout-reconcile-tx="'+CSS.escape(id)+'"]')?.value.trim()||'';
        if(evidenceReference.length<8||note.length<8){$('message').textContent='Independent evidence reference and reconciliation note must each contain at least 8 characters.';return;}
        if(decision==='paid'&&transactionHash.length===0&&providerReference.length<3){$('message').textContent='Exact bank/provider reference is required for paid bank, PayPal or Payoneer reconciliation.';return;}
        if(decision==='paid'&&transactionHash.length>0&&transactionHash.length<32){$('message').textContent='Blockchain transaction hash / signature is invalid.';return;}
        if(decision==='paid'&&button.closest('.item')?.querySelector('[data-payout-reconcile-batch]')&&providerBatchReference.length<3){$('message').textContent='Payoneer per-payee item and batch references are both required.';return;}
        if(!window.confirm(decision==='not_sent'?'Confirm independent evidence proves no transfer was sent? Funds remain reserved and the payout returns to the approved queue.':'Confirm exact provider / on-chain evidence proves this payout was paid and reconcile the reserved ledger funds?'))return;
        button.disabled=true;
        try{await api('/api/v1/admin/payouts/'+encodeURIComponent(id)+'/reconcile',{method:'POST',body:JSON.stringify({decision,evidenceReference,note,providerReference:decision==='paid'?providerReference:undefined,providerBatchReference:decision==='paid'?providerBatchReference:undefined,transactionHash:decision==='paid'?transactionHash:undefined})});await loadPayoutQueue();$('message').textContent=decision==='not_sent'?'Independent not-sent decision saved. Funds remain reserved; a different admin must execute any retry.':'Paid payout independently reconciled and ledger settlement posted.';}
        catch(error){$('message').textContent=error.message;button.disabled=false;}
        return;
      }
      if(button.dataset.payoutReview){
        const decision=button.dataset.payoutReview,note=$('payout-review-items').querySelector('[data-payout-note="'+CSS.escape(id)+'"]')?.value.trim()||'';
        if(!window.confirm(decision==='approve'?'Approve this payout and reserve the funds?':'Cancel this payout request?'))return;
        button.disabled=true;
        try{await api('/api/v1/admin/payouts/'+encodeURIComponent(id)+'/review',{method:'POST',body:JSON.stringify({decision,note})});await loadPayoutQueue();$('message').textContent='Payout review saved.';}
        catch(error){$('message').textContent=error.message;button.disabled=false;}
        return;
      }
      const status=button.dataset.payoutSettle,providerReference=$('payout-review-items').querySelector('[data-payout-provider="'+CSS.escape(id)+'"]')?.value.trim()||'',providerBatchReference=$('payout-review-items').querySelector('[data-payout-provider-batch="'+CSS.escape(id)+'"]')?.value.trim()||'',transactionHash=$('payout-review-items').querySelector('[data-payout-tx="'+CSS.escape(id)+'"]')?.value.trim()||'',evidenceReference=$('payout-review-items').querySelector('[data-payout-evidence="'+CSS.escape(id)+'"]')?.value.trim()||'',failureCode=$('payout-review-items').querySelector('[data-payout-failure="'+CSS.escape(id)+'"]')?.value.trim()||'';
      if(evidenceReference.length<8){$('message').textContent='Settlement evidence reference must contain at least 8 characters.';return;}if(status==='failed'&&failureCode.length<3){$('message').textContent='Enter a specific failure code; the generic default is not accepted.';return;}
      if(status==='paid'&&transactionHash.length===0&&providerReference.length<3){$('message').textContent='Provider reference is required for PayPal, Payoneer or bank payouts.';return;}if(status==='paid'&&providerReference.length>0&&button.closest('.item')?.querySelector('[data-payout-provider-batch]')&&providerBatchReference.length<3){$('message').textContent='Payoneer batch reference and per-payee item reference are both required.';return;}if(status==='paid'&&transactionHash.length>0&&transactionHash.length<32){$('message').textContent='Blockchain transaction hash / signature is invalid.';return;}
      if(!window.confirm(status==='paid'?'Record this payout as paid?':'Record payout failure and keep reserved funds on reconciliation hold?'))return;
      button.disabled=true;
      try{await api('/api/v1/admin/payouts/'+encodeURIComponent(id)+'/settle',{method:'POST',body:JSON.stringify({status,providerReference:status==='paid'?providerReference:undefined,providerBatchReference:status==='paid'?providerBatchReference:undefined,transactionHash:status==='paid'?transactionHash:undefined,evidenceReference,failureCode:status==='failed'?failureCode:undefined})});await loadPayoutQueue();$('message').textContent=status==='failed'?'Payout failure recorded. Funds remain reserved on reconciliation hold.':'Payout settlement recorded.';}
      catch(error){$('message').textContent=error.message;button.disabled=false;}
    });

    $('refund-review-items').addEventListener('click',async event=>{
      const button=event.target.closest('button[data-refund-decision]');if(!button)return;
      const usageId=button.dataset.usage,decision=button.dataset.refundDecision,note=$('refund-note-'+usageId)?.value.trim()||'';
      if(note.length<8){$('message').textContent='Add a meaningful evidence note (at least 8 characters).';return;}
      if(!window.confirm(({refund:'Approve and process this refund?',no_refund:'Confirm successful execution and no refund?',failure:'Confirm failed execution and restore included/free quota?',success:'Confirm successful execution?'}[decision]||'Confirm reconciliation decision?')))return;
      button.disabled=true;
      try{await api('/api/v1/admin/marketplace-refunds/'+encodeURIComponent(usageId)+'/resolve',{method:'POST',body:JSON.stringify({decision,note})});await loadRefundQueue();$('message').textContent='Call reconciliation decision recorded.';}
      catch(error){$('message').textContent=error.message;button.disabled=false;}
    });
    $('mcp-approval-status').addEventListener('change',async()=>{try{await loadMcpApprovals();}catch(error){$('message').textContent=error.message;}});
    $('mcp-approvals').addEventListener('click',async event=>{
      const button=event.target.closest('button[data-approval-action]');if(!button)return;
      const action=button.dataset.approvalAction,id=button.dataset.id;
      try{
        if(action==='approved'||action==='rejected')await api('/api/v1/mcp/approvals/'+encodeURIComponent(id)+'/review',{method:'POST',body:JSON.stringify({decision:action})});
        if(action==='execute')await api('/api/v1/mcp/approvals/'+encodeURIComponent(id)+'/execute',{method:'POST',body:'{}'});
        await loadMcpApprovals();$('message').textContent=action==='execute'?'Approved MCP tool execution completed.':'Approval decision saved.';
      }catch(error){$('message').textContent=error.message;}
    });
    $('campaign-form').addEventListener('submit', async event => {
      event.preventDefault();
      try {
        await api(editingCampaignId ? '/api/v1/campaigns/' + encodeURIComponent(editingCampaignId) : '/api/v1/campaigns',{method:editingCampaignId ? 'PATCH' : 'POST',body:JSON.stringify({
          title:$('campaign-title').value, objective:$('objective').value, platform:$('platform').value,
          externalChannelId:$('channel-id').value, content:$('content').value
        })});
        editingCampaignId = null; $('campaign-form').querySelector('button[type=submit]').textContent = 'Save draft'; $('campaign-form').reset(); await loadWorkspace(); $('message').textContent = 'Draft saved.';
      } catch (error) { $('message').textContent = error.message; }
    });
    $('channel-form').addEventListener('submit', async event => {
      event.preventDefault();
      try {
        await api('/api/v1/marketing/channels',{method:'POST',body:JSON.stringify({
          platform:$('channel-platform').value, externalChannelId:$('channel-external-id').value,
          displayName:$('channel-name').value, permissionStatus:$('channel-permission').value,
          confirmed:$('channel-confirmed').checked
        })});
        $('channel-form').reset(); await loadWorkspace(); $('message').textContent = 'Channel permission saved.';
      } catch (error) { $('message').textContent = error.message; }
    });
    $('metric-campaign').addEventListener('change', async () => {
      metricCampaignId = $('metric-campaign').value;
      try { const history = await api('/api/v1/campaigns/' + encodeURIComponent(metricCampaignId) + '/metrics'); renderMetricHistory(history.items); } catch (error) { $('message').textContent = error.message; }
    });
    $('metric-form').addEventListener('submit', async event => {
      event.preventDefault();
      const number = id => Number($(id).value || 0);
      const campaignId = $('metric-campaign').value;
      try {
        await api('/api/v1/campaigns/' + encodeURIComponent(campaignId) + '/metrics',{method:'POST',body:JSON.stringify({
          metricDate:$('metric-date').value,source:$('metric-source').value,impressions:number('metric-impressions'),clicks:number('metric-clicks'),
          reactions:number('metric-reactions'),comments:number('metric-comments'),leads:number('metric-leads'),conversions:number('metric-conversions'),
          spend:number('metric-spend'),revenue:number('metric-revenue'),currency:$('metric-currency').value,notes:$('metric-notes').value
        })});
        await loadWorkspace(); $('message').textContent = 'Performance metrics saved.';
      } catch (error) { $('message').textContent = error.message; }
    });
    $('content-form').addEventListener('submit', async event => {
      event.preventDefault();
      const facts = $('ai-facts').value.split('\n').map(x => x.trim()).filter(Boolean);
      try {
        await api('/api/v1/content/generate',{method:'POST',body:JSON.stringify({productName:$('ai-product').value,objective:$('ai-objective').value,platform:$('ai-platform').value,audience:$('ai-audience').value,language:$('ai-language').value,format:$('ai-format').value,facts})});
        await loadWorkspace(); $('message').textContent = 'AI draft generated and saved. Review all factual claims before use.';
      } catch (error) { $('message').textContent = error.message; }
    });
    $('research-form').addEventListener('submit', async event => {
      event.preventDefault();
      try {
        await api('/api/v1/research/communities',{method:'POST',body:JSON.stringify({platform:$('research-platform').value,communityName:$('research-name').value,sourceUrl:$('research-url').value,audienceSize:$('research-size').value===''?null:Number($('research-size').value),engagementRate:$('research-engagement').value===''?null:Number($('research-engagement').value),language:$('research-language').value,region:$('research-region').value,topics:$('research-topics').value.split(',').map(x=>x.trim()).filter(Boolean),notes:$('research-notes').value})});
        $('research-form').reset(); await loadWorkspace(); $('message').textContent = 'Research candidate saved and scored.';
      } catch (error) { $('message').textContent = error.message; }
    });
    $('campaigns').addEventListener('click', async event => {
      const button = event.target.closest('button[data-action]');
      if (!button) return;
      const action = button.dataset.action, id = button.dataset.id;
      try {
        if (action === 'edit') {
          const item = await api('/api/v1/campaigns/' + encodeURIComponent(id));
          editingCampaignId = id; $('campaign-title').value = item.title; $('objective').value = item.objective || '';
          $('platform').value = item.platform; $('channel-id').value = item.external_channel_id; $('content').value = item.content;
          $('campaign-form').querySelector('button[type=submit]').textContent = 'Update draft';
          $('campaign-form-card').scrollIntoView({behavior:'smooth'}); return;
        }
        if (action === 'submit') await api('/api/v1/campaigns/' + encodeURIComponent(id) + '/submit',{method:'POST',body:'{}'});
        else await api('/api/v1/campaigns/' + encodeURIComponent(id) + '/review',{method:'POST',body:JSON.stringify({decision:action === 'approve' ? 'approved' : 'rejected'})});
        await loadWorkspace(); $('message').textContent = 'Campaign workflow updated.';
      } catch (error) { $('message').textContent = error.message; }
    });
    $('refresh').addEventListener('click', async () => { try { await loadWorkspace(); $('message').textContent = 'Updated.'; } catch (error) { $('message').textContent = error.message; } });



