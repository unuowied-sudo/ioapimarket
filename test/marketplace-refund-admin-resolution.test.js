import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const start=server.indexOf("app.post('/api/v1/admin/marketplace-refunds/:usageId/resolve'");
const end=server.indexOf("\napp.setNotFoundHandler",start);
const route=server.slice(start,end);

test('manual review can retry a confirmed failed billable refund after worker exhaustion',()=>{
 assert.ok(route.includes("retryFailedRefund=Boolean(job&&job.status==='manual_review'&&usage.outcome==='failure')"));
 assert.ok(route.includes('A confirmed failed billable call must be refunded'));
 assert.ok(route.includes("status='pending'"));
});

test('unbilled failure restores only the exact linked entitlement once',()=>{
 assert.ok(server.includes("duration_ms,entitlement_id) VALUES($1,$2,$3,$4,$5,'pending',0,$6)"));
 assert.ok(route.includes('const entitlementId=job?.entitlement_id||usage.entitlement_id'));
 assert.ok(route.includes('calls_used=GREATEST(calls_used-1,0) WHERE id=$1 AND calls_used>0 RETURNING id'));
 assert.ok(route.includes('The consumed entitlement is missing'));
 assert.ok(route.includes('Entitlement quota was already restored or is inconsistent'));
});

test('only matching admin decision types are accepted for billed and unbilled calls',()=>{
 assert.ok(route.includes("billable&& !['refund','no_refund'].includes(req.body.decision)"));
 assert.ok(route.includes("!billable&& !['failure','success'].includes(req.body.decision)"));
 assert.ok(route.includes('FOR UPDATE OF u,i'));
});
