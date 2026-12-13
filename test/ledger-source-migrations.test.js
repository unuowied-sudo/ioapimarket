import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const migration=await readFile(new URL('../sql/migrations/034_reconcile_marketplace_ledger_sources.sql',import.meta.url),'utf8');
const compatibility=await readFile(new URL('../sql/migrations/028_marketplace_call_refund_ledger_source.sql',import.meta.url),'utf8');

test('forward migration restores both metered charge and refund ledger sources without rewriting migration 028',()=>{
 assert.match(migration,/'marketplace_call_usage'/);
 assert.match(migration,/'marketplace_call_refund'/);
 assert.match(migration,/'wallet_topup'[\s\S]*'api_usage'[\s\S]*'marketplace_purchase'[\s\S]*'owner_payout'[\s\S]*'seller_payout'[\s\S]*'manual_adjustment'/);
 assert.doesNotMatch(compatibility,/'marketplace_call_usage'/);
});
