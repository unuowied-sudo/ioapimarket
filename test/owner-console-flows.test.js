import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { validateUpstreamAuthInput, applyUpstreamCredential, hasUpstreamCredential, openApiTools, cacheTtlSeconds } from '../src/marketplace/buyer-mcp.js';
import { validateRemoteEndpoint, sellerHostPolicy } from '../src/mcp/policy.js';
import { encryptMcpCredential, decryptMcpCredential } from '../src/mcp/credentials.js';

const server = await readFile(new URL('../src/server.js', import.meta.url), 'utf8');
const readiness = await readFile(new URL('../src/marketplace/payment-readiness.js', import.meta.url), 'utf8');
const ownerJs = await readFile(new URL('../public/owner.js', import.meta.url), 'utf8');
const sellerHtml = await readFile(new URL('../public/seller.html', import.meta.url), 'utf8');
const migration = await readFile(new URL('../sql/migrations/064_seller_listing_upstream_credentials.sql', import.meta.url), 'utf8');
const OFFICIAL_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

test('USDC Solana mint is the official Circle mint everywhere it is checked', () => {
  assert.ok(readiness.includes(`'${OFFICIAL_USDC}'`));
  const mints = server.match(/EPjFW[1-9A-HJ-NP-Za-km-z]+/g) || [];
  assert.deepEqual([...new Set(mints)], [OFFICIAL_USDC]);
  assert.match(server, /mintAddress:OFFICIAL_USDC_SOLANA_MINT,recipientOwner:recipient/);
});

test('Owner pays Seller payouts only after the exact treasury transfer is verified on-chain', () => {
  const start = server.indexOf("app.post('/api/v1/owner/seller-payouts/:id/pay'");
  const route = server.slice(start, server.indexOf("app.post('/api/v1/owner/seller-payouts/:id/reject'", start));
  assert.match(route, /req\.user\?\.role!=='owner'/);
  assert.match(route, /verifyOutgoingCryptoPayoutTransfer\(/);
  assert.match(route, /if\(!verification\?\.verified\)/);
  assert.match(route, /await sellerPayoutSnapshot\(req\.params\.id\)/);
  const helper = server.slice(server.indexOf('async function sellerPayoutSnapshot('), start);
  assert.match(helper, /cryptoPayoutRailConfigReady\(snapshot\.provider\)/);
  assert.match(helper, /!isSellerCryptoProofMethod\(snapshot\.ownership_proof_method\)/);
  assert.match(route, /FOR UPDATE/);
  assert.match(route, /balance<BigInt\(payout\.amount_minor\)/);
  assert.match(route, /idempotencyKey:'payout-reserve:'\+payout\.id/);
  assert.match(route, /idempotencyKey:'payout-paid:'\+payout\.id/);
  assert.match(route, /error\.code==='23505'/);
  assert.match(server, /function verifyOutgoingCryptoPayoutTransfer[\s\S]*?senderAddress:process\.env\.BEP20_PAYOUT_TREASURY_ADDRESS/);
});

test('Owner can resolve unknown Buyer calls and review Seller listings', () => {
  assert.match(server, /app\.get\('\/api\/v1\/admin\/marketplace-refunds',async\(req,reply\)=>\{\n if\(!\['owner','admin'\]\.includes\(req\.user\.role\)\)/);
  assert.match(server, /app\.get\('\/api\/v1\/admin\/apis',async/);
  assert.match(server, /UPDATE api_listings SET status='submitted',updated_at=now\(\) WHERE id=\$1 AND status IN \('draft','reviewing','rejected'\)/);
  assert.match(ownerJs, /\/api\/v1\/owner\/seller-payouts/);
  assert.match(ownerJs, /\/api\/v1\/admin\/marketplace-refunds\//);
  assert.match(ownerJs, /\/api\/v1\/admin\/apis\?status=submitted/);
});

test('Seller plans are USD-only because Buyers can only fund USD wallets', () => {
  assert.match(server, /currency:\{type:'string',enum:\['USD'\]\},billingInterval/);
  assert.doesNotMatch(sellerHtml, /<option>IDR<\/option>/);
  assert.match(sellerHtml, /<option value="paypal_business">PayPal \(email\)<\/option>/);
});

test('Seller upstream auth input validation', () => {
  assert.equal(validateUpstreamAuthInput({ type: 'none' }), null);
  assert.equal(validateUpstreamAuthInput({ type: 'bearer', secret: 'abc' }), null);
  assert.equal(validateUpstreamAuthInput({ type: 'header', name: 'X-API-Key', secret: 'abc' }), null);
  assert.equal(validateUpstreamAuthInput({ type: 'header', name: 'Authorization', secret: 'Token abc' }), null);
  assert.equal(validateUpstreamAuthInput({ type: 'query', name: 'api_key', secret: 'abc' }), null);
  assert.ok(validateUpstreamAuthInput({ type: 'bearer' }));
  assert.ok(validateUpstreamAuthInput({ type: 'bearer', secret: 'a\nb' }));
  assert.ok(validateUpstreamAuthInput({ type: 'header', name: 'Cookie', secret: 'x' }));
  assert.ok(validateUpstreamAuthInput({ type: 'header', name: 'bad name', secret: 'x' }));
  assert.ok(validateUpstreamAuthInput({ type: 'none', secret: 'x' }));
  assert.ok(validateUpstreamAuthInput({ type: 'basic', secret: 'x' }));
});

test('Seller credential is decrypted and injected by style, and never cached', () => {
  const key = randomBytes(32).toString('base64');
  const enc = encryptMcpCredential('s3cret', key);
  const decrypt = record => decryptMcpCredential(record, key);
  const base = { upstream_credential_ciphertext: enc.ciphertext, upstream_credential_nonce: enc.nonce, upstream_credential_tag: enc.tag, upstream_credential_version: 1 };
  let headers = new Headers(), url = new URL('https://api.example.com/v1');
  applyUpstreamCredential({ ...base, upstream_auth_type: 'bearer' }, headers, url, { decrypt });
  assert.equal(headers.get('authorization'), 'Bearer s3cret');
  headers = new Headers();
  applyUpstreamCredential({ ...base, upstream_auth_type: 'header', upstream_auth_name: 'X-API-Key' }, headers, url, { decrypt });
  assert.equal(headers.get('x-api-key'), 's3cret');
  headers = new Headers(); url = new URL('https://api.example.com/v1?api_key=buyer');
  applyUpstreamCredential({ ...base, upstream_auth_type: 'query', upstream_auth_name: 'api_key' }, headers, url, { decrypt });
  assert.equal(url.searchParams.get('api_key'), 's3cret');
  headers = new Headers();
  applyUpstreamCredential({ upstream_auth_type: 'none' }, headers, url);
  assert.equal(headers.get('authorization'), null);
  assert.throws(() => applyUpstreamCredential({ upstream_auth_type: 'env_ref', upstream_auth_ref: 'MCP_SECRET_X' }, new Headers(), url, { env: {} }), e => e.code === 'UPSTREAM_NOT_SENT');
  assert.equal(hasUpstreamCredential({ upstream_auth_type: 'query' }), true);
  assert.equal(hasUpstreamCredential({ upstream_auth_type: 'none' }), false);
  const tool = { method: 'GET', operationId: 'op' };
  const policy = { cache: { eligible: true, ttlSeconds: 60 } };
  assert.equal(cacheTtlSeconds(policy, tool, { upstream_auth_type: 'header' }), 0);
});

test('the Seller key parameter is hidden from Buyer tool schemas', () => {
  const listing = { slug: 'demo', upstream_auth_type: 'query', upstream_auth_name: 'api_key', openapi_document: { paths: { '/x': { get: { operationId: 'x', parameters: [{ in: 'query', name: 'api_key' }, { in: 'query', name: 'q' }] } } } } };
  const [tool] = openApiTools(listing);
  assert.deepEqual(Object.keys(tool.inputSchema.properties), ['q']);
});

test('Seller hosts need no manual allowlist but stay public HTTPS only', () => {
  assert.equal(sellerHostPolicy(''), '*');
  assert.equal(sellerHostPolicy('api.example.com'), 'api.example.com');
  assert.equal(validateRemoteEndpoint('https://api.example.com/v1', '*').ok, true);
  assert.equal(validateRemoteEndpoint('http://api.example.com/v1', '*').ok, false);
  assert.equal(validateRemoteEndpoint('http://localhost:3000', '*').ok, false);
  assert.equal(validateRemoteEndpoint('https://metadata.google.internal', '*').ok, false);
  assert.equal(validateRemoteEndpoint('https://intranet', '*').ok, false);
  assert.equal(validateRemoteEndpoint('https://10.0.0.5', '*').ok, false);
  assert.equal(validateRemoteEndpoint('https://other.example.com', 'api.example.com').ok, false);
  assert.equal(validateRemoteEndpoint('https://api.example.com', '').ok, false);
});

test('upstream credential migration enforces encrypted shape', () => {
  assert.match(migration, /upstream_auth_type IN \('env_ref','none','bearer','header','query'\)/);
  assert.match(migration, /ALTER COLUMN upstream_auth_ref DROP NOT NULL/);
  assert.match(migration, /upstream_credential_version=1/);
});
