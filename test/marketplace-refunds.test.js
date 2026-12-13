import test from 'node:test';
import assert from 'node:assert/strict';
import { processDueMarketplaceRefunds } from '../src/marketplace/refunds.js';

function fakePool({ failPosting = false, noPendingJobs = false } = {}) {
  const calls = [];
  let selected = false;
  const job = {
    usage_id: 'usage-1',
    wallet_account_id: 'wallet-1',
    seller_account_id: 'seller-1',
    platform_account_id: 'platform-1',
    amount_minor: '1000',
    platform_fee_minor: '150',
    developer_earning_minor: '850'
  };
  const client = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql.includes("SELECT * FROM marketplace_call_refund_jobs")) {
        if (noPendingJobs || selected) return { rows: [] };
        selected = true;
        return { rows: [job] };
      }
      if (sql.includes('INSERT INTO marketplace_ledger_transactions')) return { rows: [{ id: 'ledger-1' }] };
      if (failPosting && sql.includes('INSERT INTO marketplace_ledger_postings')) throw new Error('temporary ledger outage');
      if (sql.includes("UPDATE marketplace_call_refund_jobs SET status='completed'")) return { rowCount: 1, rows: [] };
      return { rows: [], rowCount: 1 };
    },
    release() { calls.push({ sql: 'RELEASE' }); }
  };
  return {
    calls,
    async connect() { return client; },
    async query(sql, params = []) {
      calls.push({ sql, params, poolQuery: true });
      return { rowCount: 1, rows: [] };
    }
  };
}

test('refund worker posts a balanced refund once and marks the durable job completed', async () => {
  const pool = fakePool();
  const logger = { error() {} };
  const result = await processDueMarketplaceRefunds(pool, logger, { limit: 5 });
  assert.deepEqual(result, { processed: 1, failed: 0, skipped: false });
  const ledger = pool.calls.find(call => call.sql.includes('INSERT INTO marketplace_ledger_transactions'));
  assert.equal(ledger.params[0], 'marketplace-call-refund:usage-1');
  assert.equal(ledger.params[1], 'marketplace_call_refund');
  assert.ok(pool.calls.some(call => call.sql.includes("SET status='completed'")));
});

test('refund worker rolls back and schedules retry when ledger posting fails', async () => {
  const pool = fakePool({ failPosting: true });
  const errors = [];
  const result = await processDueMarketplaceRefunds(pool, { error: (...args) => errors.push(args) }, { limit: 1 });
  assert.deepEqual(result, { processed: 0, failed: 1, skipped: false });
  assert.ok(pool.calls.some(call => call.sql === 'ROLLBACK'));
  const retry = pool.calls.find(call => call.poolQuery && call.sql.includes('attempts=attempts+1'));
  assert.ok(retry);
  assert.equal(retry.params[0], 'usage-1');
  assert.equal(errors.length, 1);
});


test('stale processing calls are promoted to unknown and escalated, never auto-refunded', async () => {
  const pool = fakePool({ noPendingJobs: true });
  const result = await processDueMarketplaceRefunds(pool, { error() {} }, { limit: 1 });
  const expire = pool.calls.find(call => call.poolQuery && call.sql.includes("SET status='unknown'"));
  const sweep = pool.calls.find(call => call.poolQuery && call.sql.includes("SET status='manual_review'"));
  assert.ok(expire, 'worker must recover stale processing idempotency records');
  assert.match(expire.sql, /i\.status='processing'/);
  assert.match(expire.sql, /j\.created_at<now\(\)-interval '3 minutes'/);
  assert.ok(sweep, 'worker must sweep unresolved awaiting_result jobs');
  assert.match(sweep.sql, /i\.usage_id=j\.usage_id AND i\.status='unknown'/);
  assert.equal(result.processed, 0, 'unknown outcomes must not be automatically refunded');
});

test('stale unbilled calls are recovered without requiring a refund job', async () => {
  const pool = fakePool({ noPendingJobs: true });
  await processDueMarketplaceRefunds(pool, { error() {} }, { limit: 1 });
  const expire = pool.calls.find(call => call.poolQuery && call.sql.includes("SET status='unknown'"));
  assert.ok(expire);
  assert.match(expire.sql, /FROM marketplace_buyer_tool_usage u/);
  assert.doesNotMatch(expire.sql, /marketplace_call_refund_jobs/);
  assert.match(expire.sql, /u\\.outcome='pending'/);
});
