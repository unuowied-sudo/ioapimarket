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

test('Sellers can register and prove their own wallet before identity review, but payouts still require verification', async () => {
  const server = await read('../src/server.js');
  assert.match(server, /SELLER_WALLET_ONBOARDING_STATUSES \} from '\.\/marketplace\/seller-profiles\.js'/);
  const alt = server.slice(server.indexOf("app.post('/api/v1/publisher/payout-destinations/alternative'"), server.indexOf("app.post('/api/v1/publisher/payout-destinations/:id/ownership-challenge'"));
  assert.ok(alt.includes('SELLER_WALLET_ONBOARDING_STATUSES.has(profile.verification_status)'));
  for (const route of ["/api/v1/publisher/payout-destinations/:id/ownership-challenge'", "/api/v1/publisher/payout-destinations/:id/verify-signature'"]) {
    const start = server.indexOf("app.post('" + route.slice(0, -1));
    const body = server.slice(start, start + 1500);
    assert.ok(body.includes('SELLER_WALLET_ONBOARDING_STATUSES.has('), route);
  }
  const payout = server.slice(server.indexOf("app.post('/api/v1/publisher/payouts/alternative'"), server.indexOf("app.post('/api/v1/publisher/payouts/alternative'") + 2500);
  assert.match(payout, /verification_status!=='verified'/);
});

test('owner Verify Seller route is owner/admin only and delegates to the transactional helper', async () => {
  const server = await read('../src/server.js');
  const start = server.indexOf("app.post('/api/v1/admin/publisher-profiles/:id/approve'");
  const body = server.slice(start, server.indexOf("app.post('/api/v1/admin/publisher-profiles/:id/review'"));
  assert.match(body, /if\(!\['owner','admin'\]\.includes\(req\.user\?\.role\)\)return reply\.code\(403\)/);
  assert.match(body, /BEGIN[\s\S]*approveSellerAndConnectWallets[\s\S]*COMMIT/);
  const js = await read('../public/owner.js');
  assert.ok(js.includes("'/api/v1/admin/publisher-profiles/'+encodeURIComponent(a.dataset.id)+'/approve'"));
  assert.ok(js.includes('esc(w.masked'));
});

test('a valid Seller wallet signature connects the wallet immediately while payouts keep admin approval', async () => {
  const server = await read('../src/server.js');
  const start = server.indexOf("app.post('/api/v1/publisher/payout-destinations/:id/verify-signature'");
  const body = server.slice(start, server.indexOf("app.post('/api/v1/publisher/payouts/alternative'"));
  const verifyIdx = body.indexOf('verifyOwnerPayoutWalletSignature(');
  const updateIdx = body.indexOf("SET status='verified',ownership_proof_method='wallet_signature'");
  assert.ok(verifyIdx > -1 && updateIdx > verifyIdx, 'wallet is connected only after the signature is verified');
  assert.match(server, /app\.post\('\/api\/v1\/admin\/payouts\/:id\/review'/);
});

test('Seller workspace tab panels are siblings, so Payouts is visible when its tab is selected', async () => {
  const html = await read('../public/seller.html');
  const ids = ['tab-overview', 'tab-profile', 'tab-library', 'tab-listings', 'tab-payouts'];
  const sectionTags = [...html.matchAll(/<(\/?)section\b([^>]*)>/g)];
  const stack = [];
  let seen = 0;
  for (const m of sectionTags) {
    if (m[1]) { stack.pop(); continue; }
    const id = (m[2].match(/\bid="([^"]*)"/) || [])[1] || null;
    if (ids.includes(id)) { seen++; assert.ok(!stack.some(x => ids.includes(x)), id + ' must not be nested inside another tab panel'); }
    stack.push(id);
  }
  assert.equal(seen, ids.length);
  assert.ok(html.indexOf('id="seller-connect-wallet"') > html.indexOf('id="tab-payouts"'));
});

test('Payouts wallet section is a single button with success/failure toast', async () => {
  const html = await read('../public/seller.html');
  const js = await read('../public/seller.js');
  const section = html.slice(html.indexOf('<h3>Payout wallet</h3>'), html.indexOf('</form>', html.indexOf('<h3>Payout wallet</h3>')));
  assert.equal((section.match(/<button\b/g) || []).length, 1, 'exactly one button');
  assert.ok(!/seller-create-challenge|seller-verify-challenge|challenge-message/.test(html));
  assert.ok(html.includes('id="toast"'));
  assert.match(js, /toast\('Wallet connected: /);
  assert.match(js, /toast\('Failed: '\+msg,'error'\)/);
  assert.match(js, /registerOrResumeWallet/);
});
