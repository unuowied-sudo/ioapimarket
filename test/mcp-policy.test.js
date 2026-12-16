import test from 'node:test';
import assert from 'node:assert/strict';
import { validateRemoteEndpoint, assertPublicEndpoint, createPinnedFetch } from '../src/mcp/policy.js';

test('remote endpoint allowlist rejects unregistered hosts and private literal addresses',()=>{
  assert.equal(validateRemoteEndpoint('https://example.com/mcp','').ok,false);
  assert.equal(validateRemoteEndpoint('https://127.0.0.1/mcp','127.0.0.1').ok,false);
  assert.equal(validateRemoteEndpoint('https://10.0.0.8/mcp','10.0.0.8').ok,false);
  assert.equal(validateRemoteEndpoint('https://192.0.2.1/mcp','192.0.2.1').ok,false);
  assert.equal(validateRemoteEndpoint('https://192.2.1.1/mcp','192.2.1.1').ok,true);
  assert.equal(validateRemoteEndpoint('https://example.com/mcp','example.com').ok,true);
});

test('public IP endpoint can be validated without a second DNS lookup',async()=>{
  const endpoint=await assertPublicEndpoint('https://1.1.1.1/mcp','1.1.1.1');
  assert.equal(endpoint.hostname,'1.1.1.1');
});

test('pinned fetch rejects requests that escape the registered origin',async()=>{
  const pinned=await createPinnedFetch('https://1.1.1.1/mcp','1.1.1.1');
  try {
    await assert.rejects(async()=>pinned.fetch('https://example.com/steal'),/escaped the pinned endpoint origin/);
  } finally {
    await pinned.close();
  }
});

test('pinned fetch uses an explicit DNS lookup callback and rejects redirects',async()=>{
  const policySource=await (await import('node:fs/promises')).readFile(new URL('../src/mcp/policy.js',import.meta.url),'utf8');
  assert.match(policySource,/connect:\s*\{\s*lookup\(hostname, options, callback\)/);
  assert.match(policySource,/callback\(null, selected\.address, selected\.family\)/);
  assert.match(policySource,/redirect: 'error'/);
  assert.match(policySource,/Outbound hostname does not match the pinned endpoint/);
});

test('MCP and OpenAPI outbound clients both use the pinned fetch implementation',async()=>{
  const fs=await import('node:fs/promises');
  const runtime=await fs.readFile(new URL('../src/mcp/runtime.js',import.meta.url),'utf8');
  const buyer=await fs.readFile(new URL('../src/marketplace/buyer-mcp.js',import.meta.url),'utf8');
  assert.match(runtime,/createPinnedFetch\(item\.endpoint/);
  assert.match(runtime,/fetch:\s*pinned\.fetch/);
  assert.match(buyer,/createFetch = createPinnedFetch/);
  assert.match(buyer,/createFetch\(listing\.base_url/);
  assert.match(buyer,/pinned\.fetch\(url/);
  assert.match(buyer,/await pinned\.close\(\)/);
});

test('IPv6 classification accepts public global unicast and rejects private or special ranges',()=>{
  assert.equal(validateRemoteEndpoint('https://[2606:4700:10::6814:2d39]/mcp','[2606:4700:10::6814:2d39]').ok,true);
  assert.equal(validateRemoteEndpoint('https://[fc00::1]/mcp','[fc00::1]').ok,false);
  assert.equal(validateRemoteEndpoint('https://[fe80::1]/mcp','[fe80::1]').ok,false);
  assert.equal(validateRemoteEndpoint('https://[2001:4860:4860::8888]/mcp','[2001:4860:4860::8888]').ok,true);
  assert.equal(validateRemoteEndpoint('https://[2001:db8::1]/mcp','[2001:db8::1]').ok,false);
});
