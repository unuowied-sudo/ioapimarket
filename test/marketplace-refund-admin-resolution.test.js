import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const start=server.indexOf("app.post('/api/v1/admin/marketplace-refunds/:usageId/resolve'");
const end=server.indexOf("\napp.setNotFoundHandler",start);
const route=server.slice(start,end);

test('manual review can retry a confirmed failed refund after the worker exhausts attempts',()=>{
 assert.match(route,/SELECT id,outcome FROM marketplace_buyer_tool_usage WHERE id=\$1 FOR UPDATE/);
 assert.match(route,/else if\(usage\.outcome==='failure'\)/);
 assert.match(route,/if\(req\.body\.decision!=='refund'\)/);
 assert.match(route,/status='pending'/);
});

test('allowance is decremented only when an unknown outcome is first confirmed failed',()=>{
 assert.match(route,/if\(usage\.outcome==='pending'\)/);
 assert.match(route,/UPDATE api_purchase_entitlements SET calls_used=GREATEST\(calls_used-1,0\)/);
 assert.doesNotMatch(route,/else if\(usage\.outcome==='failure'[\s\S]*?calls_used=GREATEST/);
});

test('manual review can resolve an unknown outcome as success without refund',()=>{
 assert.match(route,/usage\.outcome==='pending'[\s\S]*?decision==='refund'\?'failure':'success'/);
 assert.match(route,/decision==='refund'\?'pending':'not_required'/);
});
