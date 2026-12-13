import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const runner = await readFile(new URL('../scripts/migrate.js', import.meta.url), 'utf8');
const original028 = await readFile(new URL('../sql/migrations/028_marketplace_call_refund_ledger_source.sql', import.meta.url), 'utf8');
const forward032 = await readFile(new URL('../sql/migrations/032_reconcile_buyer_usage_indexes.sql', import.meta.url), 'utf8');

test('migration 028 preserves the original marketplace refund ledger source constraint', () => {
  assert.match(original028, /ALTER TABLE marketplace_ledger_transactions/);
  assert.match(original028, /marketplace_call_refund/);
  assert.match(runner, /storedChecksum !== migration\.checksum/);
  assert.doesNotMatch(runner, /LEGACY COMPATIBILITY/);
});

test('buyer usage indexes are introduced only by forward migration 032', () => {
  assert.match(forward032, /CREATE INDEX IF NOT EXISTS marketplace_buyer_tool_usage_rate_limit_idx/);
  assert.match(forward032, /CREATE INDEX IF NOT EXISTS marketplace_buyer_tool_usage_pending_idx/);
  assert.match(forward032, /WHERE outcome='pending'/);
});
