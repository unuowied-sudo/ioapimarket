import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import pg from 'pg';

const databaseUrl = process.env.TEST_DATABASE_URL;
process.env.MARKETPLACE_PAYOUT_ENCRYPTION_KEY ||= randomBytes(32).toString('base64');
const { encryptPayoutIdentifier, getBillingBalance } = await import('../src/marketplace/billing.js');
const { issueTransferChallenge, checkTransferVerification, confirmAddressWithoutProof, sweepPendingTransferVerifications } = await import('../src/marketplace/seller-wallet-transfer.js');

const DEPOSIT = '0x2222222222222222222222222222222222222222';
const env = { USDT_BEP20_DEPOSIT_ADDRESS: DEPOSIT, USDT_BEP20_RPC_URL: 'https://bsc.example', USDT_BEP20_MIN_CONFIRMATIONS: '15', SELLER_WALLET_COOLING_HOURS: '24' };
const pad = a => '0x' + a.slice(2).toLowerCase().padStart(64, '0');

async function seedSeller(pool, address) {
  const tag = randomUUID().slice(0, 8);
  const user = (await pool.query("INSERT INTO admin_users(email,password_hash,role) VALUES($1,'x','seller') RETURNING id", ['s-' + tag + '@example.com'])).rows[0];
  const profile = (await pool.query("INSERT INTO developer_profiles(owner_user_id,legal_name,display_name,technical_email) VALUES($1,'Seller','Seller API',$2) RETURNING id", [user.id, 's-' + tag + '@example.com'])).rows[0];
  const dest = (await pool.query(`INSERT INTO marketplace_payout_destinations(beneficiary_type,beneficiary_id,provider,destination_kind,payout_currency,payout_asset,payout_network,payout_identifier_ciphertext,payout_identifier_fingerprint,payout_identifier_masked,account_fingerprint,status,label)
    VALUES('developer',$1,'usdt_bep20','crypto','USD','USDT','BEP20',$2,$3,'0x…',$3,'pending','Trust Wallet') RETURNING id`, [profile.id, encryptPayoutIdentifier(address), 'fp-' + tag])).rows[0];
  return { user, profile, dest };
}

function fakeChain({ sender, unitsRef, txHash, confirmations = 20 }) {
  return async (_url, init) => {
    const { method, params } = JSON.parse(init.body);
    const result = {
      eth_blockNumber: '0x' + (1000 + confirmations).toString(16),
      eth_chainId: '0x38',
      eth_getLogs: [{ transactionHash: txHash }],
      eth_getTransactionReceipt: params?.[0] === txHash ? { status: '0x1', transactionHash: txHash, blockNumber: '0x' + (1001).toString(16), logs: [{ address: '0x55d398326f99059ff775485246999027b3197955', topics: ['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', pad(sender), pad(DEPOSIT)], data: '0x' + BigInt(unitsRef.units).toString(16) }] } : null
    }[method];
    return { ok: true, json: async () => ({ jsonrpc: '2.0', id: 1, result }) };
  };
}

test('verification transfer from the seller wallet verifies it, starts cooling and credits 0.10 USD', { skip: !databaseUrl }, async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 3 });
  const realFetch = globalThis.fetch;
  try {
    const sender = '0x' + randomBytes(20).toString('hex');
    const { profile, dest } = await seedSeller(pool, sender);
    const txHash = '0x' + randomBytes(32).toString('hex');
    const unitsRef = { units: '0' };
    globalThis.fetch = fakeChain({ sender, unitsRef, txHash });

    const issued = await issueTransferChallenge(pool, { destinationId: dest.id, profileId: profile.id, env });
    assert.equal(issued.challenge.depositAddress, DEPOSIT);
    assert.ok(Number(issued.challenge.amount) > 0.1 && Number(issued.challenge.amount) < 0.11);
    const again = await issueTransferChallenge(pool, { destinationId: dest.id, profileId: profile.id, env });
    assert.equal(again.challenge.amount, issued.challenge.amount, 'an open challenge is reused, not regenerated');

    // A transfer of a different amount does not verify.
    unitsRef.units = '100000000000000000';
    assert.equal((await checkTransferVerification(pool, { destinationId: dest.id, profileId: profile.id, env })).status, 'waiting');

    unitsRef.units = (await pool.query('SELECT transfer_challenge_units FROM marketplace_payout_destinations WHERE id=$1', [dest.id])).rows[0].transfer_challenge_units;
    const swept = await sweepPendingTransferVerifications(pool, { env, limit: 500 });
    assert.ok(swept.verified >= 0);
    await pool.query("UPDATE marketplace_payout_destinations SET transfer_last_checked_at=NULL WHERE id=$1 AND status='pending'", [dest.id]);
    const r = await checkTransferVerification(pool, { destinationId: dest.id, profileId: profile.id, env });
    assert.equal(r.status, 'verified');
    const row = (await pool.query('SELECT status,ownership_proof_method,ownership_proof_reference,payout_cooling_until,transfer_challenge_units FROM marketplace_payout_destinations WHERE id=$1', [dest.id])).rows[0];
    assert.equal(row.status, 'verified');
    assert.equal(row.ownership_proof_method, 'verification_transfer');
    assert.equal(row.ownership_proof_reference, txHash);
    assert.equal(row.transfer_challenge_units, null);
    assert.ok(new Date(row.payout_cooling_until).getTime() > Date.now() + 23 * 3600 * 1000);
    assert.equal(String(await getBillingBalance(pool, { type: 'seller_payable', ownerRef: profile.id, currency: 'USD' })), '10');

    // The same transaction cannot verify another seller's wallet.
    const other = await seedSeller(pool, sender.replace(/.$/, c => (c === 'a' ? 'b' : 'a')));
    await issueTransferChallenge(pool, { destinationId: other.dest.id, profileId: other.profile.id, env });
    assert.notEqual((await checkTransferVerification(pool, { destinationId: other.dest.id, profileId: other.profile.id, manualTxId: txHash, env })).status, 'verified');
  } finally { globalThis.fetch = realFetch; await pool.end(); }
});

test('address confirmation needs the exact address and is allowed only for seller wallets', { skip: !databaseUrl }, async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
  try {
    const address = '0x' + randomBytes(20).toString('hex');
    const { user, profile, dest } = await seedSeller(pool, address);
    const wrong = await confirmAddressWithoutProof(pool, { destinationId: dest.id, profileId: profile.id, typedAddress: address.slice(0, -1) + (address.endsWith('0') ? '1' : '0'), actorId: user.id, env });
    assert.equal(wrong.status, 400);
    const ok = await confirmAddressWithoutProof(pool, { destinationId: dest.id, profileId: profile.id, typedAddress: address.toUpperCase().replace('0X', '0x'), actorId: user.id, env });
    assert.equal(ok.proofMethod, 'address_confirmation');
    assert.equal((await pool.query('SELECT status FROM marketplace_payout_destinations WHERE id=$1', [dest.id])).rows[0].status, 'verified');
    await assert.rejects(pool.query("UPDATE marketplace_payout_destinations SET beneficiary_type='owner',beneficiary_id=$2 WHERE id=$1", [dest.id, user.id]), /ownership_proof_check|check constraint/);
  } finally { await pool.end(); }
});
