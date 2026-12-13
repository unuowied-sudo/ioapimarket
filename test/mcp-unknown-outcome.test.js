import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server = await readFile(new URL('../src/server.js', import.meta.url), 'utf8');
const runtime = await readFile(new URL('../src/mcp/runtime.js', import.meta.url), 'utf8');
const refunds = await readFile(new URL('../src/marketplace/refunds.js', import.meta.url), 'utf8');

test('remote MCP timeout is bounded and configured from the listing', () => {
  assert.match(runtime, /callTool\(\{ name, arguments: args \}, \{ timeout \}\)/);
  assert.match(server, /runtime\.callTool\(tool\.remoteConnectionId,tool\.remoteToolName,args,\{timeoutMs:tool\.listing\?\.timeout_ms\}\)/);
});

test('remote MCP and OpenAPI transport or provider errors remain unresolved until reconciliation', () => {
  assert.match(server, /if\(result\?\.isError\)\{[\s\S]*?outcome='unknown'/);
  assert.match(server, /outcome='unknown';[\s\S]*?Upstream request failed without a trustworthy execution result/);
  assert.match(server, /HTTP\/API error responses can follow a committed upstream side effect/);
  assert.match(server, /Transport failures and timeouts are ambiguous for both remote MCP and/);
  assert.match(server, /status='unknown'.*WHERE id=\$1 AND status='processing'/);
  assert.match(server, /unknownReason\|\|'Upstream outcome could not be confirmed\.'/);
  assert.match(server, /outcome==='unknown'\?\{jsonrpc:'2\.0',id,error:\{code:-32006/);
  assert.match(refunds, /i\.usage_id=j\.usage_id AND i\.status='unknown'/);
});

test('manual refund decision safely resolves unknown outcomes and retries exhausted confirmed refunds', () => {
  assert.match(server, /SELECT id,outcome FROM marketplace_buyer_tool_usage WHERE id=\$1 FOR UPDATE/);
  assert.match(server, /if\(usage\.outcome==='pending'\)/);
  assert.match(server, /decision==='refund'\?'failure':'success'/);
  assert.match(server, /else if\(usage\.outcome==='failure'\)/);
  assert.match(server, /A confirmed failed call must be refunded; only retrying the refund is permitted/);
  assert.match(server, /status='pending'/);
  assert.match(server, /UPDATE api_purchase_entitlements SET calls_used=GREATEST\(calls_used-1,0\)/);
});

test('metered Skill commission is allocated to the verified owner and retained for exact refund reversal',()=>{
 assert.match(server,/idempotencyKey:'owner-call-revenue:'\+usageId/);
 assert.match(server,/buildOwnerRevenueAllocationPostings\(\{platformId,ownerPayableId:ownerAccountId,amountMinor:split\.platformFeeMinor\}\)/);
 assert.match(server,/owner_account_id,amount_minor,platform_fee_minor/);
 assert.match(refunds,/owner-call-revenue-refund:/);
 assert.match(refunds,/direction: 'reverse'/);
});

test('commission recognition requires exactly one owner account and cannot silently strand platform revenue',()=>{
 const ownerLookup=/SELECT id AS owner_user_id FROM admin_users WHERE role='owner' ORDER BY id LIMIT 2/g;
 assert.equal([...server.matchAll(ownerLookup)].length,2);
 assert.equal([...server.matchAll(/ownerAccounts\.length!==1/g)].length,2);
 assert.equal([...server.matchAll(/Exactly one owner account is required before marketplace commission can be recognized/g)].length,2);
 assert.doesNotMatch(server,/if\(ownerAccounts\.length===1\)/);
 assert.doesNotMatch(server,/SELECT p\.owner_user_id FROM marketplace_owner_profiles p JOIN admin_users u ON u\.id=p\.owner_user_id WHERE p\.entity_type='perseroan_perorangan' AND p\.merchant_verification_status='verified'/);
});

test('admin reconciliation completes the buyer idempotency record with an honest replay response',()=>{
 assert.match(server,/UPDATE marketplace_mcp_call_idempotency SET status='completed',response=\$1::jsonb,updated_at=now\(\) WHERE usage_id=\$2 AND status='unknown' RETURNING id/);
 assert.match(server,/Administrator confirmed the upstream call failed; refund processing has been initiated/);
 assert.match(server,/Administrator reconciled this call as successful\. The original upstream response is unavailable/);
 assert.match(server,/if\(!resolvedIdempotency\.rowCount\)/);
});
