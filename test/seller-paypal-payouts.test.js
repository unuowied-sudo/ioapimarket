import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createPayPalSellerPayout, classifyPayPalPayoutCheck, formatPayPalAmount, isValidPayPalEmail, maskPayPalEmail, paypalSenderBatchId, paypalPayoutStatus } from '../src/marketplace/paypal-payouts.js';

const server = await readFile(new URL('../src/server.js', import.meta.url), 'utf8');
const sellerJs = await readFile(new URL('../public/seller.js', import.meta.url), 'utf8');
const migration = await readFile(new URL('../sql/migrations/069_seller_paypal_payouts.sql', import.meta.url), 'utf8');
const env = { PAYPAL_CLIENT_ID: 'id', PAYPAL_CLIENT_SECRET: 'secret', PAYPAL_ENV: 'live' };
const payoutId = '11111111-2222-4333-8444-555555555555';

function fakePayPal(handler) {
 const calls = [];
 const fetchImpl = async (url, init = {}) => {
  calls.push({ url: String(url), init });
  if (String(url).endsWith('/v1/oauth2/token')) return new Response(JSON.stringify({ access_token: 'tok' }), { status: 200 });
  return handler(String(url), init);
 };
 return { calls, fetchImpl };
}

test('PayPal email validation accepts normal emails, including ones with the letter s', () => {
 assert.equal(isValidPayPalEmail('seller.sales@example.com'), true);
 assert.equal(isValidPayPalEmail('no-at-sign.example.com'), false);
 assert.equal(isValidPayPalEmail(' padded@example.com'), false);
 assert.equal(maskPayPalEmail('seller@example.com'), 'se***@example.com');
});

test('amounts are sent as exact USD strings', () => {
 assert.equal(formatPayPalAmount(100), '1.00');
 assert.equal(formatPayPalAmount(12345), '123.45');
 assert.equal(formatPayPalAmount(7), '0.07');
 assert.throws(() => formatPayPalAmount(0));
});

test('create payout posts one EMAIL item with a stable sender_batch_id and request id', async () => {
 const { calls, fetchImpl } = fakePayPal(async () => new Response(JSON.stringify({ batch_header: { payout_batch_id: 'BATCH12345', batch_status: 'PENDING' } }), { status: 201 }));
 const result = await createPayPalSellerPayout({ payoutId, receiver: 'seller@example.com', amountMinor: 2550, fetchImpl, env });
 assert.equal(result.batchId, 'BATCH12345');
 const post = calls.find(c => c.url.endsWith('/v1/payments/payouts'));
 assert.ok(post.url.startsWith('https://api-m.paypal.com'));
 const body = JSON.parse(post.init.body);
 assert.equal(body.sender_batch_header.sender_batch_id, paypalSenderBatchId(payoutId, 0));
 assert.equal(post.init.headers['PayPal-Request-Id'], paypalSenderBatchId(payoutId, 0));
 assert.equal(body.items.length, 1);
 assert.deepEqual(body.items[0].amount, { value: '25.50', currency: 'USD' });
 assert.equal(body.items[0].receiver, 'seller@example.com');
 assert.equal(body.items[0].sender_item_id, payoutId);
 assert.equal(body.items[0].recipient_type, 'EMAIL');
});

test('a retry after attempt bump uses a new sender_batch_id', () => {
 assert.notEqual(paypalSenderBatchId(payoutId, 0), paypalSenderBatchId(payoutId, 1));
});

test('403 means Payouts is not enabled and is a definitive rejection', async () => {
 const { fetchImpl } = fakePayPal(async () => new Response(JSON.stringify({ name: 'AUTHORIZATION_ERROR', message: 'Authorization error occurred.' }), { status: 403 }));
 await assert.rejects(createPayPalSellerPayout({ payoutId, receiver: 'seller@example.com', amountMinor: 100, fetchImpl, env }), e => e.definitive === true && /Payouts is not enabled/.test(e.message));
});

test('5xx and network errors are not definitive, so the same batch id is retried', async () => {
 const five = fakePayPal(async () => new Response(JSON.stringify({ name: 'INTERNAL_SERVICE_ERROR' }), { status: 500 }));
 await assert.rejects(createPayPalSellerPayout({ payoutId, receiver: 'seller@example.com', amountMinor: 100, fetchImpl: five.fetchImpl, env }), e => e.definitive === false);
 const down = fakePayPal(async () => { throw new TypeError('fetch failed'); });
 await assert.rejects(createPayPalSellerPayout({ payoutId, receiver: 'seller@example.com', amountMinor: 100, fetchImpl: down.fetchImpl, env }), e => e.definitive === false);
});

test('a duplicate sender_batch_id resolves to the original batch instead of failing', async () => {
 const { fetchImpl } = fakePayPal(async () => new Response(JSON.stringify({ name: 'USER_BUSINESS_ERROR', details: [{ issue: 'DUPLICATE_REQUEST_ID' }], links: [{ href: 'https://api-m.paypal.com/v1/payments/payouts/ORIGBATCH99', rel: 'self' }] }), { status: 400 }));
 const result = await createPayPalSellerPayout({ payoutId, receiver: 'seller@example.com', amountMinor: 100, fetchImpl, env });
 assert.equal(result.batchId, 'ORIGBATCH99');
 assert.equal(result.duplicate, true);
});

test('PayPal status classification', () => {
 assert.equal(classifyPayPalPayoutCheck({ verified: true }).state, 'paid');
 assert.equal(classifyPayPalPayoutCheck({ verified: false, reason: 'batch_not_completed', batchStatus: 'PROCESSING' }).state, 'pending');
 assert.equal(classifyPayPalPayoutCheck({ verified: false, reason: 'batch_not_completed', batchStatus: 'DENIED' }).state, 'failed');
 const unclaimed = classifyPayPalPayoutCheck({ verified: false, reason: 'payout_item_not_successful', itemStatus: 'UNCLAIMED' });
 assert.equal(unclaimed.state, 'pending');
 assert.match(unclaimed.message, /30 days/);
 assert.equal(classifyPayPalPayoutCheck({ verified: false, reason: 'payout_item_not_successful', itemStatus: 'RETURNED' }).state, 'failed');
 assert.equal(classifyPayPalPayoutCheck({ verified: false, reason: 'matching_batch_item_not_found' }).state, 'mismatch');
});

test('readiness follows the PayPal credentials', () => {
 assert.equal(paypalPayoutStatus(env).ready, true);
 assert.equal(paypalPayoutStatus({}).ready, false);
});

test('Seller enters their own PayPal email twice; server re-checks the match', () => {
 assert.match(server, /app\.post\('\/api\/v1\/publisher\/payout-destinations\/paypal'/);
 assert.match(server, /if\(email!==again\)return reply\.code\(400\)/);
 assert.match(server, /ownership_proof_method='seller_paypal_email'/);
 assert.match(server, /payout_cooling_until=now\(\)\+make_interval\(hours=>\$1\)/);
 assert.match(sellerJs, /\/api\/v1\/publisher\/payout-destinations\/paypal/);
 assert.match(migration, /destination_kind='paypal' AND beneficiary_type='developer' AND ownership_proof_method='seller_paypal_email'/);
});

test('PayPal send marks the request started before calling PayPal and settles only after SUCCESS', () => {
 const start = server.indexOf('async function sendSellerPayPalPayout');
 const send = server.slice(start, server.indexOf('async function settleSellerPayPalPayout'));
 assert.ok(send.indexOf('SET auto_send_started_at=now()') < send.indexOf('createPayPalSellerPayout('));
 assert.ok(send.indexOf("COMMIT") < send.indexOf('createPayPalSellerPayout('));
 assert.match(send, /dailyLimitMinor/);
 assert.match(send, /auto_send_attempt=auto_send_attempt\+1/);
 const settle = server.slice(server.indexOf('async function settleSellerPayPalPayout'), server.indexOf('app.setNotFoundHandler('));
 assert.ok(settle.indexOf('verifyPayPalPayoutBatch(') < settle.indexOf('postBalancedTransaction('));
 assert.match(settle, /status='failed'/);
});
