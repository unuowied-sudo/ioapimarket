import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const runner = await readFile(new URL('../scripts/migrate.js', import.meta.url), 'utf8');
const migration = await readFile(new URL('../sql/migrations/032_reconcile_buyer_usage_indexes.sql', import.meta.url), 'utf8');

test('migration runner accepts only the recorded legacy 028 checksum and exact repository file', () => {
  assert.match(runner, /migration\.version === '028'/);
  assert.match(runner, /migration\.name === '028_buyer_usage_reconciliation_indexes\.sql'/);
  assert.match(runner, /d7a48984517c9a2d8e946a3b7914d0f182b4ca786d8a60f1d8302a730d58a3df/);
  assert.match(runner, /b3bfe4918e67ea3365034f7866479548482e8eec3c9259296161d5b46a7b96ac/);
  assert.match(runner, /LEGACY COMPATIBILITY/);
});

test('forward migration 032 reconciles buyer usage indexes idempotently', () => {
  assert.match(migration, /CREATE INDEX IF NOT EXISTS marketplace_buyer_tool_usage_rate_limit_idx/);
  assert.match(migration, /CREATE INDEX IF NOT EXISTS marketplace_buyer_tool_usage_pending_idx/);
  assert.match(migration, /WHERE outcome='pending'/);
});
