import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewApiListing } from '../src/marketplace/api-review.js';

const valid = {
  developerName: 'Example Developer',
  technicalEmail: 'api@example.com',
  baseUrl: 'https://api.example.com',
  healthCheckUrl: 'https://api.example.com/health',
  openapi: { openapi: '3.1.0', paths: {} },
  skillManifest: '# Example Skill\nUse this API for test requests.',
  upstreamAuthRef: 'MCP_SECRET_EXAMPLE',
  rateLimitPerMinute: 60,
  timeoutMs: 30000,
  pricingModel: 'pay_as_you_go',
  sampleInput: { symbol: 'BTCUSDT' },
  expectedOutput: { ok: true },
  privacyDeclaration: { storesSensitiveData: false, usesThirdParties: true, prohibitedUseAttested: true }
};

test('listing fails when required publisher evidence is missing', () => {
  const result = reviewApiListing({ ...valid, baseUrl: 'http://127.0.0.1', upstreamAuthRef: 'secret-value' });
  assert.equal(result.decision, 'fail');
  assert.ok(result.findings.some(item => item.code === 'ENDPOINT'));
  assert.ok(result.findings.some(item => item.code === 'UPSTREAMAUTH'));
});

test('listing is conditional until live security evidence is reviewed', () => {
  const result = reviewApiListing(valid);
  assert.equal(result.decision, 'conditional');
  assert.equal(result.findings.filter(item => item.severity === 'manual').length, 4);
});

test('developer-submitted evidence cannot self-approve a listing', () => {
  const evidence = { ssrfEgressTest: true, tlsVerification: true, upstreamAuthTest: true, healthCheckObserved: true };
  const result = reviewApiListing({ ...valid, evidence });
  assert.equal(result.decision, 'conditional');
  assert.equal(result.findings.filter(item => item.severity === 'manual').length, 4);
});

test('listing passes only when reviewer context supplies verified manual evidence', () => {
  const evidence = { ssrfEgressTest: true, tlsVerification: true, upstreamAuthTest: true, healthCheckObserved: true };
  const result = reviewApiListing(valid, evidence);
  assert.equal(result.decision, 'pass');
  assert.equal(result.findings.length, 0);
});
