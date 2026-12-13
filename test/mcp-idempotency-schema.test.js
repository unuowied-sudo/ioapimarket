import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const migration = await readFile(new URL('../sql/migrations/030_buyer_scoped_mcp_idempotency.sql', import.meta.url), 'utf8');
const server = await readFile(new URL('../src/server.js', import.meta.url), 'utf8');

test('buyer MCP idempotency is scoped across every API key owned by one buyer', () => {
  assert.match(migration, /customer_id uuid REFERENCES marketplace_customers\(id\) ON DELETE RESTRICT/);
  assert.match(migration, /GROUP BY customer_id,\s*key_hash\s+HAVING count\(\*\)>1/);
  assert.match(migration, /UNIQUE INDEX IF NOT EXISTS marketplace_mcp_call_idempotency_customer_key_uq\s+ON marketplace_mcp_call_idempotency\(customer_id,key_hash\)/);
  assert.match(server, /WHERE customer_id=\$1 AND key_hash=\$2 FOR UPDATE/, 'lookup must use buyer scope');
  assert.match(server, /mcp-idem:'\+idempotencyHash/, 'advisory lock must use the same buyer-scoped key');
  assert.match(server, /INSERT INTO marketplace_mcp_call_idempotency\(customer_id,buyer_api_key_id,key_hash,request_hash,status\)/);
});

const usageMigration = await readFile(new URL('../sql/migrations/040_marketplace_usage_entitlement_reconciliation.sql', import.meta.url), 'utf8');

test('every metered or unbilled usage record retains the exact entitlement for safe quota reconciliation', () => {
  assert.ok(usageMigration.includes('ADD COLUMN IF NOT EXISTS entitlement_id uuid REFERENCES api_purchase_entitlements(id) ON DELETE RESTRICT'));
  assert.ok(server.includes("duration_ms,entitlement_id) VALUES($1,$2,$3,$4,$5,'pending',0,$6)"));
});

const usageBackfill = await readFile(new URL('../sql/migrations/041_backfill_marketplace_usage_entitlements.sql', import.meta.url), 'utf8');

test('historical usage entitlement backfill uses authoritative billing links and leaves ambiguous free-call history untouched', () => {
  assert.ok(usageBackfill.includes('SET entitlement_id=j.entitlement_id'));
  assert.ok(usageBackfill.includes('HAVING COUNT(e.id)=1'));
  assert.ok(usageBackfill.includes('e.granted_at<=u.occurred_at'));
  assert.ok(usageBackfill.includes('e.expires_at>u.occurred_at'));
  assert.ok(usageBackfill.includes('NOT EXISTS (SELECT 1 FROM marketplace_call_refund_jobs'));
  assert.ok(usageBackfill.includes('(ARRAY_AGG(e.id))[1] AS entitlement_id'));
});
