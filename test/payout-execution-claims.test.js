import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const adminJs=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
const migration=await readFile(new URL('../sql/migrations/039_payout_execution_claims.sql',import.meta.url),'utf8');

test('payout execution must be claimed by a different admin from the reviewer',()=>{
 const start=server.indexOf("app.post('/api/v1/admin/payouts/:id/claim'");
 const end=server.indexOf("app.post('/api/v1/admin/payouts/:id/release-claim'",start);
 const route=server.slice(start,end);
 assert.match(route,/payout\.status!=='approved'/);
 assert.match(route,/payout\.reviewed_by,payout\.settled_by,payout\.reconciliation_hold_created_by,payout\.reconciliation_hold_previous_executor,payout\.reconciliation_resolved_by/);
 assert.match(route,/includes\(req\.user\.id\)/);
 assert.match(route,/payout_provider==='wise_business'/);
 assert.match(route,/status='processing'/);
 assert.match(route,/execution_claimed_by=\$1/);
 assert.match(route,/billing\.payout_execution_claimed/);
});

test('only the claimed executor can reveal destination and settle payout',()=>{
 const revealStart=server.indexOf("app.post('/api/v1/admin/payouts/:id/reveal-destination'");
 const revealEnd=server.indexOf("app.post('/api/v1/admin/payouts/:id/settle'",revealStart);
 const reveal=server.slice(revealStart,revealEnd);
 const settleStart=server.indexOf("app.post('/api/v1/admin/payouts/:id/settle'");
 const settleEnd=server.indexOf("app.post('/api/v1/owner/settlement-accounts'",settleStart);
 const settle=server.slice(settleStart,settleEnd);
 assert.match(reveal,/payout\.status!=='processing'/);
 assert.match(reveal,/payout\.execution_claimed_by!==req\.user\.id/);
 assert.match(reveal,/payout\.reviewed_by===req\.user\.id/);
 assert.match(reveal,/\['paypal','crypto','payoneer'\]/);
 assert.match(reveal,/\['owner','developer'\]\.includes\(payout\.beneficiary_type\)/);
 assert.match(reveal,/Cache-Control','no-store, private/);
 assert.match(settle,/payout\.status!=='processing'/);
 assert.match(settle,/payout\.execution_claimed_by!==req\.user\.id/);
 assert.match(settle,/payout\.reviewed_by===req\.user\.id/);
});

test('execution claims can only be released by a different admin with an audit reason and reconciliation evidence',()=>{
 const start=server.indexOf("app.post('/api/v1/admin/payouts/:id/release-claim'");
 const end=server.indexOf("app.post('/api/v1/admin/payouts/:id/reveal-destination'",start);
 const route=server.slice(start,end);
 assert.match(route,/required:\['reason','reconciliationReference'\]/);
 assert.match(route,/payout\.execution_claimed_by===req\.user\.id/);
 assert.match(route,/execution_claimed_at/);
 assert.match(route,/Date\.now\(\)-claimedAt<30\*60\*1000/);
 assert.match(route,/reconciliationReference/);
 assert.match(route,/status='reconciliation_hold',execution_claimed_by=NULL,execution_claimed_at=NULL/);
 assert.match(route,/billing\.payout_execution_claim_released/);
 assert.match(adminJs,/data-payout-release/);
 assert.match(adminJs,/reconciliationReference/);
 assert.match(migration,/execution_claimed_by uuid REFERENCES admin_users\(id\)/);
 assert.match(migration,/execution_claimed_at timestamptz/);
});

test('Admin payout UI exposes claim, release, reveal and settlement only in the matching claim state',()=>{
 assert.match(adminJs,/data-payout-claim/);
 assert.match(adminJs,/data-payout-release/);
 assert.match(adminJs,/item\.status==='processing'&&isExecutionOwner/);
 assert.match(adminJs,/item\.status==='processing'&&!isExecutionOwner/);
 assert.match(adminJs,/execution_claimed_by/);
 assert.match(adminJs,/Mark failed & hold funds/);
});

test('failed payout settlement requires a specific failure code and evidence, then retains reserved funds',()=>{
 const start=server.indexOf("app.post('/api/v1/admin/payouts/:id/settle'");
 const end=server.indexOf("app.post('/api/v1/owner/settlement-accounts'",start);
 const route=server.slice(start,end);
 assert.match(route,/req\.body\.status==='failed'&&\(!req\.body\.failureCode\|\|req\.body\.failureCode\.trim\(\)\.length<3\)/);
 assert.match(route,/independently reconciled provider\/bank evidence/);
 assert.match(route,/Failure code must not contain surrounding whitespace/);
 assert.match(route,/status='reconciliation_hold',failure_code=\$1/);
 assert.match(route,/reservedFundsRetained:true/);
 assert.match(route,/billing\.payout_failure_held/);
 assert.doesNotMatch(route,/idempotencyKey:'payout-failed:'/);
 assert.match(adminJs,/failureCode.length<3/);
 assert.match(adminJs,/keep reserved funds on reconciliation hold/);
});
