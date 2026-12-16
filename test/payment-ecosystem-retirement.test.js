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
const legacyProviderRetirement = await readFile(new URL('../sql/migrations/059_retire_legacy_provider.sql', import.meta.url), 'utf8');
const packageJson = await readFile(new URL('../package.json', import.meta.url), 'utf8');
const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
const publisherDocs = await readFile(new URL('../docs/PUBLISHER-PORTAL.md', import.meta.url), 'utf8');
const readinessDocs = await readFile(new URL('../docs/PRODUCTION-READINESS.md', import.meta.url), 'utf8');
const adminHtml = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');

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

test('retired checkout provider is absent from active runtime, UI and configuration',()=>{
  assert.doesNotMatch(server,/lemon_squeezy|Lemon Squeezy|LEMON_SQUEEZY|lemon-squeezy/i);
  assert.doesNotMatch(billing,/lemon_squeezy|Lemon Squeezy|LEMON_SQUEEZY|lemon-squeezy/i);
  assert.doesNotMatch(marketplaceUi,/lemon_squeezy|Lemon Squeezy|LEMON_SQUEEZY|lemon-squeezy|lemonsqueezy/i);
  assert.doesNotMatch(ownerUi,/lemon_squeezy|Lemon Squeezy|LEMON_SQUEEZY|lemon-squeezy/i);
  assert.doesNotMatch(envExample,/lemon_squeezy|Lemon Squeezy|LEMON_SQUEEZY|lemon-squeezy/i);
  for(const artifact of [packageJson,readme,publisherDocs,readinessDocs,adminHtml])assert.doesNotMatch(artifact,/lemon_squeezy|Lemon Squeezy|LEMON_SQUEEZY|lemon-squeezy|lemonsqueezy/i);
  assert.match(legacyProviderRetirement,/SET status='expired'/);
  assert.match(legacyProviderRetirement,/BEFORE INSERT OR UPDATE/);
  assert.match(legacyProviderRetirement,/Retired payment provider is not accepted/);
  assert.doesNotMatch(legacyProviderRetirement,/DELETE FROM/i);
});

test('USD payout requests require a current provider-fee acknowledgment on server and both UIs', async () => {
  const { readFile } = await import('node:fs/promises');
  const { PROVIDER_FEE_DISCLOSURE_VERSION } = await import('../src/marketplace/alternative-payments.js');
  const read = p => readFile(new URL(p, import.meta.url), 'utf8');
  const [server, ownerJs, sellerJs, ownerHtml, sellerHtml, migration] = await Promise.all(['../src/server.js', '../public/owner.js', '../public/seller.js', '../public/owner.html', '../public/seller.html', '../sql/migrations/063_payout_provider_fee_acknowledgment.sql'].map(read));
  assert.equal((server.match(/providerFeeAcknowledged:\{type:'boolean',const:true\}/g) || []).length, 2, 'Owner and Seller routes');
  assert.equal((server.match(/feeDisclosureVersion!==PROVIDER_FEE_DISCLOSURE_VERSION/g) || []).length, 2);
  assert.equal((server.match(/provider_fee_disclosure_version,provider_fee_acknowledged_at/g) || []).length, 2, 'acknowledgment is persisted on both inserts');
  assert.ok(ownerJs.includes(PROVIDER_FEE_DISCLOSURE_VERSION) && sellerJs.includes(PROVIDER_FEE_DISCLOSURE_VERSION), 'UI and server share one disclosure version');
  assert.match(ownerHtml, /id="alternative-payout-fee-ack" required/);
  assert.match(sellerHtml, /id="seller-alt-payout-fee-ack" required/);
  assert.match(migration, /provider_fee_acknowledged_at/);
  assert.doesNotMatch(server + ownerJs + sellerJs, /flat (payout )?fee of|USD ?(15|30)\b/i);
});
