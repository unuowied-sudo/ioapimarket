import { assertPublicEndpoint } from '../mcp/policy.js';

const HTTP_METHODS = new Set(['get','post','put','patch','delete']);
const safeName = value => String(value).replace(/[^a-zA-Z0-9_.-]/g,'_').slice(0,96);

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
        if (parameter.in === 'header' && /^(authorization|host|cookie|content-length|connection)$/i.test(parameter.name)) continue;
        properties[parameter.name] = parameter.schema || { type:'string' };
        if (parameter.required || parameter.in === 'path') required.push(parameter.name);
      }
      const bodySchema = operation.requestBody?.content?.['application/json']?.schema;
      if (bodySchema) properties.body = bodySchema;
      const name = safeName(listing.slug + '__' + operationId);
      tools.push({
        name, description: String(operation.summary || operation.description || (method.toUpperCase() + ' ' + path)).slice(0,1000),
        inputSchema: { type:'object', properties, required, additionalProperties:false },
        method: method.toUpperCase(), path, parameters
      });
    }
  }
  return tools;
}

export function validateOpenApiToolArgs(tool,args={}) {
  if(!args||typeof args!=='object'||Array.isArray(args))return {ok:false,error:'Tool arguments must be an object'};
  const allowed=new Set(Object.keys(tool.inputSchema?.properties||{}));
  if(Object.keys(args).some(key=>!allowed.has(key)))return {ok:false,error:'Unknown tool argument'};
  if((tool.inputSchema?.required||[]).some(key=>!Object.hasOwn(args,key)))return {ok:false,error:'Missing required tool argument'};
  return {ok:true};
}

export async function callOpenApiTool(listing, tool, args = {}) {
  const safeBase = await assertPublicEndpoint(listing.base_url, process.env.MARKETPLACE_UPSTREAM_ALLOWED_HOSTS || '');
  const path = tool.path.replace(/\{([^}]+)\}/g, (_, key) => {
    const value = args[key];
    if (value === undefined || value === null) throw new Error('Missing path parameter: ' + key);
    return encodeURIComponent(String(value));
  });
  const basePath = safeBase.pathname.replace(/\/$/,'');
  const target = new URL(path.replace(/^\//,''), safeBase.origin + basePath + '/');
  if (target.origin !== safeBase.origin || !(target.pathname === basePath || target.pathname.startsWith(basePath + '/'))) {
    throw new Error('OpenAPI operation escaped the registered upstream base path');
  }
  const headers = new Headers({ Accept:'application/json' });
  const url = new URL(target);
  let body;
  for (const parameter of tool.parameters) {
    if (!Object.hasOwn(args, parameter.name)) continue;
    const value = args[parameter.name];
    if (parameter.in === 'query') url.searchParams.set(parameter.name,String(value));
    if (parameter.in === 'header') headers.set(parameter.name,String(value));
  }
  if (Object.hasOwn(args,'body')) { headers.set('Content-Type','application/json'); body=JSON.stringify(args.body); }
  if (listing.upstream_auth_ref) {
    const secret = process.env[listing.upstream_auth_ref];
    if (!secret) throw new Error('Seller upstream credential is not configured');
    headers.set('Authorization','Bearer ' + secret);
  }
  const response = await fetch(url, {
    method:tool.method, headers, body:['GET','HEAD'].includes(tool.method)?undefined:body,
    redirect:'error', signal:AbortSignal.timeout(Math.min(Math.max(Number(listing.timeout_ms)||15000,1000),120000))
  });
  const reader=response.body?.getReader();
  let text='';
  if(reader){
    const decoder=new TextDecoder();let total=0;
    while(true){
      const chunk=await reader.read();if(chunk.done)break;
      total+=chunk.value.byteLength;
      if(total>1024*1024){await reader.cancel();throw new Error('Upstream response exceeded 1 MB');}
      text+=decoder.decode(chunk.value,{stream:true});
    }
    text+=decoder.decode();
  }
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = { text:text.slice(0,16000) }; }
  return { isError:!response.ok, structuredContent:data, content:[{type:'text',text:JSON.stringify({status:response.status,data}).slice(0,16000)}] };
}
