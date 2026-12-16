// Admin review of API modernization records: source vs transformed diff, scores, breaking
// changes, limitations, approve/reject with an audited note. Loaded after owner.js.
(() => {
  const $ = id => document.getElementById(id);
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const target = $('modernization-queue'), detail = $('modernization-detail');
  if (!target) return;
  const authHeaders = () => {
    // owner.js keeps its bearer token in module scope; reuse the shared fetch wrapper via a hook.
    return window.__ioapiAuthHeaders ? window.__ioapiAuthHeaders() : {};
  };
  async function call(path, opts = {}) {
    const r = await fetch(path, { ...opts, headers: { 'Content-Type': 'application/json', ...authHeaders(), ...(opts.headers || {}) } });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'Request failed');
    return d;
  }
  const note = m => { const n = $('notice'); if (n) { n.textContent = m; n.style.display = 'block'; } };
  const scoreBar = (label, value) => '<div><span class="muted small">' + esc(label) + '</span> <b>' + Number(value) + '/100</b></div>';

  async function loadQueue() {
    const status = $('modernization-status').value;
    const data = await call('/api/v1/admin/api-modernizations?status=' + encodeURIComponent(status));
    target.innerHTML = data.items.length ? data.items.map(x =>
      '<article class="item"><div class="row"><b>' + esc(x.listing_name) + '</b><span class="pill">' + esc(x.review_status) + '</span></div>' +
      '<p class="muted small">Transform ' + esc(x.transform_version) + ' · ' + esc(x.source_format) + ' · ' + (x.review_items || []).length + ' review items</p>' +
      '<div class="row">' + scoreBar('Quality', x.quality_score) + scoreBar('Security', x.security_score) + scoreBar('Efficiency', x.efficiency_score) + '</div>' +
      '<button type="button" class="secondary" data-mod-open="' + esc(x.id) + '">Open review</button></article>').join('')
      : '<p class="muted small">No modernization records with this status.</p>';
    detail.innerHTML = '';
  }

  async function openDetail(id) {
    const d = await call('/api/v1/admin/api-modernizations/' + encodeURIComponent(id));
    const items = (d.review_items || []).map(i => '<li><span class="pill">' + esc(i.severity) + '</span> <b>' + esc(i.code) + '</b> ' + esc(i.detail) + '</li>').join('') || '<li class="muted">No breaking or ambiguous items.</li>';
    const limits = (d.limitations || []).map(l => '<li>' + esc(l) + '</li>').join('') || '<li class="muted">None recorded.</li>';
    const changes = (d.changes || []).map(c => '<li><b>' + esc(c.code) + '</b> × ' + Number(c.count) + ' — ' + esc(c.detail) + '</li>').join('');
    const diffRows = (d.diff?.entries || []).map(e => '<tr><td>' + esc(e.kind) + '</td><td><code>' + esc(e.path) + '</code></td><td>' + esc(e.before ?? '') + '</td><td>' + esc(e.after ?? '') + '</td></tr>').join('');
    const audit = (d.audit || []).map(a => '<li>' + esc(a.created_at) + ' · ' + esc(a.action) + '</li>').join('') || '<li class="muted">No audit events.</li>';
    const m = d.metrics || {};
    const pending = d.review_status === 'pending';
    detail.innerHTML = '<div class="card"><h3>' + esc(d.listing_name) + ' <span class="pill">' + esc(d.review_status) + '</span></h3>' +
      '<p class="muted small">Source SHA-256 ' + esc(String(d.source_sha256).slice(0, 16)) + '… → transformed ' + esc(String(d.transformed_sha256).slice(0, 16)) + '…; listing status ' + esc(d.listing_status) + '. The listing is not publishable while this review is pending or rejected.</p>' +
      '<div class="row">' + scoreBar('Quality', d.quality_score) + scoreBar('Security', d.security_score) + scoreBar('Efficiency', d.efficiency_score) + '</div>' +
      '<p class="small">Operations ' + Number(m.operationCount || 0) + ' · retry-safe ' + Number(m.retrySafeOperations || 0) + ' · cache candidates ' + Number(m.cacheCandidates || 0) + ' · paginated ' + Number(m.paginatedOperations || 0) + ' · gzip ' + Number(m.sourceGzipBytes || 0) + ' → ' + Number(m.transformedGzipBytes || 0) + ' bytes</p>' +
      '<h4>Breaking / ambiguous items</h4><ul>' + items + '</ul><h4>Applied transformations</h4><ul>' + changes + '</ul><h4>Limitations</h4><ul>' + limits + '</ul>' +
      '<h4>Source vs transformed (' + Number(d.diff?.total || 0) + ' differences' + (d.diff?.truncated ? ', truncated' : '') + ')</h4>' +
      '<div style="max-height:320px;overflow:auto"><table class="small"><thead><tr><th>Kind</th><th>Path</th><th>Source</th><th>Transformed</th></tr></thead><tbody>' + diffRows + '</tbody></table></div>' +
      '<h4>Audit trail</h4><ul class="small">' + audit + '</ul>' +
      (pending ? '<form id="modernization-review-form" class="form" data-id="' + esc(d.id) + '"><div class="wide"><label>Review note (min 10 characters)</label><textarea id="modernization-note" required minlength="10" maxlength="2000"></textarea></div><div class="wide row"><button type="submit" data-decision="approved">Approve</button> <button type="submit" class="secondary" data-decision="rejected">Reject</button></div></form>' : '<p class="small">Reviewed: ' + esc(d.review_note || '') + '</p>') + '</div>';
  }

  target.addEventListener('click', e => { const b = e.target.closest('[data-mod-open]'); if (b) openDetail(b.dataset.modOpen).catch(err => note(err.message)); });
  detail.addEventListener('submit', async e => {
    e.preventDefault();
    const form = e.target.closest('#modernization-review-form'); if (!form) return;
    const decision = e.submitter?.dataset.decision; if (!decision) return;
    if (!window.confirm((decision === 'approved' ? 'Approve' : 'Reject') + ' this modernization? The decision is audited and cannot be changed.')) return;
    for (const b of form.querySelectorAll('button')) b.disabled = true;
    try {
      await call('/api/v1/admin/api-modernizations/' + encodeURIComponent(form.dataset.id) + '/review', { method: 'POST', body: JSON.stringify({ decision, note: $('modernization-note').value }) });
      note('Modernization ' + decision + '.'); await loadQueue();
    } catch (err) { note(err.message); for (const b of form.querySelectorAll('button')) b.disabled = false; }
  });
  $('modernization-status').addEventListener('change', () => loadQueue().catch(err => note(err.message)));
  window.loadModernizationQueue = () => loadQueue().catch(err => note(err.message));
})();
