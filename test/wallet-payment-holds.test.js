import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const app=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
const migration=await readFile(new URL('../sql/migrations/048_wallet_payment_exception_holds.sql',import.meta.url),'utf8');

test('wallet hold migration persists provider event identity, customer, currency and release evidence',()=>{
 assert.match(migration,/CREATE TABLE IF NOT EXISTS marketplace_wallet_payment_holds/);
 assert.match(migration,/UNIQUE\(provider,external_event_id\)/);
 assert.match(migration,/status IN \('active','released'\)/);
 assert.match(migration,/resolution_reference/);
 assert.match(migration,/resolution_note/);
});

test('Buyer checkout and metered wallet calls enforce active holds',()=>{
 const purchase=server.slice(server.indexOf("app.post('/api/v1/customers/orders'"),server.indexOf("app.get('/api/v1/customers/orders'"));
 const mcp=server.slice(server.indexOf("app.post('/mcp/v1'"),server.indexOf("app.post('/api/v1/mcp/connections'"));
 assert.match(purchase,/marketplace_wallet_payment_holds/);
 assert.match(purchase,/reply\.code\(423\)/);
 assert.match(mcp,/marketplace_wallet_payment_holds/);
 assert.match(mcp,/code:-32007/);
});

test('admin hold queue and release endpoint are role-gated and audited',()=>{
 assert.match(server,/app\.get\('\/api\/v1\/admin\/wallet-payment-holds'/);
 assert.match(server,/app\.post\('\/api\/v1\/admin\/wallet-payment-holds\/:id\/release'/);
 assert.match(server,/billing\.wallet_payment_hold_released/);
 assert.match(html,/id="wallet-hold-review-card"/);
 assert.match(app,/loadWalletPaymentHolds/);
 assert.match(app,/data-wallet-hold-release/);
 assert.match(app,/resolutionReference:reference,resolutionNote:note/);
});
