import test from 'node:test';
import assert from 'node:assert/strict';
import {calculatePerformance,validateMetricInput} from '../src/analytics/performance.js';
test('calculates CTR, conversion rate, lead rate and ROI',()=>{const r=calculatePerformance({impressions:10000,clicks:500,leads:80,conversions:25,spend:100,revenue:250});assert.deepEqual(r,{ctr:5,conversionRate:5,leadRate:16,roi:150,netRevenue:150});});
test('returns null for undefined denominators',()=>{const r=calculatePerformance({});assert.equal(r.ctr,null);assert.equal(r.conversionRate,null);assert.equal(r.roi,null);});
test('rejects invalid metric counts, ratios and currencies',()=>{assert.equal(validateMetricInput({clicks:-1}).valid,false);assert.equal(validateMetricInput({impressions:10,clicks:11}).valid,false);assert.equal(validateMetricInput({clicks:5,conversions:6}).valid,false);assert.equal(validateMetricInput({currency:'US'}).valid,false);assert.equal(validateMetricInput({impressions:10,clicks:2,conversions:1,currency:'USD'}).valid,true);});
