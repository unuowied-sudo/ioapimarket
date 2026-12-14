import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getPayoneerMassPayoutConfig,
  buildPayoneerPayeeRegistrationRequest,
  buildPayoneerMassPayoutRequest,
  payoneerPayoutStatusPath
} from '../src/integrations/payoneer.js';

test('Payoneer remains disabled by default and production requires an explicit approval gate', () => {
  const defaults = getPayoneerMassPayoutConfig({});
  assert.equal(defaults.enabled, false);
  assert.equal(defaults.environment, 'sandbox');
  assert.equal(defaults.apiOrigin, 'https://api.sandbox.payoneer.com');
  assert.ok(defaults.missing.includes('PAYONEER_PROGRAM_ID'));
  assert.ok(defaults.missing.includes('PAYONEER_PROGRAM_ACCESS_CONFIRMED'));
  assert.ok(defaults.missing.includes('PAYONEER_MASS_PAYOUT_ENABLED'));

  const production = getPayoneerMassPayoutConfig({
    PAYONEER_ENV: 'production',
    PAYONEER_PROGRAM_ID: 'program-123',
    PAYONEER_PROGRAM_ACCESS_CONFIRMED: 'true',
    PAYONEER_MASS_PAYOUT_ENABLED: 'true'
  });
  assert.equal(production.enabled, false);
  assert.ok(production.missing.includes('PAYONEER_PRODUCTION_APPROVED'));
  assert.equal(production.apiOrigin, 'https://api.payoneer.com');
});

test('Payoneer configuration uses fixed official origins and cannot be redirected by environment input', () => {
  const config = getPayoneerMassPayoutConfig({
    PAYONEER_ENV: 'sandbox',
    PAYONEER_API_BASE_URL: 'https://attacker.example',
    PAYONEER_PROGRAM_ID: 'program-123',
    PAYONEER_PROGRAM_ACCESS_CONFIRMED: 'true',
    PAYONEER_MASS_PAYOUT_ENABLED: 'true'
  });
  assert.equal(config.apiOrigin, 'https://api.sandbox.payoneer.com');
  assert.equal(config.enabled, true);
});

test('payee registration payload uses opaque internal ID and safe optional redirect', () => {
  assert.deepEqual(
    buildPayoneerPayeeRegistrationRequest({
      payeeId: 'seller:opaque-123',
      alreadyHaveAnAccount: true,
      redirectUrl: 'https://ioapimarket.example/payments/payoneer/return'
    }),
    {
      payee_id: 'seller:opaque-123',
      already_have_an_account: true,
      redirect_url: 'https://ioapimarket.example/payments/payoneer/return'
    }
  );
  assert.throws(() => buildPayoneerPayeeRegistrationRequest({ payeeId: 'seller@example.com' }), /opaque identifier/);
  assert.throws(() => buildPayoneerPayeeRegistrationRequest({ payeeId: 'seller-123', redirectUrl: 'http://ioapimarket.example/callback' }), /HTTPS/);
  assert.throws(() => buildPayoneerPayeeRegistrationRequest({ payeeId: 'seller-123', redirectUrl: 'https://user:pass@ioapimarket.example/callback' }), /credential-free/);
});

test('mass payout payload validates exact decimal strings and unique references', () => {
  const payload = buildPayoneerMassPayoutRequest([
    { clientReferenceId: 'payout-ref-0001', payeeId: 'payee-123', amount: '12.30', currency: 'USD', description: 'Seller earnings' }
  ]);
  assert.deepEqual(payload.Payments[0], {
    client_reference_id: 'payout-ref-0001',
    payee_id: 'payee-123',
    description: 'Seller earnings',
    currency: 'USD',
    amount: '12.30'
  });
  assert.throws(() => buildPayoneerMassPayoutRequest([
    { clientReferenceId: 'payout-ref-0001', payeeId: 'payee-123', amount: '12.30', currency: 'USD', description: 'Payout' },
    { clientReferenceId: 'payout-ref-0001', payeeId: 'payee-456', amount: '2.00', currency: 'USD', description: 'Payout' }
  ]), /unique/);
  assert.throws(() => buildPayoneerMassPayoutRequest([
    { clientReferenceId: 'payout-ref-0001', payeeId: 'payee-123', amount: '1e3', currency: 'USD', description: 'Payout' }
  ]), /positive decimal string/);
  assert.throws(() => buildPayoneerMassPayoutRequest([]), /between 1 and 500/);
  assert.throws(() => buildPayoneerMassPayoutRequest(Array.from({ length: 501 }, (_, i) => ({
    clientReferenceId: 'payout-ref-' + String(i).padStart(4, '0'),
    payeeId: 'payee-' + i,
    amount: '1.00',
    currency: 'USD',
    description: 'Payout'
  }))), /between 1 and 500/);
});

test('payout status route encodes identifiers and rejects invalid input', () => {
  assert.equal(
    payoneerPayoutStatusPath('program-123', 'payout-ref-0001'),
    '/v4/programs/program-123/payouts/payout-ref-0001/status'
  );
  assert.throws(() => payoneerPayoutStatusPath('../other', 'payout-ref-0001'), /program ID/);
});
