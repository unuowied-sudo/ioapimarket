import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { listSellerProfiles } from '../src/marketplace/seller-profiles.js';

const read = p => readFile(new URL(p, import.meta.url), 'utf8');

test('listSellerProfiles lists sellers pending review first, filters status, clamps limit, and never selects secrets', async () => {
  const calls = [];
  const pool = { async query(sql, params) { calls.push({ sql, params }); return { rows: [{ id: 'p1', legal_name: 'Ani', display_name: 'Ani API', technical_email: 'a@example.com', verification_status: 'unverified', verification_notes: null, created_at: '2026-12-16T10:00:00Z', account_email: 'a@example.com', is_active: true }] }; } };
  const rows = await listSellerProfiles(pool, { status: 'unverified', limit: '9999' });
  assert.equal(rows[0].status, 'unverified');
  assert.equal(rows[0].accountEmail, 'a@example.com');
  assert.deepEqual(calls[0].params, ['unverified', 200]);
  assert.ok(!/password|ciphertext/.test(calls[0].sql));
  await listSellerProfiles(pool, { status: "x' OR 1=1" });
  assert.deepEqual(calls[1].params, [null, 50]);
});

test('owner console exposes seller review and the endpoint is owner/admin only', async () => {
  const server = await read('../src/server.js');
  assert.match(server, /app\.get\('\/api\/v1\/admin\/publisher-profiles',async\(req,reply\)=>\{\n if\(!\['owner','admin'\]\.includes\(req\.user\?\.role\)\)return reply\.code\(403\)/);
  const html = await read('../public/owner.html');
  const js = await read('../public/owner.js');
  assert.ok(html.includes('id="sellers-list"'));
  assert.ok(js.includes("'/api/v1/admin/publisher-profiles/'+encodeURIComponent(b.dataset.id)+'/review'"));
  assert.ok(js.includes('esc(p.accountEmail)'));
});

test('seller portal offers one-click wallet connect that uses the existing challenge flow', async () => {
  const html = await read('../public/seller.html');
  const js = await read('../public/seller.js');
  assert.ok(html.indexOf('/wallet-connect.js') > -1 && html.indexOf('/wallet-connect.js') < html.indexOf('/seller.js'));
  assert.ok(html.includes('id="seller-connect-wallet"'));
  for (const step of ['/api/v1/publisher/payout-destinations/alternative', '/ownership-challenge', '/verify-signature']) assert.ok(js.includes(step), step);
});

test('wallet-connect base58 matches the server-side Solana decoding', async () => {
  const src = await read('../public/wallet-connect.js');
  const ctx = { window: {}, TextEncoder, BigInt, Uint8Array };
  vm.runInNewContext(src, ctx);
  const b58 = ctx.window.IOMWallet._base58;
  assert.equal(b58(new Uint8Array([0, 0, 1])), '112');
  assert.equal(b58(new Uint8Array(Buffer.from('hello'))), 'Cn8eVZg');
  assert.equal(ctx.window.IOMWallet.supports('paypal_business'), false);
  assert.equal(ctx.window.IOMWallet.supports('usdt_trc20'), true);
});
