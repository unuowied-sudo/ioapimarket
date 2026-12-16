import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchCatalogOpenApiSpec } from '../src/marketplace/api-catalog-import.js';
import { createPinnedFetch, validateRemoteEndpoint } from '../src/mcp/policy.js';

const spec = { openapi: '3.0.3', info: { title: 'T', version: '1' }, paths: { '/a': { get: { responses: { 200: { description: 'ok' } } } } } };
const fakeFactory = (respond, seen = []) => async (url, allow) => { seen.push({ url, allow }); return { fetch: async (u, init) => respond(u, init), close: async () => {} }; };
const jsonResponse = (body, { status = 200, type = 'application/json', headers = {} } = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': type, ...headers } });

test('allowlist bypass attempts are rejected before any network call', async () => {
  const seen = [];
  const create = fakeFactory(() => jsonResponse(spec), seen);
  const bad = [
    'http://api.apis.guru/spec.json',                    // downgrade
    'https://api.apis.guru.evil.example/spec.json',      // suffix confusion
    'https://evil.example/api.apis.guru/spec.json',      // allowed host only in path
    'https://api.apis.guru@evil.example/spec.json',      // userinfo trick
    'https://evil.example@api.apis.guru/spec.json',      // userinfo on allowed host
    'https://api.apis.guru:8443/spec.json',              // non-default port
    'https://api.apis.guru./spec.json',                  // trailing-dot FQDN
    'https://API.APIS.GURU.evil.example/spec.json',
    'https://api.apis.guru/spec.json?token=abc',         // query-embedded credential
    'https://127.0.0.1/spec.json', 'https://[::1]/spec.json', 'https://169.254.169.254/latest/meta-data',
    'https://localhost/spec.json', 'ftp://api.apis.guru/spec.json', 'file:///etc/passwd', 'javascript:alert(1)'
  ];
  for (const url of bad) await assert.rejects(fetchCatalogOpenApiSpec(url, { createFetch: create }), undefined, url);
  assert.equal(seen.length, 0, 'no outbound client may be created for a rejected URL');
  const ok = await fetchCatalogOpenApiSpec('https://API.APIS.GURU/spec.json', { createFetch: create });
  assert.equal(ok.openapi, '3.0.3');
  assert.equal(seen.length, 1);
});

test('redirect responses are refused instead of followed', async () => {
  const create = fakeFactory(() => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/' } }));
  await assert.rejects(fetchCatalogOpenApiSpec('https://api.apis.guru/s.json', { createFetch: create }), /redirect/);
});

test('pinned fetch always sets redirect:error and rejects cross-origin requests', async () => {
  const calls = [];
  const resolver = async () => [{ address: '93.184.216.34', family: 4 }];
  const client = await createPinnedFetch('https://api.example.com/v1', 'api.example.com', { resolver, fetchImpl: async (u, init) => { calls.push(init); return new Response('{}'); } });
  await client.fetch('https://api.example.com/v1/x');
  assert.equal(calls[0].redirect, 'error');
  assert.throws(() => client.fetch('https://evil.example/v1/x'), /escaped the pinned endpoint/);
  assert.throws(() => client.fetch('https://api.example.com.evil.example/x'), /escaped/);
  assert.throws(() => client.fetch('http://api.example.com/v1/x'), /escaped/);
  await client.close();
});

test('DNS rebinding: any private answer fails closed and the validated answer is resolved exactly once', async () => {
  for (const private_ of ['127.0.0.1', '10.0.0.5', '169.254.169.254', '192.168.1.1', '100.64.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1']) {
    const resolver = async () => [{ address: '93.184.216.34', family: 4 }, { address: private_, family: private_.includes(':') ? 6 : 4 }];
    await assert.rejects(createPinnedFetch('https://rebind.example.com', 'rebind.example.com', { resolver }), /private or reserved/, private_);
  }
  let resolutions = 0;
  const resolver = async () => { resolutions++; return resolutions === 1 ? [{ address: '93.184.216.34', family: 4 }] : [{ address: '127.0.0.1', family: 4 }]; };
  const client = await createPinnedFetch('https://rebind.example.com', 'rebind.example.com', { resolver, fetchImpl: async () => new Response('{}') });
  await client.fetch('https://rebind.example.com/a'); await client.fetch('https://rebind.example.com/b');
  assert.equal(resolutions, 1, 'later requests must reuse the pinned answer, never re-resolve');
  await client.close();
});

test('endpoint validation rejects credential, fragment, IPv4-mapped and non-allowlisted hosts', () => {
  const allow = 'api.example.com,203.0.113.9';
  for (const url of ['https://u:p@api.example.com/', 'https://api.example.com/#x', 'https://api.example.com.evil/', 'https://sub.api.example.com/', 'http://api.example.com/', 'https://[::ffff:7f00:1]/', 'https://203.0.113.9/'])
    assert.equal(validateRemoteEndpoint(url, allow + ',[::ffff:7f00:1]').ok, false, url);
  assert.equal(validateRemoteEndpoint('https://API.example.com/v1', allow).ok, true);
});

test('content-type and size bounds on imported specifications', async () => {
  const run = (response) => fetchCatalogOpenApiSpec('https://api.apis.guru/s.json', { createFetch: fakeFactory(() => response) });
  await assert.rejects(run(jsonResponse('<html></html>', { type: 'text/html' })), /content type/);
  await assert.rejects(run(jsonResponse('x', { type: 'image/png' })), /content type/);
  await assert.rejects(run(jsonResponse('{}', { type: '' })), /content type/);
  await assert.rejects(run(jsonResponse(spec, { headers: { 'content-length': String(3 * 1024 * 1024) } })), /2 MB/);
  // Chunked body with no content-length must be cut off mid-stream.
  const big = new Response(new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(512 * 1024)); } }), { headers: { 'content-type': 'application/json' } });
  await assert.rejects(run(big), /2 MB/);
  await assert.rejects(run(jsonResponse('not json')), /Only JSON/);
  await assert.rejects(run(jsonResponse({ hello: 'world' })), /not a supported/);
  await assert.rejects(run(jsonResponse({ openapi: '3.0.0', info: {}, paths: Object.fromEntries(Array.from({ length: 2001 }, (_, i) => ['/p' + i, {}])) })), /too many/);
  assert.equal((await run(jsonResponse(spec, { type: 'text/plain; charset=utf-8' }))).info.title, 'T'); // raw.githubusercontent.com serves text/plain
  assert.equal((await run(jsonResponse(spec, { type: 'application/vnd.oai.openapi+json' }))).info.title, 'T');
});

test('upstream failures stay failures', async () => {
  const run = status => fetchCatalogOpenApiSpec('https://api.apis.guru/s.json', { createFetch: fakeFactory(() => jsonResponse({}, { status })) });
  await assert.rejects(run(404), /HTTP 404/);
  await assert.rejects(run(500), /HTTP 500/);
  await assert.rejects(fetchCatalogOpenApiSpec('https://api.apis.guru/s.json', { createFetch: async () => { throw new Error('Endpoint resolves to a private or reserved network address'); } }), /private/);
});
