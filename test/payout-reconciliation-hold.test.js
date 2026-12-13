import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const migration=await readFile(new URL('../sql/migrations/051_payout_reconciliation_hold.sql',import.meta.url),'utf8');

const releaseStart=server.indexOf("app.post('/api/v1/admin/payouts/:id/release-claim'");
const releaseEnd=server.indexOf("app.post('/api/v1/admin/payouts/:id/reveal-destination'",releaseStart);
const releaseRoute=server.slice(releaseStart,releaseEnd);

test('uncertain payout execution claim release moves payout into reconciliation hold, never approved',()=>{
 assert.match(releaseRoute,/status='reconciliation_hold'/);
 assert.doesNotMatch(releaseRoute,/SET status='approved'/);
 assert.match(releaseRoute,/execution_claimed_by=NULL,execution_claimed_at=NULL/);
 assert.match(releaseRoute,/billing\.payout_execution_claim_held/);
 assert.match(releaseRoute,/reconciliationRequired:true/);
});

test('reconciliation hold is a valid persisted payout state and is indexed',()=>{
 assert.match(migration,/DROP CONSTRAINT IF EXISTS marketplace_payout_requests_status_check/);
 assert.match(migration,/reconciliation_hold/);
 assert.match(migration,/WHERE status='reconciliation_hold'/);
});

test('reconciliation-held payout remains visible to admins and blocks destination disablement',()=>{
 const adminList=server.slice(server.indexOf("app.get('/api/v1/admin/payouts'"),server.indexOf("app.post('/api/v1/admin/payouts/:id/claim'"));
 assert.match(adminList,/reconciliation_hold/);
 const destinationReview=server.slice(server.indexOf("app.post('/api/v1/admin/payout-destinations/:id/review'"),server.indexOf("app.post('/api/v1/admin/payouts/:id/review'"));
 assert.match(destinationReview,/status IN \('requested','approved','processing','reconciliation_hold'\)/);
});

test('reconciliation-held payout cannot be claimed or settled through processing-only routes',()=>{
 const claim=server.slice(server.indexOf("app.post('/api/v1/admin/payouts/:id/claim'"),server.indexOf("app.post('/api/v1/admin/payouts/:id/release-claim'"));
 assert.match(claim,/payout\.status!=='approved'/);
 const settle=server.slice(server.indexOf("app.post('/api/v1/admin/payouts/:id/settle'"));
 assert.match(settle,/payout\.status!=='processing'/);
});
