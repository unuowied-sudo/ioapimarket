import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const migration=await readFile(new URL('../sql/migrations/066_polar_usage_event_outbox.sql',import.meta.url),'utf8');

test('Polar usage outbox is durable, Buyer-scoped and schema-only',()=>{
 assert.match(migration,/CREATE TABLE marketplace_polar_usage_outbox/);
 assert.match(migration,/usage_id uuid NOT NULL UNIQUE REFERENCES marketplace_buyer_tool_usage/);
 assert.match(migration,/customer_id uuid NOT NULL REFERENCES marketplace_customers/);
 assert.match(migration,/external_id=usage_id/);
 assert.match(migration,/external_customer_id=customer_id/);
 assert.match(migration,/status IN \('pending','in_flight','delivered','manual_review'\)/);
 assert.match(migration,/Schema only: no API-call hook, worker, Polar ingestion, or live metering is enabled/);
});

test('Only exact successful calls with matching active entitlement, catalog and Polar subscription can enter the outbox',()=>{
 assert.match(migration,/usage_row\.outcome<>'success'/);
 assert.match(migration,/usage_row\.customer_id IS DISTINCT FROM NEW\.customer_id/);
 assert.match(migration,/entitlement\.status<>'active'/);
 assert.match(migration,/catalog\.status<>'active' OR catalog\.visibility<>'public'/);
 assert.match(migration,/subscription\.status<>'active'/);
 assert.match(migration,/subscription\.catalog_version IS DISTINCT FROM catalog\.version/);
});

test('Polar usage outbox preserves event identity and prevents deletion or automatic reopening',()=>{
 assert.match(migration,/Polar usage outbox evidence cannot be deleted/);
 assert.match(migration,/Polar usage outbox event identity and payload are immutable/);
 assert.match(migration,/Delivered Polar usage events cannot be reopened/);
 assert.match(migration,/Polar usage events in manual review cannot be auto-retried/);
 assert.match(migration,/external_id=usage_id/);
});
