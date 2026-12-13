import test from 'node:test';
import assert from 'node:assert/strict';
import { validateRemoteEndpoint, validateSecretEnvName } from '../src/mcp/policy.js';
import { hashPassword, verifyPassword, hashToken, createSessionToken } from '../src/auth.js';

test('MCP endpoint allowlist and HTTPS policy', () => {
  assert.equal(validateRemoteEndpoint('https://mcp.example.com/api', 'mcp.example.com').ok, true);
  assert.equal(validateRemoteEndpoint('https://evil.example/api', 'mcp.example.com').ok, false);
  assert.equal(validateRemoteEndpoint('http://mcp.example.com/api', 'mcp.example.com').ok, false);
});
test('MCP endpoint rejects credentials and non-public literal addresses', () => {
  assert.equal(validateRemoteEndpoint('https://u:p@mcp.example.com', 'mcp.example.com').ok, false);
  for (const address of ['10.0.0.2', '192.0.0.8', '192.0.0.9', '192.0.0.170', '192.0.2.10', '198.18.0.1', '203.0.113.8', '::1', 'fc00::1', 'fe80::1', '2001:db8::1', '2001:2::1', '2001:20::1', '::ffff:127.0.0.1', '64:ff9b:1::1']) {
    const host = address.includes(':') ? `[${address}]` : address;
    assert.equal(validateRemoteEndpoint(`https://${host}/mcp`, host).ok, false, address);
  }
});
test('secret references are constrained', () => {
  assert.equal(validateSecretEnvName('MCP_SECRET_TELEGRAM'), true);
  assert.equal(validateSecretEnvName('DATABASE_URL'), false);
});
test('password hashing and verification', async () => {
  const h = await hashPassword('a-unique-password-longer-than-14');
  assert.equal(await verifyPassword('a-unique-password-longer-than-14', h), true);
  assert.equal(await verifyPassword('incorrect-password', h), false);
});
test('session tokens are opaque and hashed', () => {
  const token = createSessionToken();
  assert.ok(token.length >= 40);
  assert.equal(hashToken(token).length, 64);
});
