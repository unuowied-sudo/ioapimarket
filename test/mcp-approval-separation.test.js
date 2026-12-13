import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server = await readFile(new URL('../src/server.js', import.meta.url), 'utf8');

test('MCP approval execution requires an executor different from the reviewer', () => {
  const start = server.indexOf("app.post('/api/v1/mcp/approvals/:id/execute'");
  const end = server.indexOf("\n});", start);
  assert.ok(start >= 0 && end > start, 'approval execution route exists');
  const route = server.slice(start, end);
  assert.match(route, /reviewed_by<>\$2/);
  assert.match(route, /\[req\.params\.id,req\.user\.id\]/);
});

test('MCP approval review and execution remain owner/admin protected by global policy', async () => {
  const { roleAccessDenial } = await import('../src/authz.js');
  for (const path of ['/api/v1/mcp/approvals', '/api/v1/mcp/approvals/123/review', '/api/v1/mcp/approvals/123/execute']) {
    for (const role of ['operator', 'viewer', 'seller', 'buyer', undefined]) {
      assert.notEqual(roleAccessDenial({ role, method: 'POST', path }), null, role + ' ' + path);
    }
    assert.equal(roleAccessDenial({ role: 'owner', method: 'POST', path }), null);
    assert.equal(roleAccessDenial({ role: 'admin', method: 'POST', path }), null);
  }
});
