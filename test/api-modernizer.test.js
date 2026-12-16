import test from 'node:test';
import assert from 'node:assert/strict';
import { modernizeOpenApi, compareSpecs, validateOperationInput, generateOperationId, isUnsafeServerUrl, TRANSFORM_VERSION } from '../src/marketplace/api-modernizer.js';
import { openApiTools } from '../src/marketplace/buyer-mcp.js';

const oas3 = () => ({
  openapi: '3.0.1', info: { title: 'Pets', version: '1', description: 'Pet store', license: { name: 'MIT' } },
  servers: [{ url: 'https://api.example.com/v1' }, { url: 'http://insecure.example.com' }, { url: 'https://10.0.0.5/x' }],
  paths: {
    '/pets': {
      get: { summary: 'List', parameters: [{ name: 'cursor', in: 'query', schema: { type: 'string' } }, { name: 'limit', in: 'query', schema: { type: 'integer', maximum: 100 } }], responses: { 200: { description: 'ok' } } },
      post: { operationId: 'create pet!', requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/NewPet' } } } }, responses: { 201: { description: 'c' }, 429: { description: 'custom' } } }
    },
    '/pets/{id}': { get: { operationId: 'getPet', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }, { name: 'api_key', in: 'query', schema: { type: 'string' } }], responses: { 200: { description: 'ok' } } }, delete: { operationId: 'getPet', responses: { 204: { description: 'gone' } } } }
  },
  components: { schemas: { NewPet: { type: 'object', required: ['name'], properties: { name: { type: 'string' }, tag: { $ref: '#/components/schemas/Tag' } } }, Tag: { type: 'string', enum: ['a', 'b'] }, Orphan: { type: 'object' } } }
});

test('stable operation ids: generated, deduplicated and renames flagged as breaking review items', () => {
  const r = modernizeOpenApi(oas3());
  const ids = r.operationIds.map(i => i.operationId);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(r.transformedSpec.paths['/pets'].get.operationId, 'getPets');
  assert.equal(r.transformedSpec.paths['/pets'].post.operationId, 'postPets');
  assert.equal(r.transformedSpec.paths['/pets'].post['x-original-operation-id'], 'create pet!');
  assert.equal(r.transformedSpec.paths['/pets/{id}'].delete.operationId, 'deletePetsById');
  assert.ok(r.reviewRequired && r.reviewItems.some(i => i.code === 'operation_id_renamed' && i.severity === 'breaking'));
  assert.equal(generateOperationId('get', '/a-b/{x_id}'), 'getABByXId');
  assert.deepEqual(modernizeOpenApi(oas3()).operationIds, r.operationIds, 'deterministic');
});

test('source is never mutated; transformed differs measurably with provenance hashes', () => {
  const src = oas3(); const copy = JSON.stringify(src);
  const r = modernizeOpenApi(src, { sourceName: 'APIs.guru', licenseName: 'MIT', category: 'Developer tools' });
  assert.equal(JSON.stringify(src), copy);
  assert.notEqual(r.sourceSha256, r.transformedSha256);
  assert.equal(r.transformVersion, TRANSFORM_VERSION);
  assert.equal(r.provenance.sourceName, 'APIs.guru');
  assert.match(r.provenance.rightsNotice, /resale/);
  assert.ok(r.diff.prunedSchemas.includes('Orphan') && !r.transformedSpec.components.schemas.Orphan);
  assert.ok(r.changes.length >= 4);
});

test('unsafe servers are removed and flagged, safe ones kept', () => {
  const r = modernizeOpenApi(oas3());
  assert.deepEqual(r.transformedSpec.servers, [{ url: 'https://api.example.com/v1' }]);
  assert.equal(r.metrics.unsafeServersRemoved, 2);
  for (const bad of ['http://x.com', 'https://localhost/', 'https://127.0.0.1/', 'https://169.254.169.254/', 'https://[::1]/', 'https://u:p@x.com', 'https://192.168.1.1', 'https://172.16.0.1', 'https://svc.internal']) assert.ok(isUnsafeServerUrl(bad), bad);
  assert.equal(isUnsafeServerUrl('https://api.example.com/{v}'), null);
});

test('gateway errors documented only where upstream did not define them', () => {
  const r = modernizeOpenApi(oas3());
  const post = r.transformedSpec.paths['/pets'].post.responses;
  assert.equal(post['429'].description, 'custom');
  assert.equal(post['502'].$ref, '#/components/responses/GatewayUpstreamFailure');
  assert.ok(r.transformedSpec.components.schemas.GatewayError);
});

test('retry, cache and pagination are semantics-safe', () => {
  const r = modernizeOpenApi(oas3());
  const p = r.policies;
  assert.equal(p.getPets.retry.maxAttempts, 2);
  assert.equal(p.postPets.retry.maxAttempts, 1);
  assert.equal(p.deletePetsById.retry.maxAttempts, 1);
  assert.equal(p.getPets.cache.eligible, true);
  assert.equal(p.getPet.cache.eligible, false, 'sensitive api_key query param must not be cached');
  assert.equal(r.transformedSpec.paths['/pets'].get['x-ioapimarket-pagination'].style, 'cursor');
  assert.equal(r.transformedSpec.paths['/pets/{id}'].get['x-ioapimarket-pagination'], undefined);
  const idem = oas3(); idem.paths['/pets'].post.parameters = [{ name: 'Idempotency-Key', in: 'header', schema: { type: 'string' } }];
  assert.equal(modernizeOpenApi(idem).policies.create_pet_ ?? modernizeOpenApi(idem).policies.postPets.retry.maxAttempts, 2);
  assert.equal(p.getPets.metering.freeAndIncludedCallsCarryNoFee, true);
});

test('lone limit parameter is not claimed as pagination', () => {
  const d = oas3(); d.paths['/pets'].get.parameters = [{ name: 'limit', in: 'query', schema: { type: 'integer' } }];
  assert.equal(modernizeOpenApi(d).transformedSpec.paths['/pets'].get['x-ioapimarket-pagination'], undefined);
});

test('refs inlined so MCP tool schemas and request validation work', () => {
  const r = modernizeOpenApi(oas3());
  const body = r.transformedSpec.paths['/pets'].post.requestBody.content['application/json'].schema;
  assert.equal(body.properties.tag.enum.length, 2);
  const tools = openApiTools({ slug: 'pets', openapi_document: r.transformedSpec });
  const create = tools.find(t => t.name.includes('postPets'));
  assert.ok(create); assert.deepEqual(create.inputSchema.properties.body.required, ['name']);
  assert.equal(validateOperationInput(r.transformedSpec, 'postPets', {}).ok, false);
  assert.equal(validateOperationInput(r.transformedSpec, 'postPets', { body: { tag: 'a' } }).errors[0], 'Request body is missing required field name');
  assert.equal(validateOperationInput(r.transformedSpec, 'postPets', { body: { name: 'x' } }).ok, true);
  assert.equal(validateOperationInput(r.transformedSpec, 'getPet', { id: 'abc' }).ok, false);
  assert.equal(validateOperationInput(r.transformedSpec, 'getPets', { limit: 500 }).ok, false);
  assert.equal(validateOperationInput(r.transformedSpec, 'nope').ok, false);
});

test('recursive refs are bounded and flagged ambiguous', () => {
  const d = oas3(); d.components.schemas.Tree = { type: 'object', properties: { child: { $ref: '#/components/schemas/Tree' } } };
  d.paths['/tree'] = { post: { operationId: 'postTree', requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Tree' } } } }, responses: {} } };
  const r = modernizeOpenApi(d);
  assert.ok(r.reviewItems.some(i => i.code === 'unresolved_refs'));
  assert.ok(r.transformedSpec.components.schemas.Tree, 'referenced schema retained');
});

test('Swagger 2 conversion yields OpenAPI 3 with body, servers, security and refs', () => {
  const sw = { swagger: '2.0', info: { title: 'S', version: '1' }, host: 'api.example.org', basePath: '/v2', schemes: ['https'], consumes: ['application/json'], produces: ['application/json'],
    securityDefinitions: { k: { type: 'apiKey', name: 'X-Key', in: 'header' } }, security: [{ k: [] }],
    paths: { '/items/{id}': { put: { parameters: [{ name: 'id', in: 'path', required: true, type: 'string' }, { name: 'b', in: 'body', required: true, schema: { $ref: '#/definitions/Item' } }], responses: { 200: { description: 'ok', schema: { $ref: '#/definitions/Item' } } } } } },
    definitions: { Item: { type: 'object', required: ['n'], properties: { n: { type: 'string' } } } } };
  const r = modernizeOpenApi(sw);
  const t = r.transformedSpec;
  assert.equal(r.sourceFormat, 'swagger2'); assert.match(t.openapi, /^3\.0/);
  assert.equal(t.servers[0].url, 'https://api.example.org/v2');
  assert.equal(t.paths['/items/{id}'].put.requestBody.required, true);
  assert.equal(t.paths['/items/{id}'].put.parameters[0].schema.type, 'string');
  assert.equal(t.paths['/items/{id}'].put.responses['200'].content['application/json'].schema.$ref, '#/components/schemas/Item');
  assert.equal(t.components.securitySchemes.k.in, 'header');
  assert.equal(validateOperationInput(t, 'putItemsById', { id: '1', body: {} }).ok, false);
  assert.ok(r.sdk[0].authenticated);
});

test('secrets in source are redacted from transformed spec and never echoed in report', () => {
  const d = oas3(); d.info.description = 'key AKIAABCDEFGHIJKLMNOP and sk_live_abcdefghijklmnop1234';
  const r = modernizeOpenApi(d);
  const out = JSON.stringify(r.transformedSpec) + JSON.stringify(r.reviewItems) + JSON.stringify(r.changes) + r.docs.markdown;
  assert.ok(!out.includes('AKIAABCDEFGHIJKLMNOP') && !out.includes('sk_live_'));
  assert.ok(r.reviewItems.some(i => i.code === 'secrets_in_source_spec'));
  assert.ok(r.scores.security < modernizeOpenApi(oas3()).scores.security + 1 && r.scores.security <= 70);
});

test('scores are bounded, measurable and respond to quality', () => {
  const r = modernizeOpenApi(oas3(), { licenseName: 'MIT' });
  for (const k of ['quality', 'security', 'efficiency', 'overall']) assert.ok(r.scores[k] >= 0 && r.scores[k] <= 100);
  const bare = { openapi: '3.0.0', info: { title: 'x', version: '1' }, paths: { '/a': { post: { responses: {} } } } };
  assert.ok(modernizeOpenApi(bare).scores.quality < r.scores.quality);
  assert.ok(r.metrics.transformedBytes > 0 && r.metrics.sourceGzipBytes > 0);
  assert.ok(r.limitations.length > 0);
});

test('compatibility check flags breaking changes and allows additive ones', () => {
  const a = modernizeOpenApi(oas3()).transformedSpec;
  const additive = JSON.parse(JSON.stringify(a)); additive.paths['/new'] = { get: { operationId: 'getNew', responses: {} } };
  assert.equal(compareSpecs(a, additive).compatible, true);
  const broken = JSON.parse(JSON.stringify(a)); delete broken.paths['/pets'].post; broken.paths['/pets'].get.parameters.push({ name: 'must', in: 'query', required: true, schema: { type: 'string' } });
  const c = compareSpecs(a, broken);
  assert.equal(c.compatible, false); assert.equal(c.breaking.length, 2);
  const re = modernizeOpenApi(oas3(), { previousSpec: broken });
  assert.ok(re.reviewRequired && re.reviewItems.some(i => i.code === 'breaking_change'));
});

test('category features are advisory only and unsupported documents are rejected', () => {
  const r = modernizeOpenApi(oas3(), { category: 'Payments' });
  assert.ok(r.categoryFeatures.length && r.categoryFeatures.every(f => f.advisory));
  assert.throws(() => modernizeOpenApi({ asyncapi: '2.0.0', paths: {} }), /OpenAPI 3/);
  assert.throws(() => modernizeOpenApi({ openapi: '3.0.0' }), /paths/);
  assert.ok(modernizeOpenApi({ openapi: '3.0.0', info: {}, paths: {} }).reviewItems.some(i => i.code === 'no_operations'));
});

import { readFile } from 'node:fs/promises';
const server = await readFile(new URL('../src/server.js', import.meta.url), 'utf8');
const migration = await readFile(new URL('../sql/migrations/062_api_modernization_records.sql', import.meta.url), 'utf8');
test('catalog import persists modernization and gates approval on unresolved review', () => {
  assert.match(server, /JSON\.stringify\(modern\.transformedSpec\),req\.body\.upstreamAuthRef/);
  assert.match(server, /INSERT INTO marketplace_api_modernizations/);
  assert.match(server, /review_status IN \('pending','rejected'\)/);
  assert.match(server, /api-modernizations\/:id\/review/);
  assert.match(migration, /source_spec jsonb NOT NULL/);
  assert.match(migration, /transformed_spec jsonb NOT NULL/);
  assert.doesNotMatch(migration, /DROP |ALTER TABLE (?!marketplace_api_modernizations)/);
});
