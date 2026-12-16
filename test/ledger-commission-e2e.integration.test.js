import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { ensureBillingAccount, postBalancedTransaction, getBillingBalance, buildUsageLedgerPostings, buildOwnerRevenueAllocationPostings } from '../src/marketplace/billing.js';
import { calculateRevenueSplit, decideUsageCharge } from '../src/marketplace/purchases.js';

const databaseUrl = process.env.TEST_DATABASE_URL;

test('commission is exactly 1500 bps for a sweep of amounts and the split always sums to the charge', () => {
  for (const total of [1, 5, 6, 7, 99, 100, 101, 999, 1000, 12345, 99999999n, 1000000000000n]) {
    const s = calculateRevenueSplit(total);
    assert.equal(BigInt(s.platformFeeMinor) + BigInt(s.developerEarningMinor), BigInt(total));
    assert.equal(BigInt(s.platformFeeMinor), BigInt(total) * 1500n / 10000n);
    assert.ok(BigInt(s.developerEarningMinor) >= BigInt(total) - BigInt(total) * 1500n / 10000n);
  }
  assert.deepEqual(calculateRevenueSplit(10000), { totalMinor: '10000', platformFeeMinor: '1500', developerEarningMinor: '8500' });
  assert.throws(() => calculateRevenueSplit(100, 6000));
  assert.throws(() => calculateRevenueSplit(-1));
});

test('free and included calls carry no charge and no fee', () => {
  const d = decideUsageCharge({ callsUsed: 3, includedCalls: 10, maxCalls: null, chargeModel: 'per_skill', perCallPriceMinor: 0, overageEnabled: false, overagePriceMinor: 0 });
  assert.equal(d.chargeMinor, '0');
  assert.throws(() => buildUsageLedgerPostings({ walletId: 'w', sellerId: 's', platformId: 'p', amountMinor: '0', platformFeeMinor: '0', developerEarningMinor: '0' }), 'a zero-value call must not create a ledger transaction');
  assert.throws(() => buildUsageLedgerPostings({ walletId: 'w', sellerId: 's', platformId: 'p', amountMinor: '100', platformFeeMinor: '16', developerEarningMinor: '85' }), 'unbalanced split is rejected');
});

test('charge, commission allocation to Owner, refund reversal and idempotent replay balance in PostgreSQL', { skip: !databaseUrl }, async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
  const client = await pool.connect();
  const tag = randomUUID(), ref = Object.fromEntries(['buyer', 'seller', 'platform', 'owner', 'psp'].map(k => [k, randomUUID()]));
  const cur = 'USD';
  try {
    await client.query('BEGIN');
    const wallet = await ensureBillingAccount(client, { type: 'buyer_wallet', ownerRef: ref.buyer, currency: cur });
    const seller = await ensureBillingAccount(client, { type: 'seller_payable', ownerRef: ref.seller, currency: cur });
    const platform = await ensureBillingAccount(client, { type: 'platform_revenue', ownerRef: ref.platform, currency: cur });
    const owner = await ensureBillingAccount(client, { type: 'owner_payable', ownerRef: ref.owner, currency: cur });
    const clearing = await ensureBillingAccount(client, { type: 'psp_clearing', ownerRef: ref.psp, currency: cur, normalBalance: 'debit' });
    const bal = async (type, ref) => BigInt(await getBillingBalance(client, { type, ownerRef: ref, currency: cur }));

    // Top-up: PSP clearing debit, buyer wallet credit.
    await postBalancedTransaction(client, { idempotencyKey: 'topup:' + tag, source: 'wallet_topup', description: 't', postings: [{ accountId: clearing, debit: '5000' }, { accountId: wallet, credit: '5000' }] });
    const split = calculateRevenueSplit(1999);
    const charge = buildUsageLedgerPostings({ walletId: wallet, sellerId: seller, platformId: platform, amountMinor: '1999', platformFeeMinor: split.platformFeeMinor, developerEarningMinor: split.developerEarningMinor });
    await postBalancedTransaction(client, { idempotencyKey: 'charge:' + tag, source: 'marketplace_call_usage', description: 'c', postings: charge });
    await postBalancedTransaction(client, { idempotencyKey: 'alloc:' + tag, source: 'marketplace_call_usage', description: 'a', postings: buildOwnerRevenueAllocationPostings({ platformId: platform, ownerPayableId: owner, amountMinor: split.platformFeeMinor }) });
    assert.equal(await bal('buyer_wallet', ref.buyer), 3001n);
    assert.equal(await bal('seller_payable', ref.seller), BigInt(split.developerEarningMinor));
    assert.equal(await bal('owner_payable', ref.owner), BigInt(split.platformFeeMinor));
    assert.equal(await bal('platform_revenue', ref.platform), 0n);

    // Replaying the same idempotency key must not double-post.
    await postBalancedTransaction(client, { idempotencyKey: 'charge:' + tag, source: 'marketplace_call_usage', description: 'c', postings: charge });
    assert.equal(await bal('buyer_wallet', ref.buyer), 3001n);

    // Refund reverses the ORIGINAL split, even if the configured rate changed afterwards.
    await postBalancedTransaction(client, { idempotencyKey: 'refund:' + tag, source: 'marketplace_call_refund', description: 'r', postings: buildUsageLedgerPostings({ walletId: wallet, sellerId: seller, platformId: platform, amountMinor: '1999', platformFeeMinor: split.platformFeeMinor, developerEarningMinor: split.developerEarningMinor, direction: 'refund' }) });
    await postBalancedTransaction(client, { idempotencyKey: 'refund-owner:' + tag, source: 'marketplace_call_refund', description: 'ro', postings: buildOwnerRevenueAllocationPostings({ platformId: platform, ownerPayableId: owner, amountMinor: split.platformFeeMinor, direction: 'reverse' }) });
    assert.equal(await bal('buyer_wallet', ref.buyer), 5000n);
    assert.equal(await bal('seller_payable', ref.seller), 0n);
    assert.equal(await bal('owner_payable', ref.owner), 0n);
    assert.equal(await bal('platform_revenue', ref.platform), 0n);

    // Database-level protection: unbalanced / duplicate postings are rejected.
    await assert.rejects(postBalancedTransaction(client, { idempotencyKey: 'bad:' + tag, source: 'api_usage', description: 'x', postings: [{ accountId: wallet, debit: '10' }, { accountId: seller, credit: '9' }] }));
    // Total ledger for this tag is zero-sum.
    const sum = (await client.query("SELECT COALESCE(sum(p.debit_minor)-sum(p.credit_minor),0)::text AS d FROM marketplace_ledger_postings p JOIN marketplace_billing_accounts a ON a.id=p.account_id WHERE a.owner_ref::text = ANY($1)", [Object.values(ref)])).rows[0].d;
    assert.equal(sum, '0');
    await client.query('ROLLBACK');
  } finally { client.release(); await pool.end(); }
});
