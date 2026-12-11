import test from 'node:test';import assert from 'node:assert/strict';
import {validateRemoteEndpoint,validateSecretEnvName} from '../src/mcp/policy.js';
import {hashPassword,verifyPassword,hashToken,createSessionToken} from '../src/auth.js';
test('MCP endpoint allowlist and HTTPS policy',()=>{assert.equal(validateRemoteEndpoint('https://mcp.example.com/api','mcp.example.com').ok,true);assert.equal(validateRemoteEndpoint('https://evil.example/api','mcp.example.com').ok,false);assert.equal(validateRemoteEndpoint('http://mcp.example.com/api','mcp.example.com').ok,false);});
test('MCP endpoint rejects credentials and private IPs',()=>{assert.equal(validateRemoteEndpoint('https://u:p@mcp.example.com','mcp.example.com').ok,false);assert.equal(validateRemoteEndpoint('https://10.0.0.2/mcp','10.0.0.2').ok,false);});
test('secret references are constrained',()=>{assert.equal(validateSecretEnvName('MCP_SECRET_TELEGRAM'),true);assert.equal(validateSecretEnvName('DATABASE_URL'),false);});
test('password hashing and verification',async()=>{const h=await hashPassword('a-unique-password-longer-than-14');assert.equal(await verifyPassword('a-unique-password-longer-than-14',h),true);assert.equal(await verifyPassword('incorrect-password',h),false);});
test('session tokens are opaque and hashed',()=>{const t=createSessionToken();assert.ok(t.length>=40);assert.equal(hashToken(t).length,64);});
