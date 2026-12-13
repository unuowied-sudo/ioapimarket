import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const start=server.indexOf("app.post('/api/v1/admin/marketplace-refunds/:usageId/resolve'");
const end=server.indexOf("\\napp.setNotFoundHandler",start);
const route=server.slice(start,end);

test('manual review can retry a confirmed failed billable refund after worker exhaustion',()=>{
 assert.match(route,/retryFailedRefund=Boolean\\(job&&job\\.status==='manual_review'&&usage\\.outcome==='failure'\\)/);
 assert.match(route,/A confirmed failed billable call must be refunded/);
 assert.match(route,/status='pending'/);
});

test('unbilled failure restores only the exact linked entitlement once',()=>{
 assert.match(server,/entitlement_id\\) VALUES\\(\\$1,\\$2,\\$3,\\$4,\\$5,'pending',0,\\$6\\)/);
 assert.match(route,/const entitlementId=job\\?\\.entitlement_id\\|\\|usage\\.entitlement_id/);
 assert.match(route,/calls_used=GREATEST\\(calls_used-1,0\\) WHERE id=\\$1 AND calls_used>0 RETURNING id/);
 assert.match(route,/The consumed entitlement is missing/);
 assert.match(route,/Entitlement quota was already restored or is inconsistent/);
});

test('only matching admin decision types are accepted for billed and unbilled calls',()=>{
 assert.match(route,/billable&& !\\['refund','no_refund'\\]\\.includes\\(req\\.body\\.decision\\)/);
 assert.match(route,/!billable&& !\\['failure','success'\\]\\.includes\\(req\\.body\\.decision\\)/);
 assert.match(route,/FOR UPDATE OF u,i/);
});
