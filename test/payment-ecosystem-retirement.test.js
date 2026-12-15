import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server = await readFile(new URL('../src/server.js', import.meta.url), 'utf8');
const billing = await readFile(new URL('../src/marketplace/billing.js', import.meta.url), 'utf8');
const migration = await readFile(new URL('../sql/migrations/044_retire_xendit_payment_provider.sql', import.meta.url), 'utf8');
const trc20Migration = await readFile(new URL('../sql/migrations/045_add_trc20_buyer_wallet_rail.sql', import.meta.url), 'utf8');
const retirementMigration = await readFile(new URL('../sql/migrations/049_retire_xendit_and_wise.sql', import.meta.url), 'utf8');
const marketplaceUi = await readFile(new URL('../public/marketplace.js', import.meta.url), 'utf8');
const ownerUi = await readFile(new URL('../public/owner.html', import.meta.url), 'utf8');
const envExample = await readFile(new URL('../.env.example', import.meta.url), 'utf8');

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

test('Wise is absent from active runtime, UI and configuration while historical records are retained',()=>{
  const buyerMethods=server.slice(server.indexOf("app.get('/api/v1/customers/wallet/payment-methods'"),server.indexOf("app.post('/api/v1/customers/wallet/alternative-topups'"));
  assert.doesNotMatch(buyerMethods,/wise_transfer|wise_business|WISE_/i);
  assert.match(server,/Wise payout requests are retired/);
  assert.doesNotMatch(marketplaceUi,/wise_transfer|Wise bank transfer/i);
  assert.doesNotMatch(ownerUi,/wise_business|Wise Business|wise_balance/i);
  assert.doesNotMatch(envExample,/WISE_/i);
  assert.match(retirementMigration,/status='expired'/);
  assert.match(retirementMigration,/status='disabled'/);
  assert.match(retirementMigration,/reject_wise_buyer_payment_intents/);
  assert.match(retirementMigration,/reject_wise_payout_destinations/);
  assert.match(retirementMigration,/reject_wise_owner_settlement_accounts/);
  assert.match(retirementMigration,/reject_retired_provider_reference/);
  assert.doesNotMatch(retirementMigration,/DELETE FROM/i);
});

test('Buyer wallet exposes TRC-20 only through the configured official-rail verifier', () => {
  assert.match(server, /id:'usdt_trc20',label:'USDT \(TRC-20\)'/);
  assert.match(server, /verifyTrc20Payment\(transactionReference/);
  assert.match(server, /TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t/);
  assert.match(trc20Migration, /'usdt_trc20'/);
  assert.match(trc20Migration, /'tron_rpc'/);
});

const lemonRetirement = await readFile(new URL('../sql/migrations/059_retire_lemon_squeezy.sql', import.meta.url), 'utf8');

test('Lemon Squeezy is retired from active Buyer payment rails without deleting financial history',()=>{
 const buyerMethods=server.slice(server.indexOf("app.get('/api/v1/customers/wallet/payment-methods'"),server.indexOf("app.post('/api/v1/customers/wallet/alternative-topups'"));
 const topupRoute=server.slice(server.indexOf("app.post('/api/v1/customers/wallet/alternative-topups'"),server.indexOf("app.post('/api/v1/customers/wallet/alternative-topups/tx'"));
 assert.doesNotMatch(buyerMethods,/lemon_squeezy|Lemon Squeezy/i);
 assert.doesNotMatch(topupRoute,/lemon_squeezy|LEMON_SQUEEZY|createLemonSqueezyCheckout/i);
 assert.match(server,/integrations\\/lemon-squeezy\\/buyer-webhook/);
 assert.match(server,/code\\(410\\)/);
 assert.match(lemonRetirement,/SET status='expired'/);
 assert.match(lemonRetirement,/eligibility_status='disabled'/);
 assert.doesNotMatch(lemonRetirement,/DELETE FROM/i);
});
