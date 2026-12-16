import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { listSellerProfiles, approveSellerAndConnectWallets } from '../src/marketplace/seller-profiles.js';

const databaseUrl = process.env.TEST_DATABASE_URL;

test('owner sees a new Seller with their signed wallet and verifies them in one step', { skip: !databaseUrl }, async () => {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    const tag = randomUUID().slice(0, 8);
    const owner = (await client.query("INSERT INTO admin_users(email,password_hash,role) VALUES($1,'x','admin') RETURNING id", ['owner-' + tag + '@example.com'])).rows[0];
    const seller = (await client.query("INSERT INTO admin_users(email,password_hash,role) VALUES($1,'x','seller') RETURNING id", ['seller-' + tag + '@example.com'])).rows[0];
    const profile = (await client.query("INSERT INTO developer_profiles(owner_user_id,legal_name,display_name,technical_email) VALUES($1,'Seller Legal','Seller API',$2) RETURNING id", [seller.id, 'seller-' + tag + '@example.com'])).rows[0];
    const wallet = (await client.query(`INSERT INTO marketplace_payout_destinations(beneficiary_type,beneficiary_id,provider,destination_kind,payout_currency,payout_asset,payout_network,payout_identifier_ciphertext,payout_identifier_fingerprint,payout_identifier_masked,account_fingerprint,status,ownership_proof_method,ownership_proof_verified_at)
      VALUES('developer',$1,'usdt_bep20','crypto','USD','USDT','BEP20','cipher',$2,'0xabcd…1234',$2,'verified','wallet_signature',now()) RETURNING id`, [profile.id, 'fp-' + tag])).rows[0];

    const before = (await listSellerProfiles(client)).find(p => p.id === profile.id);
    assert.equal(before.status, 'unverified');
    assert.equal(before.wallets.length, 1);
    assert.equal(before.wallets[0].status, 'verified');
    assert.equal(before.wallets[0].proved, true);
    assert.equal(before.wallets[0].masked, '0xabcd…1234');

    const result = await approveSellerAndConnectWallets(client, { profileId: profile.id, actorId: owner.id });
    assert.equal(result.verification_status, 'verified');
    assert.equal((await client.query('SELECT verification_status FROM developer_profiles WHERE id=$1', [profile.id])).rows[0].verification_status, 'verified');
    assert.equal((await client.query('SELECT status FROM marketplace_payout_destinations WHERE id=$1', [wallet.id])).rows[0].status, 'verified');
    assert.equal(Number((await client.query("SELECT count(*) FROM audit_events WHERE resource_id=$1 AND action='publisher.profile_reviewed'", [profile.id])).rows[0].count), 1);

    await client.query("UPDATE developer_profiles SET verification_status='suspended' WHERE id=$1", [profile.id]);
    const blocked = await approveSellerAndConnectWallets(client, { profileId: profile.id, actorId: owner.id });
    assert.equal(blocked.status, 409);
    assert.equal((await approveSellerAndConnectWallets(client, { profileId: randomUUID(), actorId: owner.id })).status, 404);
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    await client.end();
  }
});
