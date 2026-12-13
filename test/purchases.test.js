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

import { decideUsageCharge } from '../src/marketplace/purchases.js';

test('per-skill plan includes quota then blocks calls when overage is disabled',()=>{
 assert.deepEqual(decideUsageCharge({callsUsed:9,includedCalls:10,maxCalls:20,chargeModel:'per_skill',overageEnabled:false}),{allowed:true,chargeMinor:'0',reason:'included_usage'});
 assert.deepEqual(decideUsageCharge({callsUsed:10,includedCalls:10,maxCalls:20,chargeModel:'per_skill',overageEnabled:false}),{allowed:false,chargeMinor:'0',reason:'included_calls_exhausted'});
});
test('per-skill plan charges exact integer overage and obeys hard cap',()=>{
 assert.deepEqual(decideUsageCharge({callsUsed:'1000000000000000000',includedCalls:'1000000000000000000',maxCalls:'1000000000000000002',chargeModel:'per_skill',overageEnabled:true,overagePriceMinor:'175'}),{allowed:true,chargeMinor:'175',reason:'overage'});
 assert.deepEqual(decideUsageCharge({callsUsed:20,includedCalls:10,maxCalls:20,chargeModel:'per_skill',overageEnabled:true,overagePriceMinor:175}),{allowed:false,chargeMinor:'0',reason:'maximum_calls_reached'});
});
test('per-call plan charges every call when included quota is zero',()=>{
 assert.deepEqual(decideUsageCharge({callsUsed:0,includedCalls:0,maxCalls:null,chargeModel:'per_call',perCallPriceMinor:250}),{allowed:true,chargeMinor:'250',reason:'per_call'});
 assert.deepEqual(decideUsageCharge({callsUsed:1,includedCalls:0,maxCalls:null,chargeModel:'per_call',perCallPriceMinor:250}),{allowed:true,chargeMinor:'250',reason:'per_call'});
});
test('per-call plans can include a free quota before paid calls',()=>{
 assert.deepEqual(decideUsageCharge({callsUsed:2,includedCalls:3,maxCalls:10,chargeModel:'per_call',perCallPriceMinor:250}),{allowed:true,chargeMinor:'0',reason:'included_usage'});
 assert.deepEqual(decideUsageCharge({callsUsed:3,includedCalls:3,maxCalls:10,chargeModel:'per_call',perCallPriceMinor:250}),{allowed:true,chargeMinor:'250',reason:'per_call'});
});
test('invalid usage pricing is rejected',()=>{
 assert.throws(()=>decideUsageCharge({callsUsed:-1,includedCalls:0,maxCalls:null,chargeModel:'per_call',perCallPriceMinor:1}));
 assert.throws(()=>decideUsageCharge({callsUsed:0,includedCalls:5,maxCalls:4,chargeModel:'per_skill',overageEnabled:false}));
 assert.throws(()=>decideUsageCharge({callsUsed:0,includedCalls:0,maxCalls:null,chargeModel:'per_call',perCallPriceMinor:0}));
 assert.throws(()=>decideUsageCharge({callsUsed:0,includedCalls:0,maxCalls:null,chargeModel:'per_skill',overageEnabled:true,overagePriceMinor:0}));
});
