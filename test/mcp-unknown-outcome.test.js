import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const runtime=await readFile(new URL('../src/mcp/runtime.js',import.meta.url),'utf8');
const refunds=await readFile(new URL('../src/marketplace/refunds.js',import.meta.url),'utf8');

test('remote MCP timeout is bounded and configured from the listing',()=>{
 assert.match(runtime,/callTool\(\{ name, arguments: args \}, \{ timeout \}\)/);
 assert.match(server,/runtime\.callTool\(tool\.remoteConnectionId,tool\.remoteToolName,args,\{timeoutMs:tool\.listing\?\.timeout_ms\}\)/);
});

test('upstream errors and transport failures remain unresolved until reconciliation',()=>{
 assert.match(server,/if\(result\?\.isError\)\{[\s\S]*?outcome='unknown'/);
 assert.match(server,/outcome='unknown';[\s\S]*?Upstream request failed without a trustworthy execution result/);
 assert.ok(server.includes('HTTP/API error responses can follow a committed upstream side effect'));
 assert.ok(server.includes('Transport failures and timeouts are ambiguous for both remote MCP and'));
 assert.ok(server.includes("status='unknown',updated_at=now() WHERE id=$1 AND status='processing'"));
 assert.match(server,/unknownReason\|\|'Upstream outcome could not be confirmed\.'/);
 assert.match(server,/outcome==='unknown'\?\{jsonrpc:'2\.0',id,error:\{code:-32006/);
 assert.ok(refunds.includes("FROM marketplace_buyer_tool_usage u"));
 assert.ok(refunds.includes("i.updated_at<now()-interval '3 minutes'"));
});

test('admin reconciliation supports billed and unbilled calls without replaying upstream',()=>{
 assert.ok(server.includes('LEFT JOIN marketplace_call_refund_jobs j ON j.usage_id=u.id'));
 assert.ok(server.includes("i.status='unknown' AND u.outcome='pending'"));
 assert.ok(server.includes("j.status='manual_review' AND u.outcome='failure'"));
 assert.ok(server.includes("enum:['refund','no_refund','failure','success']"));
 assert.ok(server.includes('const billable=Boolean(job)'));
 assert.ok(server.includes('calls_used=GREATEST(calls_used-1,0) WHERE id=$1 AND calls_used>0 RETURNING id'));
 assert.ok(server.includes("SET status='completed',response=$1::jsonb,updated_at=now() WHERE id=$2 AND status='unknown'"));
 assert.ok(server.includes('original upstream response is unavailable'));
});

test('metered Skill commission is allocated to the verified owner and retained for exact refund reversal',()=>{
 assert.match(server,/idempotencyKey:'owner-call-revenue:'\+usageId/);
 assert.match(server,/buildOwnerRevenueAllocationPostings\(\{platformId,ownerPayableId:ownerAccountId,amountMinor:split\.platformFeeMinor\}\)/);
 assert.ok(server.includes('owner_account_id,amount_minor,platform_fee_minor'));
 assert.ok(refunds.includes('owner-call-revenue-refund:'));
 assert.ok(refunds.includes("direction: 'reverse'"));
});

test('commission recognition requires exactly one owner account',()=>{
 const ownerLookup=/SELECT id AS owner_user_id FROM admin_users WHERE role='owner' ORDER BY id LIMIT 2/g;
 assert.equal([...server.matchAll(ownerLookup)].length,2);
 assert.equal([...server.matchAll(/ownerAccounts\.length!==1/g)].length,2);
 assert.doesNotMatch(server,/if\(ownerAccounts\.length===1\)/);
});

test('admin reconciliation stores an honest deterministic replay response',()=>{
 assert.ok(server.includes("SET status='completed',response=$1::jsonb,updated_at=now() WHERE id=$2 AND status='unknown'"));
 assert.ok(server.includes('Administrator confirmed failure; refund processing has been initiated.'));
 assert.ok(server.includes('The original upstream response is unavailable.'));
});


test('MCP replay response remains in scope after the database transaction',()=>{
 const transactionBlock=server.slice(server.indexOf('const resultClient=await pool.connect()'),server.indexOf("if(outcome==='failure'&&chargeContext)",server.indexOf('const resultClient=await pool.connect()')));
 assert.match(transactionBlock,/let replayResponse;\\s*try\\{/);
 assert.match(transactionBlock,/replayResponse=outcome==='unknown'/);
 assert.doesNotMatch(transactionBlock,/const replayResponse=/);
 assert.match(transactionBlock,/return replayResponse/);
});
