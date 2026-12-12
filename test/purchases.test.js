import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateRevenueSplit, subscriptionExpiry } from '../src/marketplace/purchases.js';

test('splits marketplace purchase with integer minor units',()=>{
 assert.deepEqual(calculateRevenueSplit(10001,1500),{totalMinor:'10001',platformFeeMinor:'1500',developerEarningMinor:'8501'});
 assert.deepEqual(calculateRevenueSplit(10000,2000),{totalMinor:'10000',platformFeeMinor:'2000',developerEarningMinor:'8000'});
});
test('rejects invalid commission and amount',()=>{
 assert.throws(()=>calculateRevenueSplit(-1,1500));
 assert.throws(()=>calculateRevenueSplit(100,5001));
});
test('calculates monthly and annual subscription expiry',()=>{
 assert.equal(subscriptionExpiry('2026-01-15T00:00:00.000Z','month').toISOString(),'2026-02-15T00:00:00.000Z');
 assert.equal(subscriptionExpiry('2026-01-15T00:00:00.000Z','year').toISOString(),'2027-01-15T00:00:00.000Z');
 assert.equal(subscriptionExpiry('2026-01-31T00:00:00.000Z','month').toISOString(),'2026-02-28T00:00:00.000Z');
 assert.equal(subscriptionExpiry('2024-02-29T00:00:00.000Z','year').toISOString(),'2025-02-28T00:00:00.000Z');
});
