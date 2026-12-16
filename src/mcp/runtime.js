import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createPinnedFetch, sellerHostPolicy } from './policy.js';

export class McpRuntime {
  #connections = new Map();
  #sessions = new Map();
  #connectPromises = new Map();
  #logger;
  constructor({ logger }) { this.#logger = logger; }

  register(connection) {
    const existing = this.#connections.get(connection.id);
    if (existing) {
      Object.assign(existing, connection, { tools: [], status: 'registered', enabled: false });
      return this.#public(existing);
    }
    this.#connections.set(connection.id, { ...connection, tools: [], status: 'registered', enabled: false });
    return this.#public(this.#connections.get(connection.id));
  }

  async sync(connection) {
    const existing = this.#connections.get(connection.id);
    if (!existing) return this.register(connection);
    const changed = existing.endpoint !== connection.endpoint
      || existing.transport !== connection.transport
      || existing.authToken !== connection.authToken
      || existing.secretEnv !== connection.secretEnv;
    if (changed) {
      const pending = this.#connectPromises.get(connection.id);
      if (pending) { try { await pending; } catch {} }
      await this.disconnect(connection.id);
      Object.assign(existing, connection, { tools: [], status: 'registered', enabled: false });
    } else {
      existing.name = connection.name;
    }
    return this.#public(existing);
  }

  listConnections() { return [...this.#connections.values()].map(item => this.#public(item)); }

  getTools(id) {
    const item = this.#connections.get(id);
    return item ? item.tools.map(tool => ({
      name: tool.name, description: tool.description || '', inputSchema: tool.inputSchema || {}
    })) : null;
  }

  async connect(id) {
    const pending = this.#connectPromises.get(id);
    if (pending) return pending;
    const attempt = this.#connect(id);
    this.#connectPromises.set(id, attempt);
    try { return await attempt; }
    finally { if (this.#connectPromises.get(id) === attempt) this.#connectPromises.delete(id); }
  }

  async #connect(id) {
    const item = this.#connections.get(id);
    if (!item) throw new Error('Connection not found');
    // Resolve once, reject every non-public answer, and pin the validated set
    // into the actual TCP connector. TLS still validates against the URL hostname.
    await this.disconnect(id);

    const headers = new Headers();
    if (item.authToken) {
      headers.set('Authorization', `Bearer ${item.authToken}`);
    } else if (item.secretEnv) {
      const secret = process.env[item.secretEnv];
      if (typeof secret !== 'string' || !secret.length) throw new Error('MCP server secret reference is not configured');
      headers.set('Authorization', `Bearer ${secret}`);
    }
    // Seller MCP servers may live on any public HTTPS host; platform connections keep the operator allowlist.
    const sellerConnection = String(id).startsWith('seller-mcp:') || String(id).startsWith('seller-mcp-test:');
    const pinned = await createPinnedFetch(item.endpoint, sellerConnection ? sellerHostPolicy(process.env.MCP_ALLOWED_HOSTS) : (process.env.MCP_ALLOWED_HOSTS || ''));
    let client;
    try {
      const transport = new StreamableHTTPClientTransport(pinned.url, {
        requestInit: { headers },
        fetch: pinned.fetch
      });
      client = new Client(
        { name: 'ioapimarket', version: '0.2.0' },
        { versionNegotiation: { mode: 'auto' } }
      );
      await client.connect(transport);
      const discovered = await client.listTools();
      const tools = Array.isArray(discovered.tools) ? discovered.tools : [];
      this.#sessions.set(id, { client, transport, closePinned: pinned.close });
      item.tools = tools.map(tool => ({
        name: tool.name, description: tool.description || '', inputSchema: tool.inputSchema || {}
      }));
      item.status = 'connected';
      item.enabled = true;
      item.lastConnectedAt = new Date().toISOString();
      return { connection: this.#public(item), tools: this.getTools(id) };
    } catch (error) {
      await client?.close().catch(() => {});
      await pinned.close().catch(() => {});
      item.status = 'error';
      item.enabled = false;
      item.lastErrorAt = new Date().toISOString();
      throw error;
    }
  }

  async callTool(id, name, args, { timeoutMs = 30_000 } = {}) {
    const item = this.#connections.get(id);
    const session = this.#sessions.get(id);
    if (!item || !session || !item.enabled || item.status !== 'connected') throw new Error('MCP connection is not active');
    if (!item.tools.some(tool => tool.name === name)) throw new Error('Tool was not discovered on this connection');
    const timeout = Math.min(Math.max(Number(timeoutMs) || 30_000, 1_000), 120_000);
    // Use the SDK request timeout so cancellation is propagated through the
    // Streamable HTTP transport. Do not wrap in Promise.race: that would leave
    // the upstream request running while metering might incorrectly refund it.
    return session.client.callTool({ name, arguments: args }, { timeout });
  }

  async deactivate(id) {
    const pending = this.#connectPromises.get(id);
    if (pending) { try { await pending; } catch {} }
    const disconnected = await this.disconnect(id);
    const item = this.#connections.get(id);
    if (item) item.tools = [];
    return disconnected;
  }

  async disconnect(id) {
    const session = this.#sessions.get(id);
    const item = this.#connections.get(id);
    if (!item) return false;
    if (session) {
      await session.client.close().catch(error => this.#logger.warn({ err: error }, 'MCP close failed'));
      await session.closePinned?.().catch(error => this.#logger.warn({ err: error }, 'MCP pinned dispatcher close failed'));
      this.#sessions.delete(id);
    }
    item.status = 'disconnected';
    item.enabled = false;
    item.tools = [];
    return true;
  }

  async dispose(id) {
    const pending = this.#connectPromises.get(id);
    if (pending) { try { await pending; } catch {} }
    await this.disconnect(id);
    this.#connections.delete(id);
    this.#sessions.delete(id);
    this.#connectPromises.delete(id);
  }

  async closeAll() {
    await Promise.all([...this.#sessions.keys()].map(id => this.disconnect(id)));
  }

  #public(item) {
    const { secretEnv, authToken, ...safe } = item;
    return { ...safe, hasSecretReference: Boolean(secretEnv || authToken) };
  }
}
