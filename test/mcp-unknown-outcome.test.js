import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server = await readFile(new URL('../src/server.js', import.meta.url), 'utf8');
const runtime = await readFile(new URL('../src/mcp/runtime.js', import.meta.url), 'utf8');
const refunds = await readFile(new URL('../src/marketplace/refunds.js', import.meta.url), 'utf8');

test('remote MCP timeout is bounded and configured from the listing', () => {
  assert.match(runtime, /callTool\(\{ name, arguments: args \}, \{ timeout \}\)/);
  assert.match(server, /runtime\.callTool\(tool\.remoteConnectionId,tool\.remoteToolName,args,\{timeoutMs:tool\.listing\?\.timeout_ms\}\)/);
});

test('remote MCP transport errors and tool-level errors remain unresolved until reconciliation', () => {
  assert.match(server, /if\(result\?\.isError\)\{\s*outcome=tool\.remoteConnectionId\?'unknown':'failure'/);
  assert.match(server, /outcome=tool\.remoteConnectionId\?'unknown':'failure'/);
  assert.match(server, /status='unknown'.*WHERE id=\$1 AND status='processing'/);
  assert.match(server, /unknownReason\|\|'Upstream outcome could not be confirmed\.'/);
  assert.match(server, /outcome==='unknown'\?\{jsonrpc:'2\.0',id,error:\{code:-32006/);
  assert.match(refunds, /i\.usage_id=j\.usage_id AND i\.status='unknown'/);
});

test('manual refund decision reconciles usage outcome and quota in the same transaction', () => {
  assert.match(server, /UPDATE marketplace_buyer_tool_usage SET outcome=\$1 WHERE id=\$2 AND outcome='pending' RETURNING id/);
  assert.match(server, /if\(outcome==='failure'\)await client\.query\("UPDATE api_purchase_entitlements SET calls_used=GREATEST\(calls_used-1,0\)/);
  assert.match(server, /if\(!usage\.rowCount\).*Usage is no longer pending/s);
});
