import { test, expect } from '@playwright/test';

const detail = {
  id: '11111111-1111-4111-8111-111111111111', listing_id: '22222222-2222-4222-8222-222222222222', listing_name: 'Legacy Pay', listing_status: 'draft',
  transform_version: '1.0.0', source_format: 'swagger2', source_sha256: 'a'.repeat(64), transformed_sha256: 'b'.repeat(64),
  quality_score: 71, security_score: 55, efficiency_score: 62, review_required: true, review_status: 'pending',
  review_items: [{ code: 'operation_id_renamed', severity: 'breaking', detail: 'getItems -> getItemsList' }, { code: 'secrets_in_source_spec', severity: 'security', detail: '1 credential-like string' }],
  changes: [{ code: 'swagger2_to_openapi3', count: 1, detail: 'Converted Swagger 2.x' }], limitations: ['Retry metadata is unverified until a live health check.'],
  metrics: { operationCount: 4, retrySafeOperations: 3, cacheCandidates: 1, paginatedOperations: 1, sourceGzipBytes: 900, transformedGzipBytes: 870 },
  diff: { total: 2, truncated: false, summary: { added: 1, removed: 1 }, entries: [{ kind: 'added', path: '/openapi', after: '3.0.3' }, { kind: 'removed', path: '/swagger', before: '2.0' }] },
  audit: [{ action: 'marketplace.api_catalog_listing_imported', created_at: '2026-12-16T00:00:00Z' }]
};

test('Admin modernization review shows diff, scores, breaking items and submits an audited decision', async ({ page }) => {
  let reviewBody = null;
  await page.route('**/api/v1/admin/api-modernizations?**', route => route.fulfill({ json: { items: [{ ...detail, review_items: detail.review_items }], limit: 50, offset: 0 } }));
  await page.route('**/api/v1/admin/api-modernizations/*/review', async route => { reviewBody = route.request().postDataJSON(); await route.fulfill({ json: { id: detail.id, review_status: 'approved' } }); });
  await page.route(/\/api\/v1\/admin\/api-modernizations\/[0-9a-f-]{36}$/, route => route.fulfill({ json: detail }));
  await page.goto('/owner.html');
  await page.evaluate(() => { document.getElementById('workspace').classList.remove('hidden'); });
  await page.evaluate(() => window.loadModernizationQueue());
  await expect(page.locator('#modernization-queue')).toContainText('Legacy Pay');
  await page.getByRole('button', { name: 'Open review' }).click();
  const panel = page.locator('#modernization-detail');
  await expect(panel).toContainText('operation_id_renamed');
  await expect(panel).toContainText('breaking');
  await expect(panel).toContainText('/openapi');
  await expect(panel).toContainText('71/100');
  await panel.screenshot({ path: 'test-results/modernization-review.png' });
  page.once('dialog', d => d.accept());
  await panel.locator('#modernization-note').fill('Reviewed renamed operation ids with the Seller.');
  await panel.getByRole('button', { name: 'Approve' }).click();
  await expect.poll(() => reviewBody).toEqual({ decision: 'approved', note: 'Reviewed renamed operation ids with the Seller.' });
});

test('a note shorter than 10 characters cannot be submitted', async ({ page }) => {
  await page.route('**/api/v1/admin/api-modernizations?**', route => route.fulfill({ json: { items: [detail] } }));
  await page.route(/\/api\/v1\/admin\/api-modernizations\/[0-9a-f-]{36}$/, route => route.fulfill({ json: detail }));
  await page.goto('/owner.html');
  await page.evaluate(() => { document.getElementById('workspace').classList.remove('hidden'); });
  await page.evaluate(() => window.loadModernizationQueue());
  await page.getByRole('button', { name: 'Open review' }).click();
  await page.locator('#modernization-note').fill('short');
  await expect(page.locator('#modernization-note')).toHaveJSProperty('validity.valid', false);
});
