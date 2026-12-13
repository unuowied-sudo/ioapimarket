import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const app=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
const migration=await readFile(new URL('../sql/migrations/049_wallet_payment_exception_holds.sql',import.meta.url),'utf8');
const reviewMigration=await readFile(new URL('../sql/migrations/050_wallet_payment_exception_reviews.sql',import.meta.url),'utf8');

test('wallet hold migration persists unique provider events and requires documented release evidence',()=>{
 assert.match(migration,/CREATE TABLE IF NOT EXISTS marketplace_wallet_payment_holds/);
 assert.match(migration,/UNIQUE\(provider,external_event_id\)/);
 assert.match(migration,/status IN \('active','released'\)/);
 assert.match(migration,/resolution_reference/);
 assert.match(migration,/resolution_note/);
});

test('admin hold queue surfaces linked holds and unlinked provider exceptions',()=>{
 const start=server.indexOf("app.get('/api/v1/admin/wallet-payment-holds'");
 const end=server.indexOf("app.post('/api/v1/admin/wallet-payment-holds/:id/release'",start);
 const route=server.slice(start,end);
 assert.match(route,/req\.user\.role!=='admin'/);
 assert.match(route,/marketplace_wallet_payment_holds/);
 assert.match(route,/unlinkedEvents/);
 assert.match(route,/NOT EXISTS/);
});

test('admin can release a hold only with UUID, reference, note and audit event',()=>{
 const start=server.indexOf("app.post('/api/v1/admin/wallet-payment-holds/:id/release'");
 const end=server.indexOf("app.get('/api/v1/admin/wallet-payments'",start);
 const route=server.slice(start,end);
 assert.match(route,/format:'uuid'/);
 assert.match(route,/req\.user\.role!=='admin'/);
 assert.match(route,/required:\['resolutionReference','resolutionNote'\]/);
 assert.match(route,/FOR UPDATE/);
 assert.match(route,/billing\.wallet_payment_hold_released/);
 assert.match(route,/status='released'/);
});

test('admin UI loads Wise review and Buyer wallet hold resolution panels',()=>{
 assert.match(html,/id="wallet-payment-review-card"/);
 assert.match(html,/id="wallet-hold-review-card"/);
 assert.match(app,/loadWalletPaymentQueue/);
 assert.match(app,/loadWalletPaymentHolds/);
 assert.match(app,/data-wallet-payment-confirm/);
 assert.match(app,/data-wallet-hold-release/);
});

test('unlinked provider exceptions have a durable unique admin disposition with evidence',()=>{
 assert.match(reviewMigration,/CREATE TABLE IF NOT EXISTS marketplace_wallet_payment_exception_reviews/);
 assert.match(reviewMigration,/UNIQUE\(provider,external_event_id\)/);
 assert.match(reviewMigration,/resolution_reference/);
 assert.match(reviewMigration,/resolution_note/);
 assert.match(server,/app\.post\('\/api\/v1\/admin\/wallet-payment-exceptions\/:eventId\/resolve'/);
 assert.match(server,/billing\.wallet_payment_exception_resolved/);
 assert.match(app,/data-wallet-exception-resolve/);
});
