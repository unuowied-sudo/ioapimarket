import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server = await readFile(new URL('../src/server.js', import.meta.url), 'utf8');
const billing = await readFile(new URL('../src/marketplace/billing.js', import.meta.url), 'utf8');
const migration = await readFile(new URL('../sql/migrations/044_retire_xendit_payment_provider.sql', import.meta.url), 'utf8');
const trc20Migration = await readFile(new URL('../sql/migrations/045_add_trc20_buyer_wallet_rail.sql', import.meta.url), 'utf8');

test('Xendit is not exposed as an active runtime payment provider', () => {
  assert.doesNotMatch(server, /XENDIT_(?:SECRET_KEY|CALLBACK_TOKEN)/);
  assert.equal(server.includes('/api/v1/integrations/xendit/payment-sessions'), false);
  assert.equal(server.includes('api.xendit.co'), false);
  assert.doesNotMatch(server, /provider='xendit'/);
  assert.doesNotMatch(billing, /verifyXenditCallbackToken|validateXenditPaymentSessionEvent/i);
});

test('retirement preserves history and expires only pending Xendit intents', () => {
  assert.match(migration, /provider='xendit' AND status='pending'/);
  assert.match(migration, /SET status='expired'/);
  assert.doesNotMatch(migration, /DELETE FROM marketplace_payment_intents/i);
});

test('Buyer wallet exposes TRC-20 only through the configured official-rail verifier', () => {
  assert.match(server, /id:'usdt_trc20',label:'USDT \(TRC-20\)'/);
  assert.match(server, /verifyTrc20Payment\(req\.body\.transactionReference/);
  assert.match(server, /TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t/);
  assert.match(trc20Migration, /'usdt_trc20'/);
  assert.match(trc20Migration, /'tron_rpc'/);
});
