import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { readFile } from 'node:fs/promises';
import { importOpenApiSpecUrl, modernizationPreview } from '../src/marketplace/api-catalog-import.js';
import { modernizeOpenApi, diffSpecs } from '../src/marketplace/api-modernizer.js';

const server = await readFile(new URL('../src/server.js', import.meta.url), 'utf8');
const ownerHtml = await readFile(new URL('../public/owner.html', import.meta.url), 'utf8');
const reviewUi = await readFile(new URL('../public/modernization-review.js', import.meta.url), 'utf8');

const swagger = () => ({
  swagger: '2.0', info: { title: 'Legacy Pay ' + randomUUID(), version: '2', description: 'Legacy', license: { name: 'MIT', url: 'https://example.com/mit' } },
  host: 'api.example.com', basePath: '/v2', schemes: ['https'],
  paths: { '/items': { get: { parameters: [{ name: 'api_key', in: 'query', type: 'string' }, { name: 'cursor', in: 'query', type: 'string' }], responses: { 200: { description: 'ok' } } } } }
});

test('diffSpecs reports structural source-to-transformed differences, bounded and without full value echo', () => {
  const src = swagger();
  const modern = modernizeOpenApi(src, {});
  const d = diffSpecs(src, modern.transformedSpec);
  assert.ok(d.total > 0 && d.summary.added > 0);
  assert.ok(d.entries.some(e => e.path === '/openapi' && e.kind === 'added'));
  assert.ok(d.entries.some(e => e.path === '/swagger' && e.kind === 'removed'));
  const huge = diffSpecs({ a: 'x'.repeat(5000) }, { a: 'y'.repeat(5000) });
  assert.ok(huge.entries[0].before.length <= 120);
  const many = diffSpecs({}, Object.fromEntries(Array.from({ length: 1000 }, (_, i) => ['k' + i, i])), { maxEntries: 50 });
  assert.equal(many.entries.length, 50); assert.equal(many.total, 1000); assert.equal(many.truncated, true);
  assert.equal(diffSpecs(src, src).total, 0);
});

test('direct URL import is wired to the modernizer and Admin review UI/API exist', () => {
  assert.match(server, /api-modernizations\/:id',async/);
  assert.match(server, /diffSpecs\(source_spec,transformed_spec\)/);
  assert.match(ownerHtml, /id="modernization-queue"/);
  assert.match(ownerHtml, /modernization-review\.js/);
  assert.match(reviewUi, /\/api\/v1\/admin\/api-modernizations\//);
  assert.match(reviewUi, /window\.confirm/);
});

const databaseUrl = process.env.TEST_DATABASE_URL;
test('import-url stores a modernization preview, is idempotent, and rejects a spec that cannot be modernized', { skip: !databaseUrl }, async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
  try {
    const doc = swagger();
    const url = 'https://api.apis.guru/v2/specs/example.com/' + randomUUID() + '/swagger.json';
    const first = await importOpenApiSpecUrl(pool, null, { specUrl: url, providerName: 'Example', category: 'payments' }, { fetchSpec: async () => doc });
    assert.equal(first.status, 'discovered');
    assert.equal(first.modernization.sourceFormat, 'swagger2');
    assert.ok(first.modernization.scores.security <= 100);
    assert.ok(first.modernization.changes.some(c => c.code === 'swagger2_to_openapi3'));
    const row = (await pool.query("SELECT raw_metadata,status FROM marketplace_api_catalog_entries WHERE id=$1", [first.catalogEntryId])).rows[0];
    assert.equal(row.raw_metadata.modernizationPreview.transformVersion, first.modernization.transformVersion);
    assert.equal(row.raw_metadata.modernizationPreview.sourceSha256, first.modernization.sourceSha256);
    assert.equal(row.status, 'discovered', 'import never auto-publishes or claims');
    const again = await importOpenApiSpecUrl(pool, null, { specUrl: url, providerName: 'Example' }, { fetchSpec: async () => doc });
    assert.equal(again.catalogEntryId, first.catalogEntryId);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM marketplace_api_catalog_entries WHERE spec_url=$1", [url])).rows[0].n, 1);
    await assert.rejects(importOpenApiSpecUrl(pool, null, { specUrl: url + '2' }, { fetchSpec: async () => ({ openapi: '3.0.0', paths: [] }) }));
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM marketplace_api_catalog_entries WHERE spec_url=$1", [url + '2'])).rows[0].n, 0, 'nothing stored for a rejected spec');
    assert.deepEqual(Object.keys(modernizationPreview(modernizeOpenApi(doc, {}))).sort(), ['changes', 'limitations', 'metrics', 'reviewItems', 'reviewRequired', 'scores', 'sourceFormat', 'sourceSha256', 'transformVersion', 'transformedSha256']);
  } finally { await pool.end(); }
});
