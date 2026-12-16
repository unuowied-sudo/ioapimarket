import test from 'node:test';
import assert from 'node:assert/strict';
import { runPaymentRuntimeReadiness } from '../src/marketplace/payment-readiness.js';

test('payment readiness reports missing runtime configuration without exposing secrets', async () => {
 const report=await runPaymentRuntimeReadiness({});
 assert.equal(report.overall,'not_ready');
 assert.deepEqual(Object.keys(report.providers).sort(),['paypal','usdtBep20','usdtTron','usdcSolana'].sort());
 for(const provider of Object.values(report.providers)) {
  assert.equal(provider.status,'failed');
  assert.equal(provider.reason,'not_configured');
  assert.equal(Object.hasOwn(provider,'token'),false);
  assert.equal(Object.hasOwn(provider,'address'),false);
 }
});
