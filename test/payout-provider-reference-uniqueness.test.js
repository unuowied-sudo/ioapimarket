import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const migration=await readFile(new URL('../sql/migrations/052_global_payout_provider_reference_uniqueness.sql',import.meta.url),'utf8');

test('payout provider references are globally unique per provider across Owner and Seller',()=>{
 assert.match(migration,/GROUP BY payout_provider, provider_reference/);
 assert.match(migration,/HAVING COUNT\(\*\) > 1/);
 assert.match(migration,/RAISE EXCEPTION/);
 assert.match(migration,/CREATE UNIQUE INDEX IF NOT EXISTS marketplace_payout_provider_reference_global_uq/);
 assert.match(migration,/ON marketplace_payout_requests\(payout_provider, provider_reference\)/);
 assert.match(migration,/provider_reference IS NOT NULL/);
 assert.doesNotMatch(migration,/beneficiary_type\\s*=/i);
 assert.doesNotMatch(migration,/beneficiary_id\\s*=/i);
 assert.match(migration,/payout_provider IS NOT NULL/);
});
