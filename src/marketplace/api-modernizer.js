import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';

// Deterministic, side-effect-free modernization of an imported OpenAPI 3.x / Swagger 2.x document.
// It never changes upstream semantics: every change is recorded in `changes`, and anything that
// renames or removes upstream-visible identity is recorded in `reviewItems` (requires Admin review).
export const TRANSFORM_VERSION = '1.0.0';
const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch'];
const SAFE_RETRY = new Set(['get', 'head', 'options']);
const MAX_INLINE_DEPTH = 6;
const SECRET_PATTERNS = [
  [/AKIA[0-9A-Z]{16}/, 'aws_access_key'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private_key'],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}\b/, 'github_token'],
  [/\bsk_(live|test)_[A-Za-z0-9]{16,}\b/, 'stripe_secret_key'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}\b/, 'slack_token'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/, 'jwt']
];
const SENSITIVE_PARAM = /^(authorization|api[-_]?key|apikey|access[-_]?token|token|secret|password|session|cookie|signature|sig)$/i;
const PAGINATION_NAMES = {
  cursor: ['cursor', 'next_cursor', 'page_token', 'pagetoken', 'next_page_token', 'after', 'starting_after'],
  page: ['page', 'page_number', 'pagenumber'],
  offset: ['offset', 'skip'],
  size: ['limit', 'per_page', 'perpage', 'page_size', 'pagesize', 'count', 'maxresults', 'max_results', 'top']
};
const CATEGORY_FEATURES = [
  [/payment|fintech|banking|financial|billing/i, { id: 'idempotency_required', advice: 'Mutating POST operations should declare an Idempotency-Key; the gateway never retries them without one.' }],
  [/location|geo|map|weather/i, { id: 'cache_candidates', advice: 'Read-only lookups are marked cache candidates; Seller must confirm freshness before TTLs are enabled.' }],
  [/machine learning|\bai\b|nlp|vision|speech|text/i, { id: 'long_timeout', advice: 'Inference endpoints often exceed default timeouts; a bounded timeout is recommended and subject to Seller confirmation.' }],
  [/messaging|email|sms|communication|notification/i, { id: 'no_auto_retry', advice: 'Send operations are never auto-retried to avoid duplicate messages.' }],
  [/media|image|video|file|storage/i, { id: 'payload_bounds', advice: 'Large binary payloads are bounded by the gateway response size limit.' }]
];

const clone = value => JSON.parse(JSON.stringify(value));
const isObject = value => value && typeof value === 'object' && !Array.isArray(value);
export function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
  return JSON.stringify(value);
}
export const sha256 = value => createHash('sha256').update(typeof value === 'string' ? value : canonicalJson(value)).digest('hex');

function pointerGet(root, ref) {
  if (typeof ref !== 'string' || !ref.startsWith('#/')) return undefined;
  let node = root;
  for (const part of ref.slice(2).split('/')) {
    node = isObject(node) || Array.isArray(node) ? node[part.replace(/~1/g, '/').replace(/~0/g, '~')] : undefined;
    if (node === undefined) return undefined;
  }
  return node;
}

// ---- Swagger 2.x -> OpenAPI 3.0 ---------------------------------------------------------------
function rewriteRefs(node) {
  if (Array.isArray(node)) return node.forEach(rewriteRefs);
  if (!isObject(node)) return;
  if (typeof node.$ref === 'string') {
    node.$ref = node.$ref
      .replace('#/definitions/', '#/components/schemas/')
      .replace('#/parameters/', '#/components/parameters/')
      .replace('#/responses/', '#/components/responses/');
  }
  for (const value of Object.values(node)) rewriteRefs(value);
}
function convertParameter(parameter, consumes) {
  if (!isObject(parameter) || parameter.$ref) return { parameter };
  if (parameter.in === 'body') {
    return { body: { required: parameter.required === true, ...(parameter.description ? { description: parameter.description } : {}), content: Object.fromEntries((consumes.length ? consumes : ['application/json']).map(type => [type, { schema: parameter.schema || {} }])) } };
  }
  if (parameter.in === 'formData') return { form: parameter };
  const { name, in: where, description, required, ...rest } = parameter;
  const schema = {};
  for (const key of ['type', 'format', 'items', 'enum', 'default', 'minimum', 'maximum', 'minLength', 'maxLength', 'pattern', 'minItems', 'maxItems', 'uniqueItems']) if (rest[key] !== undefined) schema[key] = rest[key];
  const out = { name, in: where, schema };
  if (description) out.description = description;
  if (required || where === 'path') out.required = true;
  if (rest.collectionFormat === 'multi') { out.style = 'form'; out.explode = true; }
  return { parameter: out };
}
export function swagger2ToOpenApi3(doc) {
  const source = clone(doc);
  const out = { openapi: '3.0.3', info: source.info || { title: 'Untitled', version: '0' }, paths: {} };
  if (source.host) {
    const schemes = Array.isArray(source.schemes) && source.schemes.length ? source.schemes : ['https'];
    out.servers = schemes.map(scheme => ({ url: scheme + '://' + source.host + (source.basePath && source.basePath !== '/' ? source.basePath : '') }));
  }
  if (source.tags) out.tags = source.tags;
  if (source.externalDocs) out.externalDocs = source.externalDocs;
  const components = {};
  if (source.definitions) components.schemas = source.definitions;
  if (source.responses) components.responses = source.responses;
  if (source.parameters) components.parameters = Object.fromEntries(Object.entries(source.parameters).filter(([, p]) => p?.in !== 'body' && p?.in !== 'formData').map(([k, p]) => [k, convertParameter(p, []).parameter]));
  if (source.securityDefinitions) {
    components.securitySchemes = Object.fromEntries(Object.entries(source.securityDefinitions).map(([key, def]) => {
      if (def.type === 'basic') return [key, { type: 'http', scheme: 'basic' }];
      if (def.type === 'apiKey') return [key, { type: 'apiKey', name: def.name, in: def.in }];
      if (def.type === 'oauth2') {
        const flowName = { implicit: 'implicit', password: 'password', application: 'clientCredentials', accessCode: 'authorizationCode' }[def.flow] || 'implicit';
        return [key, { type: 'oauth2', flows: { [flowName]: { authorizationUrl: def.authorizationUrl, tokenUrl: def.tokenUrl, scopes: def.scopes || {} } } }];
      }
      return [key, def];
    }));
  }
  if (Object.keys(components).length) out.components = components;
  if (source.security) out.security = source.security;
  for (const [path, item] of Object.entries(source.paths || {})) {
    if (!isObject(item)) continue;
    const next = {};
    const pathParams = [];
    for (const parameter of item.parameters || []) { const c = convertParameter(parameter, source.consumes || []); if (c.parameter) pathParams.push(c.parameter); }
    if (pathParams.length) next.parameters = pathParams;
    for (const method of METHODS) {
      const operation = item[method];
      if (!isObject(operation)) continue;
      const consumes = operation.consumes || source.consumes || [];
      const produces = operation.produces || source.produces || ['application/json'];
      const converted = { ...operation };
      delete converted.consumes; delete converted.produces; delete converted.schemes;
      const parameters = [];
      const form = [];
      for (const parameter of operation.parameters || []) {
        const c = convertParameter(parameter, consumes);
        if (c.parameter) parameters.push(c.parameter);
        else if (c.body) converted.requestBody = c.body;
        else if (c.form) form.push(c.form);
      }
      if (form.length) {
        const type = consumes.includes('multipart/form-data') ? 'multipart/form-data' : 'application/x-www-form-urlencoded';
        converted.requestBody = { content: { [type]: { schema: { type: 'object', properties: Object.fromEntries(form.map(f => [f.name, f.type === 'file' ? { type: 'string', format: 'binary' } : { type: f.type || 'string', ...(f.enum ? { enum: f.enum } : {}) }])), required: form.filter(f => f.required).map(f => f.name) } } } };
      }
      if (parameters.length) converted.parameters = parameters; else delete converted.parameters;
      converted.responses = Object.fromEntries(Object.entries(operation.responses || {}).map(([status, response]) => {
        if (!isObject(response) || response.$ref) return [status, response];
        const { schema, examples, headers, ...rest } = response;
        const res = { description: rest.description || 'Response', ...(headers ? { headers: Object.fromEntries(Object.entries(headers).map(([k, h]) => [k, { description: h.description, schema: { type: h.type, format: h.format } }])) } : {}) };
        if (schema) res.content = Object.fromEntries(produces.map(type => [type, { schema, ...(examples?.[type] !== undefined ? { example: examples[type] } : {}) }]));
        return [status, res];
      }));
      next[method] = converted;
    }
    out.paths[path] = next;
  }
  rewriteRefs(out);
  return out;
}

// ---- Helpers ---------------------------------------------------------------------------------
function* operations(doc) {
  for (const [path, item] of Object.entries(doc.paths || {})) {
    if (!isObject(item)) continue;
    for (const method of METHODS) if (isObject(item[method])) yield { path, method, item, operation: item[method] };
  }
}
const cap = word => word ? word[0].toUpperCase() + word.slice(1) : '';
export function generateOperationId(method, path) {
  const words = path.split('/').filter(Boolean).map(segment => {
    const param = /^\{(.+)\}$/.exec(segment);
    const clean = value => value.replace(/[^a-zA-Z0-9]+/g, ' ').trim().split(' ').filter(Boolean).map(cap).join('');
    return param ? 'By' + clean(param[1]) : clean(segment);
  });
  return method + (words.join('') || 'Root');
}
const validOperationId = id => typeof id === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,95}$/.test(id);

function inlineSchema(schema, root, depth, seen, stats) {
  if (Array.isArray(schema)) return schema.map(item => inlineSchema(item, root, depth, seen, stats));
  if (!isObject(schema)) return schema;
  if (typeof schema.$ref === 'string') {
    if (depth >= MAX_INLINE_DEPTH || seen.has(schema.$ref)) { stats.unresolved++; return schema; }
    const target = pointerGet(root, schema.$ref);
    if (target === undefined) { stats.unresolved++; return schema; }
    stats.inlined++;
    return inlineSchema(target, root, depth + 1, new Set([...seen, schema.$ref]), stats);
  }
  const out = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === 'properties' && isObject(value)) out[key] = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, inlineSchema(v, root, depth, seen, stats)]));
    else if (['items', 'allOf', 'anyOf', 'oneOf', 'additionalProperties', 'not'].includes(key)) out[key] = inlineSchema(value, root, depth, seen, stats);
    else out[key] = value;
  }
  return out;
}
function exampleFor(schema, root, depth = 0) {
  if (!isObject(schema) || depth > 4) return undefined;
  if (schema.example !== undefined) return schema.example;
  if (schema.default !== undefined) return schema.default;
  if (Array.isArray(schema.enum) && schema.enum.length) return schema.enum[0];
  if (schema.$ref) return exampleFor(pointerGet(root, schema.$ref), root, depth + 1);
  if (schema.type === 'object' || schema.properties) {
    const obj = {};
    for (const [k, v] of Object.entries(schema.properties || {})) { const e = exampleFor(v, root, depth + 1); if (e !== undefined && (schema.required || []).includes(k)) obj[k] = e; }
    return obj;
  }
  if (schema.type === 'array') { const e = exampleFor(schema.items, root, depth + 1); return e === undefined ? [] : [e]; }
  if (schema.type === 'integer' || schema.type === 'number') return schema.minimum ?? 0;
  if (schema.type === 'boolean') return false;
  if (schema.type === 'string') return schema.format === 'date-time' ? '2024-01-01T00:00:00Z' : schema.format === 'date' ? '2024-01-01' : 'string';
  return undefined;
}
function detectPagination(operation, pathItem) {
  const params = [...(pathItem.parameters || []), ...(operation.parameters || [])].filter(p => isObject(p) && p.in === 'query' && p.name).map(p => p.name);
  const lower = new Map(params.map(p => [p.toLowerCase(), p]));
  const find = list => list.map(n => lower.get(n)).find(Boolean);
  const cursor = find(PAGINATION_NAMES.cursor), page = find(PAGINATION_NAMES.page), offset = find(PAGINATION_NAMES.offset), size = find(PAGINATION_NAMES.size);
  const style = cursor ? 'cursor' : page ? 'page' : offset ? 'offset' : null;
  if (!style) return null; // a lone size/limit parameter is not enough to claim pagination
  return { style, parameters: { cursor: cursor || null, page: page || null, offset: offset || null, size: size || null }, detectedFrom: 'query-parameter-names', verified: false };
}
function scanSecrets(value, path, findings, depth = 0) {
  if (depth > 40) return;
  if (typeof value === 'string') {
    for (const [pattern, kind] of SECRET_PATTERNS) if (pattern.test(value)) findings.push({ path, kind });
  } else if (Array.isArray(value)) value.forEach((v, i) => scanSecrets(v, path + '/' + i, findings, depth + 1));
  else if (isObject(value)) for (const [k, v] of Object.entries(value)) scanSecrets(v, path + '/' + k, findings, depth + 1);
}
function redactSecrets(value, depth = 0) {
  if (depth > 40) return value;
  if (typeof value === 'string') return SECRET_PATTERNS.reduce((s, [p]) => s.replace(new RegExp(p.source, 'g'), '[REDACTED]'), value);
  if (Array.isArray(value)) return value.map(v => redactSecrets(v, depth + 1));
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactSecrets(v, depth + 1)]));
  return value;
}
export function isUnsafeServerUrl(url) {
  let parsed;
  try { parsed = new URL(String(url).replace(/\{[^}]+\}/g, 'x')); } catch { return 'unparseable'; }
  if (parsed.protocol !== 'https:') return 'non_https';
  if (parsed.username || parsed.password) return 'embedded_credentials';
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal') || /^(127|10|0)\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || host.startsWith('[')) return 'private_or_literal_host';
  return null;
}

// ---- Main ------------------------------------------------------------------------------------
export function modernizeOpenApi(sourceDoc, context = {}) {
  if (!isObject(sourceDoc) || !isObject(sourceDoc.paths)) throw new Error('A paths object is required');
  const isSwagger = String(sourceDoc.swagger || '').startsWith('2.');
  if (!isSwagger && !String(sourceDoc.openapi || '').startsWith('3.')) throw new Error('Only OpenAPI 3.x and Swagger 2.x documents are supported');
  const sourceHash = sha256(sourceDoc);
  const changes = [], reviewItems = [], limitations = [];
  const record = (code, detail, count = 1) => changes.push({ code, count, detail });

  let doc;
  if (isSwagger) { doc = swagger2ToOpenApi3(sourceDoc); record('swagger2_to_openapi3', 'Converted Swagger 2.x to OpenAPI 3.0.3 (servers, requestBody, components, securitySchemes)'); }
  else doc = clone(sourceDoc);

  // Secrets: scan the source, redact in the transformed copy, never retain the values in the report.
  const secretFindings = [];
  scanSecrets(sourceDoc, '', secretFindings);
  if (secretFindings.length) { doc = redactSecrets(doc); record('secrets_redacted', 'Credential-like strings were redacted from the transformed specification', secretFindings.length); }

  // Servers: keep only safe HTTPS servers; removed ones need review.
  const serverIssues = [];
  if (Array.isArray(doc.servers)) {
    const safe = [];
    for (const server of doc.servers) {
      const issue = isObject(server) ? isUnsafeServerUrl(server.url) : 'unparseable';
      if (issue) serverIssues.push({ url: String(server?.url || '').slice(0, 200), issue }); else safe.push(server);
    }
    if (serverIssues.length) {
      doc.servers = safe;
      reviewItems.push({ code: 'unsafe_servers_removed', severity: 'review', detail: serverIssues.length + ' server entries removed (non-HTTPS, private, literal-IP or credentialed)' });
      record('unsafe_servers_removed', 'Removed servers that fail the SSRF/HTTPS policy', serverIssues.length);
    }
  }
  if (!doc.servers?.length) limitations.push('No safe HTTPS server is declared; Seller must provide the base URL manually.');

  // Stable operation IDs.
  const used = new Set();
  const idMap = [];
  let missing = 0, invalid = 0, duplicates = 0;
  const ops = [...operations(doc)];
  for (const { operation } of ops) if (validOperationId(operation.operationId)) used.add(operation.operationId);
  const seenOriginal = new Set();
  for (const { path, method, operation } of ops) {
    const original = operation.operationId;
    let reason = null;
    if (original === undefined || original === '') { reason = 'missing'; missing++; }
    else if (!validOperationId(original)) { reason = 'invalid'; invalid++; }
    else if (seenOriginal.has(original)) { reason = 'duplicate'; duplicates++; }
    if (validOperationId(original)) seenOriginal.add(original);
    if (reason) {
      const base = generateOperationId(method, path);
      let candidate = base, n = 2;
      while (used.has(candidate)) candidate = base + n++;
      used.add(candidate);
      operation.operationId = candidate;
      if (reason !== 'missing') {
        operation['x-original-operation-id'] = String(original).slice(0, 200);
        reviewItems.push({ code: 'operation_id_renamed', severity: 'breaking', detail: reason + ' operationId "' + String(original).slice(0, 60) + '" replaced by "' + candidate + '" for ' + method.toUpperCase() + ' ' + path });
      }
    }
    idMap.push({ method, path, operationId: operation.operationId, original: original ?? null, reason });
  }
  if (missing) record('operation_ids_generated', 'Generated deterministic operationIds for operations that had none', missing);
  if (invalid) record('operation_ids_normalized', 'Replaced operationIds with unsafe characters', invalid);
  if (duplicates) record('operation_ids_deduplicated', 'Resolved duplicate operationIds', duplicates);

  // Standard gateway error envelope (documents real gateway behaviour only).
  doc.components = doc.components || {};
  doc.components.schemas = doc.components.schemas || {};
  if (!doc.components.schemas.GatewayError) {
    doc.components.schemas.GatewayError = { type: 'object', required: ['error'], properties: { error: { type: 'string' }, code: { type: 'string' }, requestId: { type: 'string' } } };
    record('gateway_error_schema_added', 'Added GatewayError schema; upstream response schemas were not modified');
  }
  doc.components.responses = doc.components.responses || {};
  for (const [name, description] of [['GatewayRateLimited', 'Gateway rate limit exceeded; honour Retry-After'], ['GatewayUpstreamFailure', 'Upstream unavailable, timed out or returned an invalid response']]) {
    if (!doc.components.responses[name]) doc.components.responses[name] = { description, content: { 'application/json': { schema: { $ref: '#/components/schemas/GatewayError' } } } };
  }
  let gatewayResponses = 0;
  for (const { operation } of ops) {
    operation.responses = operation.responses || {};
    for (const [status, name] of [['429', 'GatewayRateLimited'], ['502', 'GatewayUpstreamFailure']]) {
      if (operation.responses[status] === undefined) { operation.responses[status] = { $ref: '#/components/responses/' + name }; gatewayResponses++; }
    }
  }
  if (gatewayResponses) record('gateway_responses_documented', 'Documented gateway 429/502 responses only where the upstream did not define them', gatewayResponses);

  // Inline parameter / requestBody schema refs so MCP tool schemas are self-contained.
  const stats = { inlined: 0, unresolved: 0 };
  for (const { item, operation } of ops) {
    for (const container of [item, operation]) {
      if (!Array.isArray(container.parameters)) continue;
      container.parameters = container.parameters.map(p => {
        const resolved = isObject(p) && p.$ref ? pointerGet(doc, p.$ref) : p;
        if (!isObject(resolved)) return p;
        const copy = { ...resolved };
        if (copy.schema) copy.schema = inlineSchema(copy.schema, doc, 0, new Set(), stats);
        return copy;
      });
    }
    const body = operation.requestBody;
    const resolvedBody = isObject(body) && body.$ref ? pointerGet(doc, body.$ref) : body;
    if (isObject(resolvedBody?.content)) {
      operation.requestBody = { ...resolvedBody, content: Object.fromEntries(Object.entries(resolvedBody.content).map(([type, media]) => [type, isObject(media) && media.schema ? { ...media, schema: inlineSchema(media.schema, doc, 0, new Set(), stats) } : media])) };
    }
  }
  if (stats.inlined) record('refs_inlined_for_validation', 'Inlined local $refs in parameters and request bodies for request validation and MCP tool schemas', stats.inlined);
  if (stats.unresolved) limitations.push(stats.unresolved + ' $refs were recursive, too deep or unresolved and remain references; request validation is partial for them.');

  // Per-operation policies and SDK metadata.
  const policies = {};
  const sdk = [];
  const securitySchemes = doc.components.securitySchemes || {};
  let cacheable = 0, paginated = 0, retrySafe = 0, withExamples = 0, withAuth = 0, withSummary = 0;
  const globalSecurity = Array.isArray(doc.security) && doc.security.length > 0;
  for (const { path, method, item, operation } of ops) {
    const id = operation.operationId;
    const params = [...(item.parameters || []), ...(operation.parameters || [])].filter(isObject);
    const hasIdemKey = params.some(p => p.in === 'header' && /^idempotency-key$/i.test(p.name));
    const secured = Array.isArray(operation.security) ? operation.security.length > 0 : globalSecurity;
    const sensitive = params.some(p => p.in === 'query' && SENSITIVE_PARAM.test(p.name));
    const pagination = detectPagination(operation, item);
    if (pagination) { paginated++; operation['x-ioapimarket-pagination'] = pagination; }
    const retryable = SAFE_RETRY.has(method) || hasIdemKey;
    const cacheEligible = method === 'get' && !secured && !sensitive && !operation.deprecated;
    if (retryable) retrySafe++;
    if (cacheEligible) cacheable++;
    if (secured) withAuth++;
    if (operation.summary || operation.description) withSummary++;
    policies[id] = {
      retry: retryable
        ? { maxAttempts: 2, onStatus: [502, 503, 504], onNetworkError: true, backoffMs: 250, requiresIdempotencyKey: !SAFE_RETRY.has(method) }
        : { maxAttempts: 1, reason: method === 'put' || method === 'delete' ? 'Idempotent by HTTP semantics but upstream behaviour is unverified; not retried by default' : 'Non-idempotent without Idempotency-Key' },
      timeoutMs: Math.min(Number(context.timeoutMs) || 30000, 120000),
      cache: cacheEligible ? { eligible: true, mode: 'seller_opt_in', defaultTtlSeconds: 0, reason: 'Unauthenticated GET without sensitive parameters' } : { eligible: false, reason: method !== 'get' ? 'non-GET' : secured ? 'authenticated' : sensitive ? 'sensitive query parameter' : 'deprecated' },
      metering: { meterKey: id, countedOnStatus: '2xx', freeAndIncludedCallsCarryNoFee: true },
      observability: { spanName: 'upstream.' + id, logFields: ['listing', 'operationId', 'status', 'latencyMs'], redact: ['authorization', 'cookie', 'x-api-key'] }
    };
    const example = {};
    for (const p of params.filter(p => p.in === 'path' || p.required)) { const e = exampleFor(p.schema, doc); if (e !== undefined) example[p.name] = e; }
    const media = operation.requestBody?.content?.['application/json'];
    if (media?.schema) { const body = media.example ?? exampleFor(media.schema, doc); if (body !== undefined) example.body = body; }
    if (Object.keys(example).length || method === 'get') withExamples++;
    sdk.push({
      operationId: id, method: method.toUpperCase(), path, summary: String(operation.summary || '').slice(0, 200), tag: operation.tags?.[0] || 'default',
      deprecated: operation.deprecated === true, authenticated: secured, example: { generated: true, input: example },
      retrySafe: retryable, pagination: pagination?.style || null, cacheEligible
    });
  }
  doc['x-ioapimarket-policies'] = policies;

  const insecureSchemes = Object.entries(securitySchemes).filter(([, s]) => (s.type === 'http' && s.scheme === 'basic') || (s.type === 'apiKey' && s.in === 'query')).map(([k]) => k);
  if (insecureSchemes.length) limitations.push('Security schemes sending secrets in the URL or via Basic auth: ' + insecureSchemes.join(', ') + '. Prefer header bearer tokens.');
  const opsWithQueryKey = ops.filter(({ item, operation }) => [...(item.parameters || []), ...(operation.parameters || [])].some(p => isObject(p) && p.in === 'query' && SENSITIVE_PARAM.test(p.name))).length;

  // Prune schemas unreachable from any operation; the source spec keeps them.
  const reachable = new Set();
  const walk = ref => {
    if (reachable.has(ref)) return;
    reachable.add(ref);
    collectRefs(pointerGet(doc, ref), walk);
  };
  const collectRefs = (node, fn) => { if (Array.isArray(node)) node.forEach(n => collectRefs(n, fn)); else if (isObject(node)) { if (typeof node.$ref === 'string') fn(node.$ref); Object.values(node).forEach(n => collectRefs(n, fn)); } };
  collectRefs({ ...doc, components: { ...doc.components, schemas: undefined } }, walk);
  const unusedSchemas = Object.keys(doc.components.schemas).filter(name => !reachable.has('#/components/schemas/' + name) && name !== 'GatewayError');
  if (unusedSchemas.length) {
    for (const name of unusedSchemas) delete doc.components.schemas[name];
    record('unused_schemas_pruned', 'Removed component schemas unreachable from any operation (retained in the source spec)', unusedSchemas.length);
  }
  const sourceMin = JSON.stringify(sourceDoc), transformedMin = JSON.stringify(doc);
  const metrics = {
    operationCount: ops.length, sourceBytes: sourceMin.length, transformedBytes: transformedMin.length,
    sourceGzipBytes: gzipSync(sourceMin).length, transformedGzipBytes: gzipSync(transformedMin).length,
    unusedSchemasPruned: unusedSchemas.length, retrySafeOperations: retrySafe, cacheCandidates: cacheable, paginatedOperations: paginated,
    operationIdsGenerated: missing + invalid + duplicates, refsInlined: stats.inlined, secretsRedacted: secretFindings.length, unsafeServersRemoved: serverIssues.length
  };

  const category = String(context.category || '');
  const categoryFeatures = CATEGORY_FEATURES.filter(([pattern]) => pattern.test(category)).map(([, f]) => ({ ...f, advisory: true }));

  let compatibility = null;
  if (context.previousSpec) {
    compatibility = compareSpecs(context.previousSpec, doc);
    for (const b of compatibility.breaking) reviewItems.push({ code: 'breaking_change', severity: 'breaking', detail: b });
  }
  if (stats.unresolved) reviewItems.push({ code: 'unresolved_refs', severity: 'ambiguous', detail: stats.unresolved + ' $refs could not be inlined' });
  if (secretFindings.length) reviewItems.push({ code: 'secrets_in_source_spec', severity: 'security', detail: 'Source specification contains ' + secretFindings.length + ' credential-like strings (kinds: ' + [...new Set(secretFindings.map(f => f.kind))].join(', ') + '); Seller must rotate them' });
  if (!ops.length) reviewItems.push({ code: 'no_operations', severity: 'blocker', detail: 'Document defines no operations' });
  if (opsWithQueryKey) limitations.push(opsWithQueryKey + ' operations accept credential-like query parameters; these are never cached and should be redacted from logs.');
  limitations.push('Retry, cache and pagination metadata are derived from spec structure and are unverified until a live upstream health check and Seller confirmation.');

  const scores = scoreSpec({ ops: ops.length, withSummary, withExamples, withAuth, secretFindings: secretFindings.length, serverIssues: serverIssues.length, insecureSchemes: insecureSchemes.length, opsWithQueryKey, idsGenerated: missing + invalid + duplicates, unresolved: stats.unresolved, metrics, retrySafe, cacheable, paginated, hasServers: Boolean(doc.servers?.length), hasLicense: Boolean(context.licenseName || sourceDoc.info?.license), hasInfoDescription: Boolean(sourceDoc.info?.description) });
  return {
    transformVersion: TRANSFORM_VERSION, sourceFormat: isSwagger ? 'swagger2' : 'openapi3', sourceSha256: sourceHash, transformedSha256: sha256(doc),
    transformedSpec: doc, changes, reviewItems, reviewRequired: reviewItems.length > 0, limitations, metrics, scores,
    operationIds: idMap, policies, sdk, docs: generateDocs(doc, sdk, context), categoryFeatures, compatibility,
    provenance: { sourceName: context.sourceName || null, sourceUrl: context.sourceUrl || null, specUrl: context.specUrl || null, licenseName: context.licenseName || null, licenseUrl: context.licenseUrl || null, termsUrl: context.termsUrl || null, rightsNotice: 'Directory presence does not grant resale or execution rights; Seller ownership/distribution approval is required.' },
    diff: { sourceOperations: ops.length, addedGatewayResponses: gatewayResponses, renamedOperationIds: idMap.filter(i => i.reason && i.reason !== 'missing').length, prunedSchemas: unusedSchemas }
  };
}

function scoreSpec(s) {
  const ratio = (n, d) => d ? n / d : 0;
  const clamp = v => Math.max(0, Math.min(100, Math.round(v)));
  const quality = clamp(40 * ratio(s.withSummary, s.ops) + 25 * ratio(s.withExamples, s.ops) + 15 * (s.hasInfoDescription ? 1 : 0) + 10 * (s.hasLicense ? 1 : 0) + 10 * (s.unresolved ? 0 : 1));
  const security = clamp(100 - 30 * Math.min(1, s.secretFindings) - 25 * Math.min(1, s.serverIssues) - 15 * Math.min(1, s.insecureSchemes) - 15 * Math.min(1, ratio(s.opsWithQueryKey, s.ops) * 4) - (s.hasServers ? 0 : 10) - (s.withAuth ? 0 : 5));
  const efficiency = clamp(30 * ratio(s.retrySafe, s.ops) + 25 * Math.min(1, ratio(s.cacheable, s.ops) * 2) + 25 * Math.min(1, ratio(s.paginated, s.ops) * 4) + 20 * (s.metrics.transformedGzipBytes <= s.metrics.sourceGzipBytes ? 1 : 0.5));
  return { quality, security, efficiency, overall: clamp(0.4 * quality + 0.4 * security + 0.2 * efficiency), formula: 'quality=summaries/examples/metadata; security=secrets/servers/schemes/query-credentials; efficiency=retry-safety/cache/pagination/payload' };
}

function generateDocs(doc, sdk, context) {
  const lines = ['# ' + String(doc.info?.title || context.name || 'API'), '', String(doc.info?.description || '').slice(0, 1500), '',
    'Source: ' + (context.sourceName || 'unknown') + '. License: ' + (context.licenseName || 'not declared') + '. Transform ' + TRANSFORM_VERSION + '.', '',
    '| Operation ID | Method | Path | Auth | Retry-safe | Pagination |', '|---|---|---|---|---|---|'];
  for (const op of sdk) lines.push('| ' + op.operationId + ' | ' + op.method + ' | ' + op.path.replace(/\|/g, '\\|') + ' | ' + (op.authenticated ? 'yes' : 'no') + ' | ' + (op.retrySafe ? 'yes' : 'no') + ' | ' + (op.pagination || '-') + ' |');
  return { markdown: lines.join('\n').slice(0, 200000), generated: true };
}

// ---- Compatibility check ---------------------------------------------------------------------
export function compareSpecs(previous, next) {
  const breaking = [], additive = [];
  const index = doc => {
    const m = new Map();
    for (const { path, method, item, operation } of operations(doc)) m.set(method + ' ' + path, { operation, params: new Map([...(item.parameters || []), ...(operation.parameters || [])].filter(isObject).map(p => [p.in + ':' + p.name, p])) });
    return m;
  };
  const a = index(previous), b = index(next);
  for (const [key, old] of a) {
    const now = b.get(key);
    if (!now) { breaking.push('Operation removed: ' + key); continue; }
    if (old.operation.operationId !== now.operation.operationId) breaking.push('operationId changed for ' + key + ': ' + old.operation.operationId + ' -> ' + now.operation.operationId);
    for (const [pk, p] of now.params) {
      const o = old.params.get(pk);
      if (!o && p.required) breaking.push('New required parameter ' + pk + ' on ' + key);
      else if (o && !o.required && p.required) breaking.push('Parameter became required: ' + pk + ' on ' + key);
      else if (o && o.schema?.type && p.schema?.type && o.schema.type !== p.schema.type) breaking.push('Parameter type changed: ' + pk + ' on ' + key);
    }
    for (const pk of old.params.keys()) if (!now.params.has(pk)) breaking.push('Parameter removed: ' + pk + ' on ' + key);
    if (!old.operation.requestBody?.required && now.operation.requestBody?.required) breaking.push('Request body became required on ' + key);
  }
  for (const key of b.keys()) if (!a.has(key)) additive.push('Operation added: ' + key);
  return { breaking, additive, compatible: breaking.length === 0 };
}

// ---- Request validation derived from the transformed spec -------------------------------------
export function validateOperationInput(transformed, operationId, input = {}) {
  for (const { path, item, operation, method } of operations(transformed)) {
    if (operation.operationId !== operationId) continue;
    const errors = [];
    const params = [...(item.parameters || []), ...(operation.parameters || [])].filter(isObject);
    for (const p of params) {
      const value = input[p.name];
      if ((p.required || p.in === 'path') && (value === undefined || value === null || value === '')) { errors.push('Missing required ' + p.in + ' parameter ' + p.name); continue; }
      if (value === undefined) continue;
      const type = p.schema?.type;
      if (type === 'integer' && !Number.isInteger(Number(value))) errors.push('Parameter ' + p.name + ' must be an integer');
      if (type === 'number' && !Number.isFinite(Number(value))) errors.push('Parameter ' + p.name + ' must be a number');
      if (type === 'boolean' && !['true', 'false', true, false].includes(value)) errors.push('Parameter ' + p.name + ' must be a boolean');
      if (Array.isArray(p.schema?.enum) && !p.schema.enum.map(String).includes(String(value))) errors.push('Parameter ' + p.name + ' must be one of the allowed values');
      if (typeof p.schema?.maximum === 'number' && Number(value) > p.schema.maximum) errors.push('Parameter ' + p.name + ' exceeds maximum');
    }
    const bodySchema = operation.requestBody?.content?.['application/json']?.schema;
    if (operation.requestBody?.required && input.body === undefined) errors.push('Request body is required');
    if (bodySchema && input.body !== undefined) {
      if (bodySchema.type === 'object' && !isObject(input.body)) errors.push('Request body must be an object');
      else if (isObject(input.body)) for (const key of bodySchema.required || []) if (input.body[key] === undefined) errors.push('Request body is missing required field ' + key);
    }
    return { ok: errors.length === 0, errors, method, path };
  }
  return { ok: false, errors: ['Unknown operation ' + operationId] };
}

// ---- Structural source/transformed diff for Admin review --------------------------------------
// Returns a bounded list of JSON-pointer level differences. Values are summarised, never echoed in
// full, so a large or secret-bearing source document cannot be amplified into the review response.
export function diffSpecs(source, transformed, { maxEntries = 400 } = {}) {
  const entries = [];
  let total = 0;
  const brief = value => {
    if (value === undefined) return undefined;
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    return text.length > 120 ? text.slice(0, 117) + '...' : text;
  };
  const push = (kind, pointer, before, after) => { total++; if (entries.length < maxEntries) entries.push({ kind, path: pointer, before: brief(before), after: brief(after) }); };
  const walk = (a, b, pointer, depth) => {
    if (JSON.stringify(a) === JSON.stringify(b)) return;
    const bothObjects = isObject(a) && isObject(b), bothArrays = Array.isArray(a) && Array.isArray(b);
    if (depth > 8 || (!bothObjects && !bothArrays)) { push('changed', pointer || '/', a, b); return; }
    const keys = bothObjects ? new Set([...Object.keys(a), ...Object.keys(b)]) : new Set(Array.from({ length: Math.max(a.length, b.length) }, (_, i) => String(i)));
    for (const key of keys) {
      const child = pointer + '/' + String(key).replace(/~/g, '~0').replace(/\//g, '~1');
      const left = a[key], right = b[key];
      if (left === undefined) push('added', child, undefined, right);
      else if (right === undefined) push('removed', child, left, undefined);
      else walk(left, right, child, depth + 1);
    }
  };
  walk(source, transformed, '', 0);
  const summary = entries.reduce((acc, e) => { acc[e.kind] = (acc[e.kind] || 0) + 1; return acc; }, {});
  return { total, truncated: total > entries.length, summary, entries };
}
