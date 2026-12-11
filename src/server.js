import 'dotenv/config';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { pool, initDatabase } from './db.js';
import { McpRuntime } from './mcp/runtime.js';
import { validateRemoteEndpoint, validateSecretEnvName, assertPublicEndpoint } from './mcp/policy.js';
import { hashPassword, verifyPassword, hashToken, createSessionToken } from './auth.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = Fastify({ logger: { level: process.env.LOG_LEVEL || 'info' }, bodyLimit: 256 * 1024, trustProxy: process.env.TRUST_PROXY === 'true' });
const port = Number.parseInt(process.env.PORT || '3000', 10);
const host = process.env.HOST || '127.0.0.1';

const origins = (process.env.CORS_ORIGINS || '').split(',').map(x => x.trim()).filter(Boolean);
const runtime = new McpRuntime({ logger: app.log });

await app.register(helmet, { contentSecurityPolicy: false });
await app.register(cors, { origin(origin, cb) { if (!origin || origins.includes(origin)) return cb(null, true); cb(new Error('Origin not allowed'), false); }, methods: ['GET','POST','PATCH','DELETE'], allowedHeaders: ['Authorization','Content-Type'] });
await app.register(rateLimit, { max: 120, timeWindow: '1 minute' });
await app.register(fastifyStatic, { root: path.resolve(here, '../public'), prefix: '/' });

const publicApiPaths = new Set(['/api/v1/auth/login']);
app.decorateRequest('user', null);
app.addHook('onRequest', async (req,reply)=>{
 if(req.url==='/health'||!req.url.startsWith('/api/')||publicApiPaths.has(req.url.split('?')[0]))return;
 if(!pool)return reply.code(503).send({error:'Database-backed identity is required; configure DATABASE_URL'});
 const m=/^Bearer\\s+([A-Za-z0-9_-]{32,})$/i.exec(req.headers.authorization||'');
 if(!m)return reply.code(401).send({error:'Authentication required'});
 const {rows}=await pool.query('SELECT u.id,u.email,u.role FROM admin_sessions s JOIN admin_users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now() AND u.is_active=true',[hashToken(m[1])]);
 if(!rows[0])return reply.code(401).send({error:'Invalid or expired session'});
 req.user=rows[0];
});
app.addHook('preHandler',async(req,reply)=>{
 const path=req.url.split('?')[0];
 if(!path.startsWith('/api/')||publicApiPaths.has(path)||path==='/api/v1/auth/me'||path==='/api/v1/auth/logout')return;
 if(req.user?.role==='viewer'&&!['GET','HEAD'].includes(req.method))return reply.code(403).send({error:'Insufficient role'});
 if(path.startsWith('/api/v1/mcp/')&&!['owner','admin'].includes(req.user?.role))return reply.code(403).send({error:'Admin role required for MCP management'});
});
app.post('/api/v1/auth/login',{schema:{body:{type:'object',additionalProperties:false,required:['email','password'],properties:{email:{type:'string',format:'email',maxLength:254},password:{type:'string',minLength:1,maxLength:256}}}}},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is not configured'});
 const {rows}=await pool.query('SELECT id,email,role,password_hash FROM admin_users WHERE lower(email)=lower($1) AND is_active=true',[req.body.email]);
 if(!rows[0]||!(await verifyPassword(req.body.password,rows[0].password_hash)))return reply.code(401).send({error:'Invalid credentials'});
 const token=createSessionToken();
 await pool.query("INSERT INTO admin_sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '12 hours')",[rows[0].id,hashToken(token)]);
 return {token,tokenType:'Bearer',expiresIn:43200,user:{id:rows[0].id,email:rows[0].email,role:rows[0].role}};
});
app.get('/api/v1/auth/me',async req=>({user:req.user}));
app.post('/api/v1/auth/logout',async(req)=>{const m=/^Bearer\\s+([A-Za-z0-9_-]{32,})$/i.exec(req.headers.authorization||'');if(m)await pool.query('DELETE FROM admin_sessions WHERE token_hash=$1',[hashToken(m[1])]);return{success:true};});
app.get('/health', async () => {
  let database = 'not-configured';
  if (pool) { try { await pool.query('SELECT 1'); database = 'ok'; } catch { database = 'error'; } }
  return { status: database === 'error' ? 'degraded' : 'ok', database, service: 'ioapimarket-api', timestamp: new Date().toISOString() };
});
app.get('/api/v1/overview', async () => {
  const mcpConnections = pool ? Number((await pool.query('SELECT count(*)::int AS n FROM mcp_connections')).rows[0].n) : runtime.listConnections().length;
  return { service: 'IO API Market', environment: process.env.NODE_ENV || 'development', persistence: pool ? 'postgresql' : 'in-memory', mcpConnections, campaigns: { drafts: 0, pendingApproval: 0, published: 0 } };
});
app.get('/api/v1/mcp/connections', async () => ({ items: runtime.listConnections() }));

app.post('/api/v1/mcp/connections', { schema: { body: {
  type:'object', additionalProperties:false, required:['name','transport','endpoint'],
  properties:{ name:{type:'string',minLength:2,maxLength:80}, transport:{type:'string',enum:['streamable-http']}, endpoint:{type:'string',minLength:8,maxLength:500}, secretEnv:{type:'string',pattern:'^MCP_SECRET_[A-Z0-9_]{1,64}$'} }
}}}, async (req, reply) => {
  const { name, transport, endpoint, secretEnv } = req.body;
  const policy = validateRemoteEndpoint(endpoint, process.env.MCP_ALLOWED_HOSTS || '');
  if (!policy.ok) return reply.code(400).send({ error: policy.error });
  if (secretEnv && (!validateSecretEnvName(secretEnv) || !process.env[secretEnv])) return reply.code(400).send({ error: 'Secret reference must name a configured MCP_SECRET_* environment variable' });
  const id = randomUUID(), createdAt = new Date().toISOString();
  if (pool) {
    await pool.query('INSERT INTO mcp_connections (id,name,transport,endpoint,secret_ref,enabled,status) VALUES ($1,$2,$3,$4,$5,false,$6)', [id,name,transport,endpoint,secretEnv || null,'registered']);
  }
  const item = runtime.register({ id,name,transport,endpoint,secretEnv:secretEnv || null,createdAt,status:'registered',enabled:false });
  return reply.code(201).send(item);
});
app.post('/api/v1/mcp/connections/:id/connect', async (req, reply) => {
  try {
    const result = await runtime.connect(req.params.id);
    if (pool) await pool.query('UPDATE mcp_connections SET status=$1, enabled=true, updated_at=now() WHERE id=$2', ['connected',req.params.id]);
    return result;
  } catch (error) {
    req.log.warn({ err:error }, 'MCP connect failed');
    if (pool) await pool.query('UPDATE mcp_connections SET status=$1, enabled=false, updated_at=now() WHERE id=$2', ['error',req.params.id]).catch(()=>{});
    return reply.code(502).send({ error:'MCP connection failed', detail:'Remote MCP server unavailable or rejected initialization' });
  }
});
app.post('/api/v1/mcp/connections/:id/disconnect', async (req, reply) => {
  const ok = await runtime.disconnect(req.params.id);
  if (!ok) return reply.code(404).send({ error:'MCP connection not found' });
  if (pool) await pool.query('UPDATE mcp_connections SET status=$1, enabled=false, updated_at=now() WHERE id=$2', ['disconnected',req.params.id]);
  return { success:true };
});
app.get('/api/v1/mcp/connections/:id/tools', async (req, reply) => {
  const tools = runtime.getTools(req.params.id);
  if (!tools) return reply.code(404).send({ error:'MCP connection not found' });
  return { items:tools };
});
app.delete('/api/v1/mcp/connections/:id', async (req, reply) => {
  const exists = runtime.listConnections().some(x=>x.id===req.params.id);
  if (!exists) return reply.code(404).send({ error:'MCP connection not found' });
  await runtime.disconnect(req.params.id);
  if (pool) await pool.query('DELETE FROM mcp_connections WHERE id=$1',[req.params.id]);
  return { success:true };
});
app.setNotFoundHandler((req,reply)=>req.url.startsWith('/api/')?reply.code(404).send({error:'Not found'}):reply.code(404).type('text/plain').send('Not found'));
app.addHook('onClose', async()=>{ await runtime.closeAll(); if(pool) await pool.end(); });
try {
  if (pool) { await initDatabase(); const email=process.env.BOOTSTRAP_ADMIN_EMAIL,password=process.env.BOOTSTRAP_ADMIN_PASSWORD; if(email&&password){ const n=Number((await pool.query('SELECT count(*)::int AS n FROM admin_users')).rows[0].n); if(n===0)await pool.query("INSERT INTO admin_users(email,password_hash,role) VALUES(lower($1),$2,'owner')",[email,await hashPassword(password)]); } await loadConnections(); }
  await app.listen({ port, host });
} catch (error) { app.log.error(error); process.exit(1); }
