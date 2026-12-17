// Seller payouts through the PayPal Payouts API, paid from the platform's own PayPal Business balance
// with the same live credentials used for Buyer top-ups (PAYPAL_CLIENT_ID / PAYPAL_CLIENT_SECRET).
// PayPal processes a sender_batch_id only once within 30 days, so a retry after a timeout or a 5xx
// never pays twice. A request that PayPal rejected outright (4xx) moved no money; the caller bumps
// the attempt number so the next try uses a fresh sender_batch_id.
import { getPayPalAccessToken, getPayPalApiBase } from './alternative-payments.js';

export const PAYPAL_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function isValidPayPalEmail(value) {
 return typeof value === 'string' && value.length >= 6 && value.length <= 254 && value.trim() === value && PAYPAL_EMAIL_PATTERN.test(value);
}

export function maskPayPalEmail(value) {
 return String(value).replace(/^([^@]{1,2})[^@]*(@.*)$/, '$1***$2');
}

export function paypalPayoutStatus(env = process.env) {
 const configured = Boolean(env.PAYPAL_CLIENT_ID && env.PAYPAL_CLIENT_SECRET);
 const mode = String(env.PAYPAL_ENV || env.PAYPAL_MODE || 'sandbox').trim().toLowerCase();
 return { configured, ready: configured, mode };
}

export function paypalSenderBatchId(payoutId, attempt = 0) {
 return 'iom-' + payoutId + (attempt > 0 ? '-r' + attempt : '');
}

export function formatPayPalAmount(amountMinor) {
 if (!Number.isSafeInteger(amountMinor) || amountMinor < 1) throw new Error('Invalid amount');
 const whole = Math.floor(amountMinor / 100), cents = String(amountMinor % 100).padStart(2, '0');
 return whole + '.' + cents;
}

function paypalError(message, { definitive, name } = {}) {
 const error = new Error(message);
 error.definitive = Boolean(definitive);
 if (name) error.paypalName = name;
 return error;
}

function explainPayPalRejection(status, body) {
 const name = String(body?.name || '');
 const detail = Array.isArray(body?.details) ? body.details.map(x => x?.issue || x?.description).filter(Boolean).join(', ') : '';
 if (status === 403 || name === 'AUTHORIZATION_ERROR' || name === 'NOT_AUTHORIZED' || name === 'PERMISSION_DENIED')
  return 'PayPal refused the payout: Payouts is not enabled for this PayPal Business account yet. Ask PayPal to enable Payouts, then press Confirm payout again.';
 if (name === 'INSUFFICIENT_FUNDS' || /INSUFFICIENT_FUNDS/.test(detail))
  return 'PayPal refused the payout: the PayPal balance is too low. Add funds to the PayPal Business balance and try again.';
 const text = [name, body?.message, detail].filter(Boolean).join(' · ').slice(0, 240);
 return 'PayPal refused the payout' + (text ? ': ' + text : '');
}

function batchIdFromLinks(body) {
 for (const link of Array.isArray(body?.links) ? body.links : []) {
  const match = /\/v1\/payments\/payouts\/([A-Z0-9-]{8,64})(?:[/?]|$)/i.exec(String(link?.href || ''));
  if (match) return match[1];
 }
 return null;
}

// Creates a one-item payout batch. Returns { batchId, batchStatus }. Throws an Error with
// definitive=true when PayPal rejected the request (nothing was sent), or definitive=false when
// the outcome is unknown (timeout, 5xx); the caller then retries with the same attempt number.
export async function createPayPalSellerPayout({ payoutId, attempt = 0, receiver, amountMinor, currency = 'USD', fetchImpl = fetch, env = process.env }) {
 if (!isValidPayPalEmail(receiver)) throw paypalError('Seller PayPal email is invalid', { definitive: true });
 if (currency !== 'USD') throw paypalError('Only USD PayPal payouts are supported', { definitive: true });
 const senderBatchId = paypalSenderBatchId(payoutId, attempt);
 let token;
 try { token = await getPayPalAccessToken({ fetchImpl, env }); }
 catch (error) { throw paypalError(String(error.message || 'PayPal authentication failed'), { definitive: true }); }
 const body = {
  sender_batch_header: { sender_batch_id: senderBatchId, recipient_type: 'EMAIL', email_subject: 'You have a payout from IO API Market', email_message: 'Your IO API Market seller earnings have been sent to your PayPal account.' },
  items: [{ recipient_type: 'EMAIL', receiver, amount: { value: formatPayPalAmount(amountMinor), currency }, sender_item_id: payoutId, recipient_wallet: 'PAYPAL', note: 'IO API Market seller payout ' + payoutId }]
 };
 let response, data;
 try {
  response = await fetchImpl(getPayPalApiBase(env) + '/v1/payments/payouts', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', Accept: 'application/json', 'PayPal-Request-Id': senderBatchId }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
  data = await response.json().catch(() => null);
 } catch {
  throw paypalError('PayPal did not answer. Press Confirm payout again: it reuses the same PayPal batch and never pays twice.', { definitive: false });
 }
 if (response.ok && data?.batch_header?.payout_batch_id) return { batchId: data.batch_header.payout_batch_id, batchStatus: data.batch_header.batch_status || 'PENDING', senderBatchId };
 // The same sender_batch_id was already accepted earlier: PayPal points to the original batch.
 const duplicate = batchIdFromLinks(data);
 if (duplicate && /DUPLICATE|ALREADY/i.test(JSON.stringify(data || {}))) return { batchId: duplicate, batchStatus: 'PENDING', senderBatchId, duplicate: true };
 if (response.status >= 500 || !data) throw paypalError('PayPal is not responding right now. Press Confirm payout again later: it never pays twice.', { definitive: false });
 throw paypalError(explainPayPalRejection(response.status, data), { definitive: true, name: data?.name });
}

const TERMINAL_ITEM_STATUSES = new Set(['FAILED', 'RETURNED', 'BLOCKED', 'REFUNDED', 'REVERSED', 'DENIED', 'CANCELED']);
const TERMINAL_BATCH_STATUSES = new Set(['DENIED', 'CANCELED']);

// Maps a verifyPayPalPayoutBatch() result to paid / pending / failed.
export function classifyPayPalPayoutCheck(result) {
 if (result?.verified) return { state: 'paid' };
 if (result?.reason === 'batch_not_completed' && TERMINAL_BATCH_STATUSES.has(String(result.batchStatus || '').toUpperCase())) return { state: 'failed', code: 'paypal_batch_' + String(result.batchStatus).toLowerCase() };
 if (result?.reason === 'payout_item_not_successful') {
  const status = String(result.itemStatus || '').toUpperCase();
  if (TERMINAL_ITEM_STATUSES.has(status)) return { state: 'failed', code: 'paypal_item_' + status.toLowerCase() };
  if (status === 'UNCLAIMED') return { state: 'pending', reason: 'unclaimed', message: 'PayPal sent it, but this email has no PayPal account yet. The Seller must sign up to PayPal with this email within 30 days to receive it; otherwise PayPal returns the money to you.' };
  return { state: 'pending', reason: status ? 'paypal_' + status.toLowerCase() : 'paypal_pending' };
 }
 if (result?.reason === 'batch_not_completed') return { state: 'pending', reason: 'paypal_' + String(result.batchStatus || 'pending').toLowerCase() };
 return { state: 'mismatch', reason: result?.reason || 'verification_failed' };
}
