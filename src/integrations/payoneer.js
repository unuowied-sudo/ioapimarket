const PAYONEER_API_ORIGINS = Object.freeze({
  sandbox: 'https://api.sandbox.payoneer.com',
  production: 'https://api.payoneer.com'
});

const PAYONEER_REFERENCE_PATTERN = /^[A-Za-z0-9._:-]{8,100}$/;
const PAYONEER_PAYEE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,100}$/;
const CURRENCY_PATTERN = /^[A-Z]{3}$/;
const AMOUNT_PATTERN = /^(?:0|[1-9][0-9]{0,11})(?:\\.[0-9]{1,2})?$/;

/**
 * Payoneer integration remains disabled until the program is approved and
 * credentials/token lifecycle plus callback verification are configured.
 * Never accept a caller-provided API origin (SSRF / credential exfiltration).
 */
export function getPayoneerMassPayoutConfig(env = process.env) {
  const environment = env.PAYONEER_ENV === 'production' ? 'production' : 'sandbox';
  const missing = [];
  if (!String(env.PAYONEER_PROGRAM_ID || '').trim()) missing.push('PAYONEER_PROGRAM_ID');
  if (env.PAYONEER_PROGRAM_ACCESS_CONFIRMED !== 'true') missing.push('PAYONEER_PROGRAM_ACCESS_CONFIRMED');
  if (env.PAYONEER_MASS_PAYOUT_ENABLED !== 'true') missing.push('PAYONEER_MASS_PAYOUT_ENABLED');
  if (environment === 'production' && env.PAYONEER_PRODUCTION_APPROVED !== 'true') missing.push('PAYONEER_PRODUCTION_APPROVED');
  return Object.freeze({
    environment,
    apiOrigin: PAYONEER_API_ORIGINS[environment],
    programId: String(env.PAYONEER_PROGRAM_ID || '').trim() || null,
    enabled: missing.length === 0,
    missing
  });
}

export function buildPayoneerPayeeRegistrationRequest({ payeeId, alreadyHaveAnAccount = false, redirectUrl }) {
  if (typeof payeeId !== 'string' || !PAYONEER_PAYEE_ID_PATTERN.test(payeeId)) {
    throw new Error('Payoneer payee ID must be a non-empty opaque identifier');
  }
  if (typeof alreadyHaveAnAccount !== 'boolean') throw new Error('alreadyHaveAnAccount must be boolean');
  const request = { payee_id: payeeId };
  if (alreadyHaveAnAccount) request.already_have_an_account = true;
  if (redirectUrl !== undefined) {
    let parsed;
    try { parsed = new URL(redirectUrl); } catch { throw new Error('Payoneer redirect URL must be a valid HTTPS URL'); }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hash) {
      throw new Error('Payoneer redirect URL must be a credential-free HTTPS URL without a fragment');
    }
    request.redirect_url = parsed.toString();
  }
  return Object.freeze(request);
}

export function buildPayoneerMassPayoutRequest(payments) {
  if (!Array.isArray(payments) || payments.length < 1 || payments.length > 500) {
    throw new Error('Payoneer mass payout must contain between 1 and 500 payments');
  }
  const references = new Set();
  const normalized = payments.map((payment) => {
    if (!payment || typeof payment !== 'object' || Array.isArray(payment)) throw new Error('Invalid Payoneer payment item');
    const { clientReferenceId, payeeId, amount, currency, description } = payment;
    if (typeof clientReferenceId !== 'string' || !PAYONEER_REFERENCE_PATTERN.test(clientReferenceId)) {
      throw new Error('Payoneer client reference must be 8–100 safe characters');
    }
    if (references.has(clientReferenceId)) throw new Error('Payoneer client references must be unique within a batch');
    references.add(clientReferenceId);
    if (typeof payeeId !== 'string' || !PAYONEER_PAYEE_ID_PATTERN.test(payeeId)) throw new Error('Invalid Payoneer payee ID');
    if (typeof amount !== 'string' || !AMOUNT_PATTERN.test(amount) || Number(amount) <= 0) {
      throw new Error('Payoneer payout amount must be a positive decimal string with up to 2 decimal places');
    }
    if (typeof currency !== 'string' || !CURRENCY_PATTERN.test(currency)) throw new Error('Payoneer currency must be a three-letter uppercase code');
    if (typeof description !== 'string' || !description.trim() || description.trim().length > 100 || /[\\r\\n]/.test(description)) {
      throw new Error('Payoneer payout description must be 1–100 single-line characters');
    }
    return Object.freeze({
      client_reference_id: clientReferenceId,
      payee_id: payeeId,
      description: description.trim(),
      currency,
      amount
    });
  });
  return Object.freeze({ Payments: Object.freeze(normalized) });
}

export function payoneerPayoutStatusPath(programId, clientReferenceId) {
  if (typeof programId !== 'string' || !PAYONEER_PAYEE_ID_PATTERN.test(programId)) throw new Error('Invalid Payoneer program ID');
  if (typeof clientReferenceId !== 'string' || !PAYONEER_REFERENCE_PATTERN.test(clientReferenceId)) throw new Error('Invalid Payoneer client reference');
  return '/v4/programs/' + encodeURIComponent(programId) + '/payouts/' + encodeURIComponent(clientReferenceId) + '/status';
}
