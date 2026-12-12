import test from 'node:test';
import assert from 'node:assert/strict';
import { canReadMcpRegistry, canRequestTool, requiresHumanApproval, validateToolRequest } from '../src/mcp/permissions.js';

test('unconfigured permissions are denied by policy at the caller', () => {
  assert.equal(canRequestTool('operator', 'read'), true);
  assert.equal(canRequestTool('viewer', 'read'), false);
  assert.equal(canRequestTool('operator', 'publish'), false);
  assert.equal(canRequestTool('admin', 'publish'), true);
  assert.equal(canRequestTool('admin', 'admin'), false);
  assert.equal(canRequestTool('owner', 'admin'), true);
});
test('publish and admin tools always require approval', () => {
  assert.equal(requiresHumanApproval('publish', false), true);
  assert.equal(requiresHumanApproval('admin', false), true);
  assert.equal(requiresHumanApproval('read', true), true);
  assert.equal(requiresHumanApproval('read', false), false);
});
test('tool names and JSON arguments are bounded', () => {
  assert.equal(validateToolRequest('send_message', {}).ok, true);
  assert.equal(validateToolRequest('../send', {}).ok, false);
  assert.equal(validateToolRequest('send_message', []).ok, false);
  assert.equal(validateToolRequest('send_message', { payload: 'x'.repeat(66000) }).ok, false);
  assert.equal(validateToolRequest('send_message', { api_key: 'plaintext-secret' }).ok, false);
  assert.equal(validateToolRequest('send_message', { nested: { authorization: 'Bearer secret' } }).ok, false);
});

test('MCP registry visibility is read-only for operators and admins',()=>{assert.equal(canReadMcpRegistry('operator'),true);assert.equal(canReadMcpRegistry('admin'),true);assert.equal(canReadMcpRegistry('owner'),true);assert.equal(canReadMcpRegistry('viewer'),false);});
