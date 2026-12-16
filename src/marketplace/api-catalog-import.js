import { createHash } from 'node:crypto';
import { createPinnedFetch } from '../mcp/policy.js';
import { modernizeOpenApi } from './api-modernizer.js';

const CATALOG_URLS = Object.freeze({
  apis_guru: 'https://api.apis.guru/v2/list.json',
  openapi_catalog: 'https://openapicatalog.com/llms-full.txt'
});
const MAX_CATALOG_BYTES = 50 * 1024 * 1024;
const MAX_CATALOG_ENTRIES = 50000;

function text(value, max = 4000) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}
function safeHttpsUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'https:' && !url.username && !url.password ? url.toString() : null;
  } catch { return null; }
}
function slugCategory(value) {
  const normalized = text(value, 80).replace(/[^a-z0-9 &-]/gi, '').trim();
  return normalized || 'General';
}
function pickVersion(api) {
  const versions = Object.entries(api?.versions || {});
  if (!versions.length) return null;
  const preferred = versions.find(([, value]) => value?.['x-preferred'] === true);
  if (preferred) return preferred;
  return versions.sort((a,b) => String(b[0]).localeCompare(String(a[0]),undefined,{numeric:true}))[0];
}
export function normalizeApisGuruDirectory(directory) {
  if (!directory || typeof directory !== 'object' || Array.isArray(directory)) throw new Error('Invalid APIs.guru directory response');
  const entries = [];
  for (const [apiKey, api] of Object.entries(directory)) {
    const versions = Object.entries(api?.versions || {}).sort((a,b) => {
      const preferred = Number(b[0] === api?.preferred) - Number(a[0] === api?.preferred);
      return preferred || String(b[0]).localeCompare(String(a[0]),undefined,{numeric:true});
    });
    for (const [version, detail] of versions) {
      const info = detail?.info || {};
      const specUrl = safeHttpsUrl(detail?.swaggerUrl);
      if (!specUrl) continue;
      const categories = Array.isArray(info?.['x-apisguru-categories']) ? info['x-apisguru-categories'] : [];
      const originValue = detail?.['x-origin'] || info?.['x-origin'] || null;
      const origin = Array.isArray(originValue) ? originValue[0] : originValue;
      const sourceUrl = safeHttpsUrl(origin?.url || info?.termsOfService || detail?.externalDocs?.url);
      const logo = safeHttpsUrl(detail?.['x-logo']?.url || info?.['x-logo']?.url);
      const license = info?.license || {};
      const providerName = text(info?.['x-providerName'] || apiKey.split(':')[0], 200);
      const preferred = version === api?.preferred || detail?.['x-preferred'] === true || String(detail?.['x-preferred']).toLowerCase() === 'true';
      entries.push({
        sourceItemKey: apiKey + '/' + version,
        providerName,
        name: text(info?.title || apiKey, 200) || apiKey,
        description: text(info?.description || '', 4000),
        category: slugCategory(categories[0]),
        apiVersion: text(info?.version || version, 100),
        specFormat: 'openapi',
        specUrl,
        documentationUrl: safeHttpsUrl(detail?.externalDocs?.url || info?.externalDocs?.url),
        sourceUrl,
        logoUrl: logo,
        licenseName: text(license?.name, 160),
        licenseUrl: safeHttpsUrl(license?.url),
        rawMetadata: {
          apiKey,
          preferredVersion: api?.preferred || null,
          version,
          preferred,
          added: detail?.added || api?.added || null,
          updated: detail?.updated || null,
          categories,
          contact: info?.contact || null,
          termsOfService: safeHttpsUrl(info?.termsOfService),
          origin: origin ? { format: origin.format || null, url: safeHttpsUrl(origin.url) } : null
        }
      });
      if (entries.length >= MAX_CATALOG_ENTRIES) return entries;
    }
  }
  return entries;
}
async function readBoundedJson(response) {
  if (!response.ok) throw new Error('API catalog source returned HTTP ' + response.status);
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > MAX_CATALOG_BYTES) throw new Error('API catalog source exceeds import size limit');
  const reader = response.body?.getReader();
  if (!reader) throw new Error('API catalog source returned an empty body');
  const chunks = [];
  let size = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.byteLength;
    if (size > MAX_CATALOG_BYTES) {
      await reader.cancel();
      throw new Error('API catalog source exceeds import size limit');
    }
    chunks.push(part.value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder().decode(bytes)); }
  catch { throw new Error('API catalog source returned invalid JSON'); }
}
export async function importApisGuruCatalog(pool, actorId) {
  const pinned = await createPinnedFetch(CATALOG_URLS.apis_guru, 'api.apis.guru');
  let directory;
  try {
    const response = await pinned.fetch(CATALOG_URLS.apis_guru, {
      headers: { Accept: 'application/json', 'User-Agent': 'IO-API-Market-Catalog-Importer/1.0' },
      signal: AbortSignal.timeout(45000)
    });
    directory = await readBoundedJson(response);
  } finally { await pinned.close(); }
  const entries = normalizeApisGuruDirectory(directory);
  if (!entries.length) throw new Error('APIs.guru directory contained no valid OpenAPI specification URLs');
  const client = await pool.connect();
  let inserted = 0, updated = 0;
  try {
    await client.query('BEGIN');
    const source = (await client.query(
      "INSERT INTO marketplace_api_catalog_sources(source_key,display_name,source_url) VALUES('apis_guru','APIs.guru OpenAPI Directory',$1) ON CONFLICT(source_key) DO UPDATE SET last_error_code=NULL,updated_at=now() RETURNING id",
      [CATALOG_URLS.apis_guru]
    )).rows[0];
    for (let offset = 0; offset < entries.length; offset += 200) {
      const batch = entries.slice(offset, offset + 200);
      const values = [], params = [];
      for (const item of batch) {
        const base = params.length;
        params.push(source.id,item.sourceItemKey,item.providerName,item.name,item.description,item.category,item.apiVersion,item.specFormat,item.specUrl,item.documentationUrl,item.sourceUrl,item.logoUrl,item.licenseName,item.licenseUrl,JSON.stringify(item.rawMetadata));
        values.push('(' + params.slice(base).map((_,i) => '$' + (base+i+1)).join(',') + ')');
      }
      const sql = "INSERT INTO marketplace_api_catalog_entries(source_id,source_item_key,provider_name,name,description,category,api_version,spec_format,spec_url,documentation_url,source_url,logo_url,license_name,license_url,raw_metadata) VALUES " +
        values.join(',') +
        " ON CONFLICT(source_id,source_item_key) DO UPDATE SET provider_name=EXCLUDED.provider_name,name=EXCLUDED.name,description=EXCLUDED.description,category=EXCLUDED.category,api_version=EXCLUDED.api_version,spec_format=EXCLUDED.spec_format,spec_url=EXCLUDED.spec_url,documentation_url=EXCLUDED.documentation_url,source_url=EXCLUDED.source_url,logo_url=EXCLUDED.logo_url,license_name=EXCLUDED.license_name,license_url=EXCLUDED.license_url,raw_metadata=EXCLUDED.raw_metadata,last_seen_at=now(),updated_at=now() WHERE marketplace_api_catalog_entries.status NOT IN ('claimed','imported','rejected','suspended') RETURNING (xmax=0) AS inserted";
      const result = await client.query(sql,params);
      inserted += result.rows.filter(row => row.inserted).length;
      updated += result.rows.filter(row => !row.inserted).length;
    }
    await client.query("UPDATE marketplace_api_catalog_sources SET last_imported_at=now(),last_import_count=$2,last_error_code=NULL,updated_at=now() WHERE id=$1",[source.id,entries.length]);
    await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'marketplace.api_catalog_imported','api_catalog_source',$2,$3::jsonb)",[actorId,source.id,JSON.stringify({source:'apis_guru',discovered:entries.length,inserted,updated})]);
    await client.query('COMMIT');
    return { source: 'apis_guru', discovered: entries.length, inserted, updated };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}

const SPEC_CONTENT_TYPES = /^(application\/(json|[a-z0-9.+-]+\+json|octet-stream)|text\/plain)$/i;
export const SPEC_MAX_BYTES = 2 * 1024 * 1024;
export async function fetchCatalogOpenApiSpec(specUrl, { createFetch = createPinnedFetch, timeoutMs = 20000 } = {}) {
  const parsed = safeHttpsUrl(specUrl);
  if (!parsed) throw new Error('Catalog specification URL must use HTTPS');
  if (new URL(parsed).port) throw new Error('Catalog specification URL must use the default HTTPS port');
  if (new URL(parsed).search) throw new Error('Catalog specification URL cannot contain query parameters or embedded access tokens');
  const hostname = new URL(parsed).hostname.toLowerCase();
  const allowedHosts = [...new Set(['api.apis.guru','raw.githubusercontent.com','openapicatalog.com',...(process.env.MARKETPLACE_CATALOG_ALLOWED_HOSTS||'').split(',').map(host=>host.trim().toLowerCase()).filter(Boolean)])];
  if (!allowedHosts.includes(hostname)) throw new Error('This specification host is not enabled for automatic import');
  const pinned = await createFetch(parsed, allowedHosts.join(','));
  try {
    const response = await pinned.fetch(parsed, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (response.status >= 300 && response.status < 400) throw new Error('API specification source attempted a redirect; redirects are not followed');
    if (!response.ok) throw new Error('API specification source returned HTTP ' + response.status);
    const contentType = String(response.headers.get('content-type') || '').split(';')[0].trim();
    if (!SPEC_CONTENT_TYPES.test(contentType)) throw new Error('API specification source returned an unsupported content type');
    if (response.headers.get('content-encoding') && !/^(identity|gzip|br|deflate)$/i.test(response.headers.get('content-encoding'))) throw new Error('API specification uses an unsupported content encoding');
    const declared = Number(response.headers.get('content-length') || 0);
    if (declared > 2 * 1024 * 1024) throw new Error('API specification exceeds the 2 MB import limit');
    const reader = response.body?.getReader();
    if (!reader) throw new Error('API specification source returned an empty body');
    const chunks = [];
    let size = 0;
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 2 * 1024 * 1024) {
        await reader.cancel();
        throw new Error('API specification exceeds the 2 MB import limit');
      }
      chunks.push(part.value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    let document;
    try { document = JSON.parse(new TextDecoder().decode(bytes)); }
    catch { throw new Error('Only JSON OpenAPI and Swagger specifications can be automatically imported at this time'); }
    if (!document || typeof document !== 'object' || Array.isArray(document) ||
        !(document.openapi || String(document.swagger || '').startsWith('2.')) ||
        !document.paths || typeof document.paths !== 'object') {
      throw new Error('Imported document is not a supported OpenAPI 3.x or Swagger 2.x specification');
    }
    if (Object.keys(document.paths).length > 2000) throw new Error('API specification contains too many operations');
    return document;
  } finally {
    await pinned.close();
  }
}

async function readBoundedText(response, maxBytes = 10 * 1024 * 1024) {
  if (!response.ok) throw new Error('API catalog source returned HTTP ' + response.status);
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > maxBytes) throw new Error('API catalog index exceeds import size limit');
  const reader = response.body?.getReader();
  if (!reader) throw new Error('API catalog index returned an empty body');
  const chunks = [];
  let size = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.byteLength;
    if (size > maxBytes) { await reader.cancel(); throw new Error('API catalog index exceeds import size limit'); }
    chunks.push(part.value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder().decode(bytes);
}
export function normalizeOpenApiCatalogIndex(indexText) {
  if (typeof indexText !== 'string' || indexText.length > 10 * 1024 * 1024) throw new Error('Invalid OpenAPI Catalog index');
  const entries = [];
  const seen = new Set();
  let category = 'General';
  for (const line of indexText.split(/\r?\n/)) {
    const heading = /^##\s+(.+?)\s+\(\d+\)\s*$/.exec(line);
    if (heading) { category = text(heading[1], 80); continue; }
    const match = /^- \[([^\]]{1,200})\]\(https:\/\/openapicatalog\.com\/apis\/([a-z0-9-]{1,180})\) \(([^)\r\n]{1,160})\):\s*(.*)$/i.exec(line);
    if (!match) continue;
    const [, name, slug, provider, description] = match;
    if (seen.has(slug)) continue;
    seen.add(slug);
    entries.push({
      sourceItemKey: slug,
      providerName: text(provider, 160),
      name: text(name, 200),
      description: text(description, 4000),
      category: slugCategory(category),
      apiVersion: '',
      specFormat: /\.proto$/i.test(name) || /-proto(?:-|$)/i.test(slug) ? 'protobuf' : 'openapi',
      status: /\.proto$/i.test(name) || /-proto(?:-|$)/i.test(slug) ? 'unsupported' : 'discovered',
      specUrl: 'https://openapicatalog.com/apis/' + slug + '/openapi.json',
      documentationUrl: 'https://openapicatalog.com/apis/' + slug,
      sourceUrl: 'https://openapicatalog.com/apis/' + slug,
      logoUrl: null,
      licenseName: '',
      licenseUrl: null,
      rawMetadata: { catalog: 'OpenAPI Catalog', slug, provider }
    });
    if (entries.length >= MAX_CATALOG_ENTRIES) break;
  }
  return entries;
}
export async function importOpenApiCatalog(pool, actorId) {
  const pinned = await createPinnedFetch(CATALOG_URLS.openapi_catalog, 'openapicatalog.com');
  let entries;
  try {
    const response = await pinned.fetch(CATALOG_URLS.openapi_catalog, {
      headers: { Accept: 'text/plain', 'User-Agent': 'IO-API-Market-Catalog-Importer/1.0' },
      signal: AbortSignal.timeout(45000)
    });
    entries = normalizeOpenApiCatalogIndex(await readBoundedText(response));
  } finally { await pinned.close(); }
  const client = await pool.connect();
  let inserted = 0, updated = 0;
  try {
    await client.query('BEGIN');
    const source = (await client.query(
      "INSERT INTO marketplace_api_catalog_sources(source_key,display_name,source_url) VALUES('openapi_catalog','OpenAPI Catalog','https://openapicatalog.com/llms-full.txt') ON CONFLICT(source_key) DO UPDATE SET last_error_code=NULL,updated_at=now() RETURNING id"
    )).rows[0];
    for (let offset = 0; offset < entries.length; offset += 200) {
      const batch = entries.slice(offset, offset + 200);
      const values = [], params = [];
      for (const item of batch) {
        const base = params.length;
        params.push(source.id,item.sourceItemKey,item.providerName,item.name,item.description,item.category,item.apiVersion,item.specFormat,item.status,item.specUrl,item.documentationUrl,item.sourceUrl,item.logoUrl,item.licenseName,item.licenseUrl,JSON.stringify(item.rawMetadata));
        values.push('(' + params.slice(base).map((_,i) => '$' + (base+i+1)).join(',') + ')');
      }
      const sql = "INSERT INTO marketplace_api_catalog_entries(source_id,source_item_key,provider_name,name,description,category,api_version,spec_format,status,spec_url,documentation_url,source_url,logo_url,license_name,license_url,raw_metadata) VALUES " +
        values.join(',') +
        " ON CONFLICT(source_id,source_item_key) DO UPDATE SET provider_name=EXCLUDED.provider_name,name=EXCLUDED.name,description=EXCLUDED.description,category=EXCLUDED.category,api_version=EXCLUDED.api_version,spec_format=EXCLUDED.spec_format,status=EXCLUDED.status,spec_url=EXCLUDED.spec_url,documentation_url=EXCLUDED.documentation_url,source_url=EXCLUDED.source_url,logo_url=EXCLUDED.logo_url,license_name=EXCLUDED.license_name,license_url=EXCLUDED.license_url,raw_metadata=EXCLUDED.raw_metadata,last_seen_at=now(),updated_at=now() WHERE marketplace_api_catalog_entries.status NOT IN ('claimed','imported','rejected','suspended') RETURNING (xmax=0) AS inserted";
      const result = await client.query(sql,params);
      inserted += result.rows.filter(row => row.inserted).length;
      updated += result.rows.filter(row => !row.inserted).length;
    }
    await client.query("UPDATE marketplace_api_catalog_sources SET last_imported_at=now(),last_import_count=$2,last_error_code=NULL,updated_at=now() WHERE id=$1",[source.id,entries.length]);
    await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'marketplace.api_catalog_imported','api_catalog_source',$2,$3::jsonb)",[actorId,source.id,JSON.stringify({source:'openapi_catalog',discovered:entries.length,inserted,updated})]);
    await client.query('COMMIT');
    return { source: 'openapi_catalog', discovered: entries.length, inserted, updated };
  } catch (error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
}

export function modernizationPreview(modern) {
  return {
    transformVersion: modern.transformVersion, sourceFormat: modern.sourceFormat,
    sourceSha256: modern.sourceSha256, transformedSha256: modern.transformedSha256,
    scores: modern.scores, metrics: modern.metrics,
    changes: modern.changes.map(({ code, count }) => ({ code, count })),
    reviewRequired: modern.reviewRequired, reviewItems: modern.reviewItems.slice(0, 50),
    limitations: modern.limitations.slice(0, 20)
  };
}

export async function importOpenApiSpecUrl(pool, actorId, { specUrl, providerName = '', category = 'General' }, { fetchSpec = fetchCatalogOpenApiSpec } = {}) {
  const parsed = safeHttpsUrl(specUrl);
  if (!parsed) throw new Error('API specification URL must use HTTPS');
  const document = await fetchSpec(parsed);
  const license0 = document.info?.license || {};
  // Every direct import is audited and modernized before it becomes a catalog entry; a spec
  // that cannot be safely normalized is rejected rather than stored as a raw copy.
  const modern = modernizeOpenApi(document, { sourceName: 'manual_openapi', sourceUrl: new URL(parsed).origin, specUrl: parsed, licenseName: text(license0.name,160), licenseUrl: safeHttpsUrl(license0.url), category: slugCategory(category), name: text(document.info?.title,200) });
  const preview = modernizationPreview(modern);
  const info = document.info || {};
  const host = new URL(parsed).hostname;
  const provider = text(providerName,160) || host;
  const name = text(info.title,200) || host;
  const description = text(info.description,4000);
  const license = info.license || {};
  const itemKey = createHash('sha256').update(parsed).digest('hex');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const source = (await client.query(
      "INSERT INTO marketplace_api_catalog_sources(source_key,display_name,source_url) VALUES('manual_openapi','Direct OpenAPI Imports',$1) ON CONFLICT(source_key) DO UPDATE SET updated_at=now() RETURNING id",
      [new URL(parsed).origin]
    )).rows[0];
    const result = await client.query(
      "INSERT INTO marketplace_api_catalog_entries(source_id,source_item_key,provider_name,name,description,category,api_version,spec_format,spec_url,documentation_url,source_url,license_name,license_url,raw_metadata) VALUES($1,$2,$3,$4,$5,$6,$7,'openapi',$8,$9,$10,$11,$12,$13::jsonb) ON CONFLICT(source_id,source_item_key) DO UPDATE SET provider_name=EXCLUDED.provider_name,name=EXCLUDED.name,description=EXCLUDED.description,category=EXCLUDED.category,api_version=EXCLUDED.api_version,spec_url=EXCLUDED.spec_url,documentation_url=EXCLUDED.documentation_url,source_url=EXCLUDED.source_url,license_name=EXCLUDED.license_name,license_url=EXCLUDED.license_url,raw_metadata=EXCLUDED.raw_metadata,last_seen_at=now(),updated_at=now() WHERE marketplace_api_catalog_entries.status NOT IN ('claimed','imported','rejected','suspended') RETURNING id,status",
      [source.id,itemKey,provider,name,description,slugCategory(category),text(info.version,100),parsed,safeHttpsUrl(info.externalDocs?.url),new URL(parsed).origin,text(license.name,160),safeHttpsUrl(license.url),JSON.stringify({source:'manual_openapi',specUrl:parsed,servers:document.servers||[],pathCount:Object.keys(document.paths||{}).length,modernizationPreview:preview})]
    );
    await client.query("UPDATE marketplace_api_catalog_sources SET last_imported_at=now(),last_import_count=last_import_count+1,last_error_code=NULL,updated_at=now() WHERE id=$1",[source.id]);
    await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'marketplace.api_catalog_imported','api_catalog_source',$2,$3::jsonb)",[actorId,source.id,JSON.stringify({source:'manual_openapi',specUrl:parsed,listingId:result.rows[0]?.id||null,transformVersion:preview.transformVersion,scores:preview.scores,reviewRequired:preview.reviewRequired})]);
    await client.query('COMMIT');
    return {source:'manual_openapi',name,providerName:provider,status:result.rows[0]?.status||'already_claimed',catalogEntryId:result.rows[0]?.id||null,modernization:preview};
  } catch(error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
}
