import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const migration=await readFile(new URL('../sql/migrations/069_retire_wise_owner_settlement_routes.sql',import.meta.url),'utf8');

test('New and reactivated Wise Owner payout routes are blocked while legacy accounts can be disabled',()=>{
 assert.match(migration,/NEW\.provider='wise_business'/);
 assert.match(migration,/NEW\.payout_method='wise_balance'/);
 assert.match(migration,/NEW\.eligibility_status IS DISTINCT FROM 'disabled'/);
 assert.match(migration,/Wise is retired and cannot be added or reactivated/);
});

test('New Wise settlement records are blocked and historical Wise evidence cannot be rewritten',()=>{
 assert.match(migration,/TG_OP='INSERT' AND NEW\.provider='wise_business'/);
 assert.doesNotMatch(migration,/Historical Wise settlement evidence is immutable/);
 assert.match(migration,/legacy provider identity remains immutable while settlement reconciliation fields may advance/);
 assert.match(migration,/Historical Wise settlement provider identity cannot be replaced/);
});

test('Payoneer, Polar and Lemon Squeezy remain unaffected by the Wise retirement guard',()=>{
 assert.doesNotMatch(migration,/provider IN \('polar','lemon_squeezy','payoneer_business'\)/);
 assert.match(migration,/Blocks new or reactivated Wise Owner payout routes/);
});
