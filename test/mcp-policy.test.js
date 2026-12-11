import test from 'node:test';
import assert from 'node:assert/strict';
import { validateRemoteEndpoint } from '../src/mcp/policy.js';

test('requires HTTPS', () => {
  assert.equal(validateRemoteEndpoint('http://example.com/mcp', 'example.com').ok, false);
});
test('requires explicit hostname allowlist', () => {
  assert.equal(validateRemoteEndpoint('https://example.com/mcp', '').ok, false);
});
test('rejects private and local hosts', () => {
  for (const host of ['localhost', '127.0.0.1', '10.0.0.2', '192.168.1.2', '169.254.1.1']) {
    assert.equal(validateRemoteEndpoint(`https://${host}/mcp`, host).ok, false);
  }
});
test('accepts allowlisted public HTTPS hostname', () => {
  assert.equal(validateRemoteEndpoint('https://mcp.example.com/mcp', 'mcp.example.com').ok, true);
});
test('rejects embedded credentials', () => {
  assert.equal(validateRemoteEndpoint('https://user:pass@example.com/mcp', 'example.com').ok, false);
});
