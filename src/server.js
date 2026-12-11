import 'dotenv/config';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { createHash, timingSafeEqual, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { McpRuntime } from './mcp/runtime.js';
import { validateRemoteEndpoint } from './mcp/policy.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = Fastify({
  logger: { level: process.env.LOG_LEVEL || 'info' },
  bodyLimit: 256 * 1024,
  trustProxy: process.env.TRUST_PROXY === 'true'
});
const port = Number.parseInt(process.env.PORT || '3000', 10);
const host = process.env.HOST || '127.0.0.1';
const adminToken = process.env.ADMIN_API_TOKEN || '';
const allowedOrigins = (process.env.CORS_ORIGINS || '').split(',').map(v => v.trim()).filter(Boolean);
const runtime = new McpRuntime({ logger: app.log });

await app.register(helmet, { contentSecurityPolicy: false });
await app.register(cors, {
  origin(origin, cb) {
    if (!origin || allowedOrigins.includes(origin)) return cb(null, true);
    return cb(new Error('Origin not allowed'), false);
  },
  methods: ['GET', 'POST', 'PATCH', 'DELETE'],
  allowedHeaders: ['Authorization', 'Content-Type']
});
await app.register(rateLimit, { max: 120, timeWindow: '1 minute' });
await app.register(fastifyStatic, { root: path.resolve(here, '../public'), prefix: '/' });

function tokenMatches(provided, expected) {
  if (!provided || !expected) return false;
  const a = createHash('sha256').update(provided).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

app.addHook('onRequest', async (request, reply) => {
  if (request.url === '/health' || !request.url.startsWith('/api/')) return;
  if (!adminToken || adminToken === 'replace-with-a-long-random-secret') {
    request.log.error('Admin API token is not configured securely');
    return reply.code(503).send({ error: 'Admin API is not configured' });
  }
  const match = /^Bearer\s+(.+)$/i.exec(request.headers.authorization || '');
  if (!match || !tokenMatches(match[1], adminToken)) return reply.code(401).send({ error: 'Unauthorized' });
});

app.get('/health', async () => ({ status: 'ok', service: 'ioapimarket-api', timestamp: new Date().toISOString() }));
app.get('/api/v1/overview', async () => ({
  service: 'IO API Market',
  environment: process.env.NODE_ENV || 'development',
  mcpConnections: runtime.listConnections().length,
  campaigns: { drafts: 0, pendingApproval: 0, published: 0 },
  note: 'Remote MCP connection and tool discovery are enabled; persistence and campaign execution are subsequent milestones.'
}));

app.get('/api/v1/mcp/connections', async () => ({ items: runtime.listConnections() }));

app.post('/api/v1/mcp/connections', {
  schema: { body: {
    type: 'object', additionalProperties: false, required: ['name', 'transport', 'endpoint'],
    properties: {
      name: { type: 'string', minLength: 2, maxLength: 80 },
      transport: { type: 'string', enum: ['streamable-http'] },
      endpoint: { type: 'string', minLength: 8, maxLength: 500 },
      secretEnv: { type: 'string', pattern: '^MCP_SECRET_[A-Z0-9_]{1,64}
    }
  } }
}, async (request, reply) => {
  const { name, transport, endpoint, secretEnv } = request.body;
  const check = validateRemoteEndpoint(endpoint, process.env.MCP_ALLOWED_HOSTS || '');
  if (!check.ok) return reply.code(400).send({ error: check.error });
  if (secretEnv && !process.env[secretEnv]) return reply.code(400).send({ error: 'Referenced secret environment variable is not configured' });
  const item = runtime.register({
    id: randomUUID(), name, transport, endpoint, secretEnv: secretEnv || null,
    enabled: false, status: 'registered', tools: [], createdAt: new Date().toISOString()
  });
  return reply.code(201).send(item);
});

app.post('/api/v1/mcp/connections/:id/connect', async (request, reply) => {
  try {
    const result = await runtime.connect(request.params.id);
    return { connection: result.connection, tools: result.tools };
  } catch (error) {
    request.log.warn({ err: error }, 'MCP connection attempt failed');
    return reply.code(502).send({ error: 'MCP connection failed', detail: error.publicMessage || 'Remote server unavailable or rejected initialization' });
  }
});

app.post('/api/v1/mcp/connections/:id/disconnect', async (request, reply) => {
  const ok = await runtime.disconnect(request.params.id);
  if (!ok) return reply.code(404).send({ error: 'MCP connection not found' });
  return { success: true };
});

app.get('/api/v1/mcp/connections/:id/tools', async (request, reply) => {
  const result = runtime.getTools(request.params.id);
  if (!result) return reply.code(404).send({ error: 'MCP connection not found' });
  return { items: result };
});

app.setNotFoundHandler((request, reply) => {
  if (request.url.startsWith('/api/')) return reply.code(404).send({ error: 'Not found' });
  return reply.code(404).type('text/plain').send('Not found');
});
app.addHook('onClose', async () => runtime.closeAll());

try { await app.listen({ port, host }); }
catch (err) { app.log.error(err); process.exit(1); }
 }
    }
  } }
}, async (request, reply) => {
  const { name, transport, endpoint, secretEnv } = request.body;
  const check = validateRemoteEndpoint(endpoint, process.env.MCP_ALLOWED_HOSTS || '');
  if (!check.ok) return reply.code(400).send({ error: check.error });
  if (secretEnv && !process.env[secretEnv]) return reply.code(400).send({ error: 'Referenced secret environment variable is not configured' });
  const item = runtime.register({
    id: randomUUID(), name, transport, endpoint, secretEnv: secretEnv || null,
    enabled: false, status: 'registered', tools: [], createdAt: new Date().toISOString()
  });
  return reply.code(201).send(item);
});

app.post('/api/v1/mcp/connections/:id/connect', async (request, reply) => {
  try {
    const result = await runtime.connect(request.params.id);
    return { connection: result.connection, tools: result.tools };
  } catch (error) {
    request.log.warn({ err: error }, 'MCP connection attempt failed');
    return reply.code(502).send({ error: 'MCP connection failed', detail: error.publicMessage || 'Remote server unavailable or rejected initialization' });
  }
});

app.post('/api/v1/mcp/connections/:id/disconnect', async (request, reply) => {
  const ok = await runtime.disconnect(request.params.id);
  if (!ok) return reply.code(404).send({ error: 'MCP connection not found' });
  return { success: true };
});

app.get('/api/v1/mcp/connections/:id/tools', async (request, reply) => {
  const result = runtime.getTools(request.params.id);
  if (!result) return reply.code(404).send({ error: 'MCP connection not found' });
  return { items: result };
});

app.setNotFoundHandler((request, reply) => {
  if (request.url.startsWith('/api/')) return reply.code(404).send({ error: 'Not found' });
  return reply.code(404).type('text/plain').send('Not found');
});
app.addHook('onClose', async () => runtime.closeAll());

try { await app.listen({ port, host }); }
catch (err) { app.log.error(err); process.exit(1); }
