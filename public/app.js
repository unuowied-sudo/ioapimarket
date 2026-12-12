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
      $('session-state').textContent = user.email + ' · ' + user.role;
      if (!['owner','admin'].includes(user.role)) $('channel-card').classList.add('hidden');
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
      $('logout').classList.add('hidden'); $('session-state').textContent = 'Not connected';
      $('password').value = '';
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
