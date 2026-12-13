import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server = await readFile(new URL('../src/server.js', import.meta.url), 'utf8');

test('seller MCP registration does not accept shared platform secret references',()=>{
 const route=server.slice(server.indexOf("app.post('/api/v1/publisher/mcp-servers',"),server.indexOf("app.get('/api/v1/publisher/mcp-servers'"));
 assert.equal(route.includes('secretRef'),false);
 assert.ok(route.includes('VALUES($1,$2,$3,NULL,$4,$5,$6,$7,$8)'));
 assert.ok(route.includes('hasCredential:Boolean(encrypted)'));
});

test('seller MCP runtime never resolves seller credentials from process-wide secret references',()=>{
 assert.equal(server.includes('secretEnv:server.secret_ref'),false);
 assert.ok(server.includes('authToken=decryptMcpCredential'));
});


test('seller MCP connection diagnostics use a runtime session isolated from Buyer traffic',()=>{
 const route=server.slice(server.indexOf("app.post('/api/v1/publisher/mcp-servers/:id/test'"),server.indexOf("app.get('/api/v1/storefront/categories'"));
 assert.ok(route.includes("const connectionId='seller-mcp-test:'+server.id+':'+randomUUID()"));
 assert.equal(route.includes("const connectionId='seller-mcp:'+server.id"),false);
});


test('seller MCP diagnostic session is closed on success and failure',()=>{
 const route=server.slice(server.indexOf("app.post('/api/v1/publisher/mcp-servers/:id/test'"),server.indexOf("app.get('/api/v1/storefront/categories'"));
 assert.ok(route.includes('await runtime.dispose(connectionId);'));
 assert.ok(route.indexOf('await runtime.dispose(connectionId);') < route.indexOf("return {status:'connected'"));
 assert.ok(route.lastIndexOf('await runtime.dispose(connectionId);') > route.indexOf('} catch(error)'));
});


test('seller MCP diagnostic connections are disposed instead of retained in runtime registry',()=>{
 const route=server.slice(server.indexOf("app.post('/api/v1/publisher/mcp-servers/:id/test'"),server.indexOf("app.get('/api/v1/storefront/categories'"));
 assert.ok(route.includes('await runtime.dispose(connectionId);'));
 assert.equal(route.includes('await runtime.disconnect(connectionId);'),false);
 const runtimeSource=readFile(new URL('../src/mcp/runtime.js',import.meta.url),'utf8');
 return runtimeSource.then(source=>assert.match(source,/async dispose\(id\)[\s\S]*?#connections\.delete\(id\)/));
});
