import { createPinnedFetch, validateRemoteEndpoint, sellerHostPolicy } from '../mcp/policy.js';
import { decryptMcpCredential } from '../mcp/credentials.js';

const HTTP_METHODS = new Set(['get','post','put','patch','delete']);
const safeName = value => String(value).replace(/[^a-zA-Z0-9_.-]/g,'_').slice(0,96);
// Prevent caller-controlled OpenAPI parameters from changing transport routing,
// proxy identity, browser security context, or hop-by-hop connection semantics.
const isUnsafeOutboundHeader = name => /^(authorization|proxy-authorization|host|cookie|set-cookie|content-length|connection|keep-alive|proxy-connection|transfer-encoding|te|trailer|upgrade|forwarded|origin|referer)$/i.test(name)
 || /^(proxy-|sec-|x-forwarded-)/i.test(name);

export function openApiTools(listing) {
  const document = listing.openapi_document;
  if (!document || typeof document !== 'object' || !document.paths) return [];
  const tools = [];
  for (const [path, pathItem] of Object.entries(document.paths)) {
    if (!path.startsWith('/') || path.includes('://')) continue;
    for (const [method, operation] of Object.entries(pathItem || {})) {
      if (!HTTP_METHODS.has(method) || !operation || typeof operation !== 'object') continue;
      const operationId = safeName(operation.operationId || method + '_' + path.replace(/[^a-zA-Z0-9]+/g,'_'));
      const parameters = [...(pathItem.parameters || []), ...(operation.parameters || [])];
      const properties = {};
      const required = [];
      for (const parameter of parameters) {
        if (!parameter || !['path','query','header'].includes(parameter.in) || typeof parameter.name !== 'string') continue;
        if (parameter.in === 'header' && isUnsafeOutboundHeader(parameter.name)) continue;
        // The Seller's own key is injected by the gateway; Buyers never see or override it.
        if (['header','query'].includes(parameter.in) && listing.upstream_auth_name && parameter.name.toLowerCase() === String(listing.upstream_auth_name).toLowerCase()) continue;
        properties[parameter.name] = parameter.schema || { type:'string' };
        if (parameter.required || parameter.in === 'path') required.push(parameter.name);
      }
      const bodySchema = operation.requestBody?.content?.['application/json']?.schema;
      if (bodySchema) properties.body = bodySchema;
      const name = safeName(listing.slug + '__' + operationId);
      tools.push({
        name, description: String(operation.summary || operation.description || (method.toUpperCase() + ' ' + path)).slice(0,1000),
        inputSchema: { type:'object', properties, required, additionalProperties:false },
        method: method.toUpperCase(), path, parameters, operationId
      });
    }
  }
  return tools;
}

const SCHEMA_KEYS = new Set([
 '$schema','title','description','default','examples','deprecated','readOnly','writeOnly',
 'type','properties','required','additionalProperties','items','enum','const',
 'minLength','maxLength','minimum','maximum','exclusiveMinimum','exclusiveMaximum',
 'multipleOf','minItems','maxItems','uniqueItems','minProperties','maxProperties'
]);
const hasType = (value,type) => {
 if(type==='object')return value!==null&&typeof value==='object'&&!Array.isArray(value);
 if(type==='array')return Array.isArray(value);
 if(type==='integer')return typeof value==='number'&&Number.isSafeInteger(value);
 if(type==='number')return typeof value==='number'&&Number.isFinite(value);
 if(type==='null')return value===null;
 return typeof value===type;
};
const canonicalJson=value=>Array.isArray(value)?'['+value.map(canonicalJson).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonicalJson(value[key])).join(',')+'}':JSON.stringify(value);
const jsonEqual=(a,b)=>canonicalJson(a)===canonicalJson(b);

function validateSchemaValue(value,schema,path='$',depth=0,budget={nodes:0}) {
 if(depth>12||++budget.nodes>1000)return 'Tool schema exceeds validation limits';
 if(!schema||typeof schema!=='object'||Array.isArray(schema))return 'Tool schema is invalid';
 if(Object.keys(schema).some(key=>!SCHEMA_KEYS.has(key)))return 'Tool schema uses an unsupported validation keyword';
 if(schema.type!==undefined){
  const types=Array.isArray(schema.type)?schema.type:[schema.type];
  if(!types.length||!types.every(type=>['object','array','string','number','integer','boolean','null'].includes(type)))return 'Tool schema declares an unsupported type';
  if(!types.some(type=>hasType(value,type)))return path+' has an invalid type';
 }
 if(schema.properties!==undefined&&(!schema.properties||typeof schema.properties!=='object'||Array.isArray(schema.properties)))return 'Tool schema properties are invalid';
 if(schema.items!==undefined&&(!schema.items||typeof schema.items!=='object'||Array.isArray(schema.items)))return 'Tool schema items are invalid';
 if(schema.additionalProperties!==undefined&&typeof schema.additionalProperties!=='boolean'&&(!schema.additionalProperties||typeof schema.additionalProperties!=='object'||Array.isArray(schema.additionalProperties)))return 'Tool schema additionalProperties is invalid';
 if(schema.enum!==undefined&&(!Array.isArray(schema.enum)||!schema.enum.some(item=>jsonEqual(item,value))))return path+' is not an allowed value';
 if(Object.hasOwn(schema,'const')&&!jsonEqual(schema.const,value))return path+' does not match the required value';
 for(const key of ['minLength','maxLength','minItems','maxItems','minProperties','maxProperties']){
  if(schema[key]!==undefined&&(!Number.isSafeInteger(schema[key])||schema[key]<0))return 'Tool schema has an invalid '+key+' constraint';
 }
 if(schema.minLength!==undefined&&schema.maxLength!==undefined&&schema.minLength>schema.maxLength)return 'Tool schema has inconsistent length constraints';
 if(schema.minItems!==undefined&&schema.maxItems!==undefined&&schema.minItems>schema.maxItems)return 'Tool schema has inconsistent array constraints';
 if(schema.minProperties!==undefined&&schema.maxProperties!==undefined&&schema.minProperties>schema.maxProperties)return 'Tool schema has inconsistent property constraints';
 if(typeof value==='string'){
  const length=Array.from(value).length;
  if(schema.minLength!==undefined&&length<schema.minLength)return path+' is shorter than allowed';
  if(schema.maxLength!==undefined&&length>schema.maxLength)return path+' is longer than allowed';
 }
 if(typeof value==='number'){
  if(!Number.isFinite(value))return path+' must be finite';
  for(const key of ['minimum','maximum','exclusiveMinimum','exclusiveMaximum','multipleOf'])if(schema[key]!==undefined&&typeof schema[key]!=='number')return 'Tool schema has an invalid numeric constraint';
  if(schema.minimum!==undefined&&value<schema.minimum)return path+' is below the minimum';
  if(schema.maximum!==undefined&&value>schema.maximum)return path+' exceeds the maximum';
  if(schema.exclusiveMinimum!==undefined&&value<=schema.exclusiveMinimum)return path+' must be greater than the exclusive minimum';
  if(schema.exclusiveMaximum!==undefined&&value>=schema.exclusiveMaximum)return path+' must be less than the exclusive maximum';
  if(schema.multipleOf!==undefined&&(!Number.isFinite(schema.multipleOf)||schema.multipleOf<=0||Math.abs(value/schema.multipleOf-Math.round(value/schema.multipleOf))>1e-10))return path+' is not a valid multiple';
 }
 if(Array.isArray(value)){
  if(schema.minItems!==undefined&&value.length<schema.minItems)return path+' has too few items';
  if(schema.maxItems!==undefined&&value.length>schema.maxItems)return path+' has too many items';
  if(schema.uniqueItems!==undefined&&typeof schema.uniqueItems!=='boolean')return 'Tool schema uniqueItems must be boolean';
  if(schema.uniqueItems&&new Set(value.map(canonicalJson)).size!==value.length)return path+' contains duplicate items';
  if(schema.items!==undefined)for(let i=0;i<value.length;i++){const error=validateSchemaValue(value[i],schema.items,path+'['+i+']',depth+1,budget);if(error)return error;}
 }
 if(value!==null&&typeof value==='object'&&!Array.isArray(value)){
  const keys=Object.keys(value),properties=schema.properties||{};
  if(schema.minProperties!==undefined&&keys.length<schema.minProperties)return path+' has too few properties';
  if(schema.maxProperties!==undefined&&keys.length>schema.maxProperties)return path+' has too many properties';
  if(schema.required!==undefined&&(!Array.isArray(schema.required)||schema.required.some(key=>typeof key!=='string')||new Set(schema.required).size!==schema.required.length))return 'Tool schema has an invalid required list';
  for(const key of schema.required||[])if(!Object.hasOwn(value,key))return path+'.'+key+' is required';
  for(const key of keys){
   if(Object.hasOwn(properties,key)){const error=validateSchemaValue(value[key],properties[key],path+'.'+key,depth+1,budget);if(error)return error;}
   else if(schema.additionalProperties===false||schema.additionalProperties===undefined)return path+'.'+key+' is not allowed';
   else if(schema.additionalProperties&&typeof schema.additionalProperties==='object'){
    const error=validateSchemaValue(value[key],schema.additionalProperties,path+'.'+key,depth+1,budget);if(error)return error;
   }
  }
 }
 return null;
}

export function validateOpenApiToolArgs(tool,args={}) {
 if(!args||typeof args!=='object'||Array.isArray(args))return {ok:false,error:'Tool arguments must be an object'};
 const schema=tool?.inputSchema||{type:'object'};
 const declared=schema.type===undefined?null:(Array.isArray(schema.type)?schema.type:[schema.type]);
 if(declared&&!declared.includes('object'))return {ok:false,error:'Tool input schema must accept an object'};
 const error=validateSchemaValue(args,schema);
 return error?{ok:false,error}:{ok:true};
}

export function validateBuyerToolArgs(tool,args={}) {
 if(!args||typeof args!=='object'||Array.isArray(args))return {ok:false,error:'Tool arguments must be an object'};
 // Remote MCP schemas are authored by the upstream server and may use JSON Schema
 // keywords beyond the intentionally bounded OpenAPI validator. The generic request
 // guard still enforces JSON serializability, size, depth and credential-key rules.
 if(tool?.remoteConnectionId)return {ok:true};
 return validateOpenApiToolArgs(tool,args);
}

/** An error raised before any byte was sent upstream: the call cannot have had a side effect. */
export function preflightError(message) {
  const error = new Error(message);
  error.code = 'UPSTREAM_NOT_SENT';
  return error;
}

// Connection-level failures where the request never reached the upstream application.
const NOT_SENT_NETWORK_CODES = new Set(['UPSTREAM_NOT_SENT', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT',
  'MCP_HOST_MISMATCH', 'MCP_DNS_FAMILY_UNAVAILABLE', 'CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY']);

/**
 * Decide whether a paid Buyer call can be refunded automatically.
 * - 'success': upstream answered 2xx/3xx.
 * - 'failure': provably no side effect (never sent, rejected with 4xx, or a read-only
 *   GET/HEAD that failed) -> the charge is refunded and the quota restored automatically.
 * - 'unknown': the upstream may have committed a change (timeouts, 5xx on writes,
 *   remote MCP tool errors) -> held for the owner to reconcile.
 */
export function classifyUpstreamOutcome({ result = null, error = null, method = null, remote = false } = {}) {
  if (error) {
    const code = String(error?.cause?.code || error?.code || '');
    return NOT_SENT_NETWORK_CODES.has(code) ? 'failure' : 'unknown';
  }
  if (!result?.isError) return 'success';
  if (remote) return 'unknown';
  const status = Number(result?._meta?.ioapimarket?.status || 0);
  if (status >= 400 && status < 500 && status !== 408) return 'failure';
  if (status >= 500 && SAFE_METHODS.has(String(method || '').toUpperCase())) return 'failure';
  return 'unknown';
}

export const UPSTREAM_AUTH_TYPES = ['none', 'bearer', 'header', 'query'];
export const UPSTREAM_AUTH_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;

/** True when calls carry a Seller credential, so responses must never be shared through the cache. */
export function hasUpstreamCredential(listing) {
  const type = listing?.upstream_auth_type || (listing?.upstream_auth_ref ? 'env_ref' : 'none');
  return type !== 'none';
}

/** Validates a Seller-chosen auth style; returns an error message or null. */
export function validateUpstreamAuthInput({ type = 'none', name = null, secret = null } = {}) {
  if (!UPSTREAM_AUTH_TYPES.includes(type)) return 'Unsupported upstream authentication type';
  if (type === 'none') return secret ? 'Do not send a credential when the API needs no authentication' : null;
  if (typeof secret !== 'string' || secret.length < 1 || secret.length > 4096 || /[\r\n]/.test(secret)) return 'Enter the API key or token for this API (single line, up to 4096 characters)';
  if (type === 'header' || type === 'query') {
    if (typeof name !== 'string' || !UPSTREAM_AUTH_NAME_PATTERN.test(name)) return 'Enter the header or query parameter name the API expects (letters, numbers, dot, dash, underscore)';
    if (type === 'header' && !/^authorization$/i.test(name) && isUnsafeOutboundHeader(name)) return 'That header name cannot carry an API key';
  } else if (name) return 'A parameter name is only used with header or query authentication';
  return null;
}

/** Adds the Seller's own upstream credential to an outbound request. Never logged or cached. */
export function applyUpstreamCredential(listing, headers, url, { decrypt = decryptMcpCredential, env = process.env } = {}) {
  const type = listing.upstream_auth_type || (listing.upstream_auth_ref ? 'env_ref' : 'none');
  if (type === 'none') return;
  let secret;
  if (type === 'env_ref') {
    // Legacy listings created before Sellers could enter their own key.
    secret = env[listing.upstream_auth_ref];
    if (!secret) throw preflightError('Seller upstream credential is not configured');
    headers.set('Authorization', 'Bearer ' + secret);
    return;
  }
  try {
    secret = decrypt({ ciphertext: listing.upstream_credential_ciphertext, nonce: listing.upstream_credential_nonce, tag: listing.upstream_credential_tag, version: Number(listing.upstream_credential_version) });
  } catch { throw preflightError('Seller upstream credential cannot be decrypted'); }
  if (type === 'bearer') headers.set('Authorization', 'Bearer ' + secret);
  else if (type === 'header') headers.set(listing.upstream_auth_name, secret);
  else if (type === 'query') url.searchParams.set(listing.upstream_auth_name, secret);
  else throw preflightError('Unsupported upstream authentication type');
}

const RETRY_STATUSES = new Set([502, 503, 504]);
const RETRY_NETWORK_CODES = new Set(['ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'EAI_AGAIN', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT']);
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const MAX_RESPONSE_BYTES = 1024 * 1024;
const CACHE_MAX_ENTRIES = 500, CACHE_MAX_ENTRY_BYTES = 256 * 1024, CACHE_MAX_TTL_SECONDS = 300;
const defaultCache = new Map();
const TEXTUAL_TYPE = /^(application\/(json|[a-z0-9.+-]+\+json|xml|[a-z0-9.+-]+\+xml|x-ndjson)|text\/[a-z0-9.+-]+)$/i;

/** Policy derived by the modernizer for this operation, or null for legacy/unmodernized listings. */
export function operationPolicy(listing, tool) {
  const policies = listing?.openapi_document?.['x-ioapimarket-policies'];
  const policy = policies && tool?.operationId && Object.hasOwn(policies, tool.operationId) ? policies[tool.operationId] : null;
  return policy && typeof policy === 'object' ? policy : null;
}

/**
 * Effective retry attempts. Retrying is never inferred from the policy alone: unsafe methods retry
 * only when the caller supplied an Idempotency-Key header, so a retry cannot repeat a side effect.
 */
export function effectiveAttempts(policy, tool, args = {}) {
  const requested = Number(policy?.retry?.maxAttempts) || 1;
  if (requested <= 1) return 1;
  const keyParam = (tool.parameters || []).find(p => p.in === 'header' && /^idempotency-key$/i.test(p.name));
  const hasKey = Boolean(keyParam && args[keyParam.name] !== undefined && String(args[keyParam.name]).length);
  if (SAFE_METHODS.has(tool.method)) return Math.min(requested, 3);
  return hasKey ? Math.min(requested, 3) : 1;
}

export function cacheTtlSeconds(policy, tool, listing) {
  if (tool.method !== 'GET' || !policy?.cache?.eligible) return 0;
  // Authenticated operations and listings carrying a platform-held upstream credential are never cached.
  if (hasUpstreamCredential(listing)) return 0;
  const ttl = Number(policy.cache.ttlSeconds ?? policy.cache.defaultTtlSeconds);
  return Number.isFinite(ttl) && ttl > 0 ? Math.min(Math.floor(ttl), CACHE_MAX_TTL_SECONDS) : 0;
}

async function readBounded(response, maxBytes) {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let total = 0, text = '';
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    total += chunk.value.byteLength;
    if (total > maxBytes) { await reader.cancel(); throw new Error('Upstream response exceeded 1 MB'); }
    text += decoder.decode(chunk.value, { stream: true });
  }
  return text + decoder.decode();
}

export async function callOpenApiTool(listing, tool, args = {}, options = {}) {
  const { createFetch = createPinnedFetch, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now, cache = defaultCache, observe = () => {} } = options;
  const endpoint = validateRemoteEndpoint(listing.base_url, sellerHostPolicy(process.env.MARKETPLACE_UPSTREAM_ALLOWED_HOSTS));
  if (!endpoint.ok) throw preflightError(endpoint.error);
  const safeBase = endpoint.url;
  const path = tool.path.replace(/\{([^}]+)\}/g, (_, key) => {
    const value = args[key];
    if (value === undefined || value === null) throw preflightError('Missing path parameter: ' + key);
    return encodeURIComponent(String(value));
  });
  const basePath = safeBase.pathname.replace(/\/$/,'');
  const target = new URL(path.replace(/^\//,''), safeBase.origin + basePath + '/');
  if (target.origin !== safeBase.origin || !(target.pathname === basePath || target.pathname.startsWith(basePath + '/'))) {
    throw preflightError('OpenAPI operation escaped the registered upstream base path');
  }
  const headers = new Headers({ Accept:'application/json' });
  const url = new URL(target);
  let body;
  for (const parameter of tool.parameters) {
    if (!Object.hasOwn(args, parameter.name)) continue;
    const value = args[parameter.name];
    if (parameter.in === 'query') url.searchParams.set(parameter.name,String(value));
    if (parameter.in === 'header') { if (isUnsafeOutboundHeader(parameter.name)) throw preflightError('OpenAPI operation requested a restricted outbound header'); headers.set(parameter.name,String(value)); }
  }
  if (Object.hasOwn(args,'body')) { headers.set('Content-Type','application/json'); body=JSON.stringify(args.body); }
  applyUpstreamCredential(listing, headers, url);

  const policy = operationPolicy(listing, tool);
  const started = now();
  const totalMs = Math.min(Math.max(Number(listing.timeout_ms) || Number(policy?.timeoutMs) || 15000, 1000), 120000);
  const maxAttempts = effectiveAttempts(policy, tool, args);
  const ttl = cacheTtlSeconds(policy, tool, listing);
  const cacheKey = ttl ? [listing.id || listing.slug, url.toString(), [...headers].filter(([k]) => k !== 'accept').sort().join('|')].join('\n') : null;
  const meta = (extra = {}) => ({ operationId: tool.operationId || null, latencyMs: Math.max(0, now() - started), ...extra });
  if (cacheKey) {
    const hit = cache.get(cacheKey);
    if (hit && hit.expires > now()) { observe({ event: 'openapi.cache_hit', listing: listing.slug, operationId: tool.operationId }); return { ...hit.value, _meta: { ioapimarket: meta({ cache: 'hit', attempts: 0 }) } }; }
    if (hit) cache.delete(cacheKey);
  }

  let pinned;
  try { pinned = await createFetch(listing.base_url, sellerHostPolicy(process.env.MARKETPLACE_UPSTREAM_ALLOWED_HOSTS)); }
  catch (error) { throw preflightError(error?.message || 'Upstream endpoint could not be resolved'); }
  try {
    let attempt = 0, response, lastError;
    while (attempt < maxAttempts) {
      attempt++;
      const remaining = totalMs - (now() - started);
      if (remaining <= 0) break;
      response = undefined; lastError = null;
      let retryable = false;
      try {
        response = await pinned.fetch(url, { method:tool.method, headers, body:['GET','HEAD'].includes(tool.method)?undefined:body, signal:AbortSignal.timeout(remaining) });
        retryable = RETRY_STATUSES.has(response.status);
      } catch (error) {
        lastError = error;
        retryable = RETRY_NETWORK_CODES.has(error?.cause?.code || error?.code);
        if (!retryable) throw error;
      }
      if (!retryable || attempt >= maxAttempts) break;
      const backoff = Math.min((Number(policy.retry.backoffMs) || 250) * 2 ** (attempt - 1), 2000);
      // Never sleep past the call's total budget; hand back what we have instead.
      if (totalMs - (now() - started) <= backoff) break;
      await response?.body?.cancel().catch(() => {});
      observe({ event: 'openapi.retry', listing: listing.slug, operationId: tool.operationId, attempt, method: tool.method });
      await sleep(backoff);
    }
    if (!response && lastError) throw lastError;
    if (!response) throw lastError || new Error('Upstream request failed');
    const contentType = String(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const declared = Number(response.headers.get('content-length') || 0);
    if (declared > MAX_RESPONSE_BYTES) { await response.body?.cancel().catch(() => {}); throw new Error('Upstream response exceeded 1 MB'); }
    let result;
    if (contentType && !TEXTUAL_TYPE.test(contentType)) {
      // Binary or unknown media types are never forwarded to a model as text.
      await response.body?.cancel().catch(() => {});
      result = { isError: !response.ok, content: [{ type: 'text', text: JSON.stringify({ status: response.status, omitted: 'non-text response', contentType }) }] };
    } else {
      const text = await readBounded(response, MAX_RESPONSE_BYTES);
      let data;
      try { data = text ? JSON.parse(text) : null; } catch { data = { text:text.slice(0,16000) }; }
      result = { isError:!response.ok, structuredContent:data, content:[{type:'text',text:JSON.stringify({status:response.status,data}).slice(0,16000)}] };
      if (cacheKey && response.ok && text.length <= CACHE_MAX_ENTRY_BYTES && /json/.test(contentType)) {
        if (cache.size >= CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value);
        cache.set(cacheKey, { expires: now() + ttl * 1000, value: result });
      }
    }
    observe({ event: 'openapi.call', listing: listing.slug, operationId: tool.operationId, status: response.status, attempts: attempt, latencyMs: now() - started });
    return { ...result, _meta: { ioapimarket: meta({ cache: cacheKey ? 'miss' : 'bypass', attempts: attempt, status: response.status }) } };
  } finally {
    await pinned.close();
  }
}
