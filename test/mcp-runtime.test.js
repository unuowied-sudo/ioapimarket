import test from 'node:test';
import assert from 'node:assert/strict';
import { McpRuntime } from '../src/mcp/runtime.js';
import { readFile } from 'node:fs/promises';

const logger = { warn() {} };

test('MCP runtime sync refreshes changed endpoint and credentials without exposing secrets', async () => {
  const runtime = new McpRuntime({ logger });
  runtime.register({
    id: 'seller-mcp:1',
    name: 'Seller MCP 1',
    transport: 'streamable-http',
    endpoint: 'https://old.example/mcp',
    authToken: 'old-secret'
  });

  const updated = await runtime.sync({
    id: 'seller-mcp:1',
    name: 'Seller MCP 1',
    transport: 'streamable-http',
    endpoint: 'https://new.example/mcp',
    authToken: 'new-secret'
  });

  assert.equal(updated.endpoint, 'https://new.example/mcp');
  assert.equal(updated.status, 'registered');
  assert.equal(updated.enabled, false);
  assert.equal(updated.hasSecretReference, true);
  assert.equal(Object.hasOwn(updated, 'authToken'), false);
  assert.deepEqual(runtime.getTools('seller-mcp:1'), []);
});

test('MCP runtime sync preserves an unchanged registration and updates its display name', async () => {
  const runtime = new McpRuntime({ logger });
  runtime.register({
    id: 'seller-mcp:2',
    name: 'Old name',
    transport: 'streamable-http',
    endpoint: 'https://same.example/mcp',
    secretEnv: 'MCP_SECRET_SELLER'
  });
  const updated = await runtime.sync({
    id: 'seller-mcp:2',
    name: 'Updated display name',
    transport: 'streamable-http',
    endpoint: 'https://same.example/mcp',
    secretEnv: 'MCP_SECRET_SELLER'
  });
  assert.equal(updated.name, 'Updated display name');
  assert.equal(updated.status, 'registered');
  assert.equal(updated.hasSecretReference, true);
});

test('remote MCP calls use bounded SDK request timeouts and propagate configured listing timeout', async () => {
  const runtimeSource = await readFile(new URL('../src/mcp/runtime.js', import.meta.url), 'utf8');
  const serverSource = await readFile(new URL('../src/server.js', import.meta.url), 'utf8');
  assert.match(runtimeSource, /callTool\(\{ name, arguments: args \}, \{ timeout \}\)/);
  assert.match(runtimeSource, /Math\.min\(Math\.max\(Number\(timeoutMs\) \|\| 30_000, 1_000\), 120_000\)/);
  assert.match(serverSource, /runtime\.callTool\(tool\.remoteConnectionId,tool\.remoteToolName,args,\{timeoutMs:tool\.listing\?\.timeout_ms\}\)/);
});


test('remote MCP listing timeout is retained on the discovered buyer tool',()=>{
 const serverSource = readFile(new URL('../src/server.js', import.meta.url), 'utf8');
 return serverSource.then(source=>{
  const start=source.indexOf('async function buyerTools');
  const end=source.indexOf("app.get('/api/v1/customers/orders'",start);
  const buyerToolsSource=source.slice(start,end);
  assert.match(buyerToolsSource,/listing,remoteConnectionId:connectionId/);
  assert.match(source,/runtime\.callTool\(tool\.remoteConnectionId,tool\.remoteToolName,args,\{timeoutMs:tool\.listing\?\.timeout_ms\}\)/);
 });
});
