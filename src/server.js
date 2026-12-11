import 'dotenv/config';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { createHash, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = Fastify({
  logger: { level: process.env.LOG_LEVEL || 'info' },
  bodyLimit: 256 * 1024,
  trustProxy: process.env.TRUST_PROXY === 'true'
});

const port = Number.parseInt(process.env.PORT || '3000', 10);
const host = process.env.HOST || '127.0.0.1';
const adminToken = process.env.ADMIN_API_TOKEN || '';
const allowedOrigins = (process.env.CORS_ORIGINS || '')
  .split(',').map(v => v.trim()).filter(Boolean);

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
await app.register(fastifyStatic, {
  root: path.resolve(here, '../public'),
  prefix: '/'
});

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
  const header = request.headers.authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match || !tokenMatches(match[1], adminToken)) {
    return reply.code(401).send({ error: 'Unauthorized' });
  }
});

const mcpConnections = [];
app.get('/health', async () => ({
  status: 'ok',
  service: 'ioapimarket-api',
  timestamp: new Date().toISOString()
}));

app.get('/api/v1/overview', async () => ({
  service: 'IO API Market',
  environment: process.env.NODE_ENV || 'development',
  mcpConnections: mcpConnections.length,
  campaigns: { drafts: 0, pendingApproval: 0, published: 0 },
  note: 'Persistence and live MCP execution are scheduled for subsequent milestones.'
}));

app.get('/api/v1/mcp/connections', async () => ({
  items: mcpConnections.map(({ secret, ...safe }) => safe)
}));

app.post('/api/v1/mcp/connections', {
  schema: {
    body: {
      type: 'object',
      additionalProperties: false,
      required: ['name', 'transport', 'endpoint'],
      properties: {
        name: { type: 'string', minLength: 2, maxLength: 80 },
        transport: { type: 'string', enum: ['streamable-http', 'sse', 'stdio'] },
        endpoint: { type: 'string', minLength: 1, maxLength: 500 },
        enabled: { type: 'boolean', default: false }
      }
    }
  }
}, async (request, reply) => {
  const { name, transport, endpoint, enabled = false } = request.body;
  if (transport !== 'stdio') {
    let parsed;
    try { parsed = new URL(endpoint); } catch {
      return reply.code(400).send({ error: 'Invalid MCP endpoint URL' });
    }
    if (parsed.protocol !== 'https:') {
      return reply.code(400).send({ error: 'Remote MCP endpoints must use HTTPS' });
    }
    if (parsed.username || parsed.password) {
      return reply.code(400).send({ error: 'Credentials must not be embedded in endpoint URLs' });
    }
  }
  const item = {
    id: crypto.randomUUID(),
    name, transport, endpoint, enabled: false,
    status: 'registered-not-connected',
    createdAt: new Date().toISOString()
  };
  // Connections are deliberately registered disabled until a future runtime validates
  // transport, permissions, network policy and secret references.
  mcpConnections.push(item);
  return reply.code(201).send(item);
});

app.setNotFoundHandler((request, reply) => {
  if (request.url.startsWith('/api/')) return reply.code(404).send({ error: 'Not found' });
  return reply.code(404).type('text/plain').send('Not found');
});

app.addHook('onClose', async () => {});
try {
  await app.listen({ port, host });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
