import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const migration=await readFile(new URL('../sql/migrations/068_polar_purchase_subscription_identity.sql',import.meta.url),'utf8');

test('A verified Polar subscription identity is unique and requires an authoritative order link',()=>{
 assert.match(migration,/ADD COLUMN polar_subscription_id uuid NULL/);
 assert.match(migration,/UNIQUE INDEX marketplace_polar_purchase_intents_subscription_uq/);
 assert.match(migration,/polar_subscription_id IS NULL OR polar_order_id IS NOT NULL/);
});

test('Polar checkout, order and subscription identities cannot be replaced after verification',()=>{
 assert.match(migration,/Verified Polar checkout identity cannot be replaced/);
 assert.match(migration,/Verified Polar order identity cannot be replaced/);
 assert.match(migration,/Verified Polar subscription identity cannot be replaced/);
});

test('The migration is evidence-only and does not grant access or post financial entries',()=>{
 assert.match(migration,/identity evidence only/);
 assert.doesNotMatch(migration,/INSERT INTO api_purchase_entitlements|postBalancedTransaction|marketplace_ledger_transactions/);
});
