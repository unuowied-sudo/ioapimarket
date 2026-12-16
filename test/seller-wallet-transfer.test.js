import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { payoutAddressProblem, buildVerificationTransfer, findCandidateTransfers, normaliseTxId, isSellerCryptoProofMethod, sellerWalletCoolingHours, sellerPayoutMinimumMinor, OFFICIAL_USDT_BEP20_CONTRACT, OFFICIAL_USDT_TRC20_CONTRACT, OFFICIAL_USDC_SOLANA_MINT } from '../src/marketplace/seller-wallet-transfer.js';

const read = p => readFile(new URL(p, import.meta.url), 'utf8');
const SELLER_BSC = '0x1111111111111111111111111111111111111111';
const DEPOSIT_BSC = '0x2222222222222222222222222222222222222222';
const env = { USDT_BEP20_DEPOSIT_ADDRESS: DEPOSIT_BSC, USDT_BEP20_RPC_URL: 'https://bsc.example', TRON_SOLIDITY_API_URL: 'https://tron.example', USDT_TRC20_DEPOSIT_ADDRESS: 'TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL' };

test('backend rejects the token contract, platform wallets and wrong-network addresses as payout destinations', () => {
  assert.match(payoutAddressProblem('usdt_bep20', OFFICIAL_USDT_BEP20_CONTRACT, env), /token contract/);
  assert.match(payoutAddressProblem('usdt_bep20', '0x55d398326f99059fF775485246999027B3197955', env), /token contract/);
  assert.match(payoutAddressProblem('usdt_trc20', OFFICIAL_USDT_TRC20_CONTRACT, env), /token contract/);
  assert.match(payoutAddressProblem('usdc_solana', OFFICIAL_USDC_SOLANA_MINT, env), /token contract/);
  assert.match(payoutAddressProblem('usdt_bep20', DEPOSIT_BSC.toUpperCase().replace('0X', '0x'), env), /platform wallet/);
  assert.match(payoutAddressProblem('usdt_trc20', env.USDT_TRC20_DEPOSIT_ADDRESS, env), /platform wallet/);
  assert.match(payoutAddressProblem('usdt_trc20', SELLER_BSC, env), /network format/);
  assert.match(payoutAddressProblem('usdt_bep20', 'TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL', env), /network format/);
  assert.equal(payoutAddressProblem('usdt_bep20', SELLER_BSC, env), null);
});

test('verification transfer is about 0.10 with a unique micro-unit tag on every network', () => {
  for (const provider of ['usdt_trc20', 'usdc_solana']) {
    const t = buildVerificationTransfer(provider);
    const n = Number(t.display);
    assert.ok(n > 0.1 && n < 0.11, t.display);
    assert.equal(BigInt(t.units), BigInt(Math.round(n * 1e6)));
  }
  const bsc = buildVerificationTransfer('usdt_bep20');
  assert.equal(bsc.contract, OFFICIAL_USDT_BEP20_CONTRACT);
  assert.ok(BigInt(bsc.units) > 10n ** 17n && BigInt(bsc.units) < 11n * 10n ** 16n);
});

test('BSC detection filters logs by token contract, sender wallet and platform deposit, and advances the cursor', async () => {
  const calls = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body); calls.push(body);
    if (body.method === 'eth_blockNumber') return { ok: true, json: async () => ({ result: '0x1388' }) };
    if (body.method === 'eth_getLogs') return { ok: true, json: async () => ({ result: [{ transactionHash: '0x' + 'ab'.repeat(32) }] }) };
    throw new Error('unexpected ' + body.method);
  };
  const r = await findCandidateTransfers({ provider: 'usdt_bep20', sender: SELLER_BSC, deposit: DEPOSIT_BSC, since: new Date().toISOString(), cursor: '1000', env, fetchImpl });
  assert.deepEqual(r.candidates, ['0x' + 'ab'.repeat(32)]);
  const logs = calls.filter(c => c.method === 'eth_getLogs');
  assert.equal(logs[0].params[0].address, OFFICIAL_USDT_BEP20_CONTRACT);
  assert.equal(logs[0].params[0].fromBlock, '0x3e8');
  assert.equal(logs[0].params[0].topics[1], '0x' + SELLER_BSC.slice(2).padStart(64, '0'));
  assert.equal(logs[0].params[0].topics[2], '0x' + DEPOSIT_BSC.slice(2).padStart(64, '0'));
  assert.equal(r.cursor, String(5000 + 1 - 20));
});

test('TRON detection keeps only confirmed transfers from the seller to the platform deposit', async () => {
  let requested;
  const fetchImpl = async url => { requested = new URL(url); return { ok: true, json: async () => ({ data: [
    { transaction_id: 'aa'.repeat(32), from: 'TJCnKsPa7y5okkXvQAidZBzqx3QyQ6sxMW', to: env.USDT_TRC20_DEPOSIT_ADDRESS },
    { transaction_id: 'bb'.repeat(32), from: 'TJCnKsPa7y5okkXvQAidZBzqx3QyQ6sxMW', to: 'TJCnKsPa7y5okkXvQAidZBzqx3QyQ6sxMW' }
  ] }) }; };
  const r = await findCandidateTransfers({ provider: 'usdt_trc20', sender: 'TJCnKsPa7y5okkXvQAidZBzqx3QyQ6sxMW', deposit: env.USDT_TRC20_DEPOSIT_ADDRESS, since: '2026-12-16T00:00:00Z', env, fetchImpl });
  assert.deepEqual(r.candidates, ['aa'.repeat(32)]);
  assert.equal(requested.searchParams.get('only_from'), 'true');
  assert.equal(requested.searchParams.get('only_confirmed'), 'true');
  assert.equal(requested.searchParams.get('contract_address'), OFFICIAL_USDT_TRC20_CONTRACT);
});

test('pasted transaction ids are normalised per network and junk is refused', () => {
  assert.equal(normaliseTxId('usdt_bep20', '0x' + 'AB'.repeat(32)), '0x' + 'ab'.repeat(32));
  assert.equal(normaliseTxId('usdt_trc20', '0x' + 'AB'.repeat(32)), 'ab'.repeat(32));
  assert.equal(normaliseTxId('usdt_bep20', 'hello'), null);
  assert.equal(normaliseTxId('usdc_solana', '0x12'), null);
});

test('proof methods, cooling period and payout minimum defaults', () => {
  for (const m of ['wallet_signature', 'verification_transfer', 'address_confirmation']) assert.ok(isSellerCryptoProofMethod(m));
  assert.equal(isSellerCryptoProofMethod('manual_paypal_review'), false);
  assert.equal(sellerWalletCoolingHours({}), 24);
  assert.equal(sellerWalletCoolingHours({ SELLER_WALLET_COOLING_HOURS: '0' }), 0);
  assert.equal(sellerWalletCoolingHours({ SELLER_WALLET_COOLING_HOURS: 'abc' }), 24);
  assert.equal(sellerPayoutMinimumMinor({}), 100);
});

test('routes, migration and seller page wire up both no-signature options', async () => {
  const server = await read('../src/server.js');
  for (const route of ['/transfer-challenge', '/transfer-check', '/confirm-address', "/api/v1/publisher/payout-destinations/:id/label"]) assert.ok(server.includes(route), route);
  assert.ok(server.includes('acknowledgeNoOwnershipProof:{type:\'boolean\',const:true}'));
  assert.ok(server.includes('payout_cooling_until&&new Date(destination.payout_cooling_until).getTime()>Date.now()'));
  assert.ok(server.includes('sweepPendingTransferVerifications(pool'));
  const migration = await read('../sql/migrations/066_seller_wallet_transfer_verification.sql');
  assert.match(migration, /beneficiary_type='developer' AND ownership_proof_method='verification_transfer' AND ownership_proof_reference IS NOT NULL/);
  assert.match(migration, /beneficiary_type='developer' AND ownership_proof_method='address_confirmation'/);
  assert.match(migration, /'seller_wallet_verification'/);
  const js = await read('../public/seller.js'), html = await read('../public/seller.html');
  for (const v of ['value="transfer" checked', 'value="confirm"', 'value="signature"', 'id="seller-alt-address-confirm"', 'id="seller-alt-label"', 'id="seller-first-payout-hint"']) assert.ok(html.includes(v), v);
  for (const v of ['/transfer-challenge', '/transfer-check', '/confirm-address', "toast('Failed: '"]) assert.ok(js.includes(v), v);
});
