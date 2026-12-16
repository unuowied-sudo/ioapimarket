import test from 'node:test';
import assert from 'node:assert/strict';
import { modernizeOpenApi } from '../src/marketplace/api-modernizer.js';
import { openApiTools, callOpenApiTool, effectiveAttempts, cacheTtlSeconds } from '../src/marketplace/buyer-mcp.js';

process.env.MARKETPLACE_UPSTREAM_ALLOWED_HOSTS = 'api.example.com';
const source = {
  openapi: '3.0.3', info: { title: 'Rates', version: '1', description: 'Rates API' }, servers: [{ url: 'https://api.example.com/v1' }],
  paths: {
    '/rates': { get: { operationId: 'listRates', responses: { 200: { description: 'ok' } } } },
    '/orders': { post: { operationId: 'createOrder', parameters: [{ name: 'Idempotency-Key', in: 'header', schema: { type: 'string' } }], requestBody: { content: { 'application/json': { schema: { type: 'object' } } } }, responses: { 201: { description: 'c' } } } },
    '/payments': { post: { operationId: 'createPayment', requestBody: { content: { 'application/json': { schema: { type: 'object' } } } }, responses: { 201: { description: 'c' } } } }
  }
};
const listing = (extra = {}, tweak = d => d) => {
  const modern = modernizeOpenApi(source, { timeoutMs: 20000 });
  return { id: 'L1', slug: 'rates', base_url: 'https://api.example.com/v1', timeout_ms: 20000, openapi_document: tweak(modern.transformedSpec), ...extra };
};
const toolOf = (l, id) => openApiTools(l).find(t => t.operationId === id);
const harness = (script) => {
  const log = [];
  let i = 0;
  const createFetch = async () => ({ fetch: async (url, init) => { log.push({ url: String(url), method: init.method, headers: Object.fromEntries(init.headers) }); const step = script[Math.min(i++, script.length - 1)]; if (step instanceof Error) throw step; return step(); }, close: async () => {} });
  let clock = 0; const sleeps = [];
  return { log, opts: { createFetch, sleep: async ms => { sleeps.push(ms); clock += ms; }, now: () => clock, cache: new Map() }, sleeps };
};
const ok = (body = { ok: true }, type = 'application/json') => () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': type } });
const status = code => () => new Response('{}', { status: code, headers: { 'content-type': 'application/json' } });
const netError = code => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(code), { code }) });

test('modernizer policy drives the runtime: tools carry operationId and the policy is found', () => {
  const l = listing();
  const t = toolOf(l, 'listRates');
  assert.ok(t, 'operationId is exposed on the tool');
  assert.equal(effectiveAttempts(l.openapi_document['x-ioapimarket-policies'].listRates, t, {}), 2);
});

test('safe GET is retried on 503 and network resets with backoff, then returns the success', async () => {
  const l = listing(), t = toolOf(l, 'listRates');
  const h = harness([status(503), netError('ECONNRESET'), ok({ rate: 1 })]);
  // maxAttempts from the modernizer is 2; raise to 3 to exercise both failure kinds.
  l.openapi_document['x-ioapimarket-policies'].listRates.retry.maxAttempts = 3;
  const r = await callOpenApiTool(l, t, {}, h.opts);
  assert.equal(r.isError, false);
  assert.equal(r.structuredContent.rate, 1);
  assert.equal(h.log.length, 3);
  assert.equal(r._meta.ioapimarket.attempts, 3);
  assert.deepEqual(h.sleeps, [250, 500]);
});

test('retries are bounded: persistent 503 stops at maxAttempts and surfaces as an error result', async () => {
  const l = listing(), t = toolOf(l, 'listRates');
  const h = harness([status(503)]);
  const r = await callOpenApiTool(l, t, {}, h.opts);
  assert.equal(h.log.length, 2);
  assert.equal(r.isError, true);
});

test('non-idempotent POST without Idempotency-Key is never retried, even on 503 or network reset', async () => {
  const l = listing(), t = toolOf(l, 'createPayment');
  const h = harness([status(503), ok()]);
  const r = await callOpenApiTool(l, t, { body: { amount: 1 } }, h.opts);
  assert.equal(h.log.length, 1, 'one upstream request only');
  assert.equal(r.isError, true);
  const h2 = harness([netError('ECONNRESET'), ok()]);
  await assert.rejects(callOpenApiTool(l, t, { body: {} }, h2.opts));
  assert.equal(h2.log.length, 1);
});

test('POST with a caller-supplied Idempotency-Key is retried and sends the same key every attempt', async () => {
  const l = listing(), t = toolOf(l, 'createOrder');
  const h = harness([status(502), ok({ id: 'o1' })]);
  const r = await callOpenApiTool(l, t, { 'Idempotency-Key': 'k-1', body: { sku: 'x' } }, h.opts);
  assert.equal(h.log.length, 2);
  assert.ok(h.log.every(c => c.headers['idempotency-key'] === 'k-1'));
  assert.equal(r.structuredContent.id, 'o1');
  const h2 = harness([status(502), ok()]);
  await callOpenApiTool(l, t, { body: {} }, h2.opts);
  assert.equal(h2.log.length, 1, 'no key supplied, so no retry');
});

test('4xx and redirect errors are not retried', async () => {
  const l = listing(), t = toolOf(l, 'listRates');
  const h = harness([status(429), ok()]);
  assert.equal((await callOpenApiTool(l, t, {}, h.opts)).isError, true);
  assert.equal(h.log.length, 1);
  const h2 = harness([Object.assign(new TypeError('fetch failed'), { cause: new Error('unexpected redirect') }), ok()]);
  await assert.rejects(callOpenApiTool(l, t, {}, h2.opts));
  assert.equal(h2.log.length, 1);
});

test('the total timeout budget bounds retries: no sleep beyond the remaining time', async () => {
  const l = listing({ timeout_ms: 1000 }), t = toolOf(l, 'listRates');
  l.openapi_document['x-ioapimarket-policies'].listRates.retry.backoffMs = 5000;
  const h = harness([status(503), ok()]);
  const r = await callOpenApiTool(l, t, {}, h.opts);
  assert.equal(h.log.length, 1);
  assert.deepEqual(h.sleeps, []);
  assert.equal(r.isError, true);
});

test('legacy listings without modernizer policy keep single-attempt behaviour and no cache', async () => {
  const l = listing({}, d => { delete d['x-ioapimarket-policies']; return d; }), t = toolOf(l, 'listRates');
  const h = harness([status(503), ok()]);
  await callOpenApiTool(l, t, {}, h.opts);
  assert.equal(h.log.length, 1);
});

test('caching: off by default, seller opt-in TTL serves from cache, authenticated and non-GET never cached', async () => {
  const l = listing(), t = toolOf(l, 'listRates');
  const h = harness([ok({ n: 1 }), ok({ n: 2 })]);
  await callOpenApiTool(l, t, {}, h.opts); await callOpenApiTool(l, t, {}, h.opts);
  assert.equal(h.log.length, 2, 'defaultTtlSeconds is 0 so nothing is cached without opt-in');

  l.openapi_document['x-ioapimarket-policies'].listRates.cache.ttlSeconds = 60;
  const c = harness([ok({ n: 1 }), ok({ n: 2 })]);
  const first = await callOpenApiTool(l, t, {}, c.opts);
  const second = await callOpenApiTool(l, t, {}, c.opts);
  assert.equal(c.log.length, 1);
  assert.equal(second.structuredContent.n, 1);
  assert.equal(second._meta.ioapimarket.cache, 'hit');
  assert.equal(first._meta.ioapimarket.cache, 'miss');

  const auth = listing({ upstream_auth_ref: 'MCP_SECRET_X' });
  auth.openapi_document['x-ioapimarket-policies'].listRates.cache.ttlSeconds = 60;
  assert.equal(cacheTtlSeconds(auth.openapi_document['x-ioapimarket-policies'].listRates, t, auth), 0);
  const post = toolOf(l, 'createPayment');
  assert.equal(cacheTtlSeconds({ cache: { eligible: true, ttlSeconds: 60 } }, post, l), 0);
  assert.equal(cacheTtlSeconds({ cache: { eligible: true, ttlSeconds: 99999 } }, t, l), 300, 'TTL is capped');
});

test('cache entries expire and error responses are never cached', async () => {
  const l = listing(), t = toolOf(l, 'listRates');
  l.openapi_document['x-ioapimarket-policies'].listRates.cache.ttlSeconds = 10;
  l.openapi_document['x-ioapimarket-policies'].listRates.retry.maxAttempts = 1;
  const h = harness([status(500), ok({ n: 2 }), ok({ n: 3 })]);
  await callOpenApiTool(l, t, {}, h.opts);
  await callOpenApiTool(l, t, {}, h.opts);
  assert.equal(h.log.length, 2, 'a 500 was not cached');
  await callOpenApiTool(l, t, {}, h.opts);
  assert.equal(h.log.length, 2, 'the 200 is cached');
  h.opts.now = () => 11000;
  await callOpenApiTool(l, t, {}, h.opts);
  assert.equal(h.log.length, 3, 'expired entry refetches');
});

test('response bounds: oversized declared/streamed bodies fail and non-text media is omitted', async () => {
  const l = listing(), t = toolOf(l, 'listRates');
  const declared = harness([() => new Response('{}', { headers: { 'content-type': 'application/json', 'content-length': String(2 * 1024 * 1024) } })]);
  await assert.rejects(callOpenApiTool(l, t, {}, declared.opts), /1 MB/);
  const streamed = harness([() => new Response(new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(256 * 1024)); } }), { headers: { 'content-type': 'application/json' } })]);
  await assert.rejects(callOpenApiTool(l, t, {}, streamed.opts), /1 MB/);
  const binary = harness([() => new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'application/octet-stream' } })]);
  const r = await callOpenApiTool(l, t, {}, binary.opts);
  assert.match(r.content[0].text, /non-text response/);
  assert.equal(r.structuredContent, undefined);
});

test('observability hook receives redacted-by-construction events without headers or secrets', async () => {
  const l = listing(), t = toolOf(l, 'listRates');
  const events = [];
  const h = harness([status(503), ok()]);
  await callOpenApiTool(l, t, {}, { ...h.opts, observe: e => events.push(e) });
  assert.deepEqual(events.map(e => e.event), ['openapi.retry', 'openapi.call']);
  assert.ok(events.every(e => e.operationId === 'listRates' && !JSON.stringify(e).toLowerCase().includes('authorization')));
});
