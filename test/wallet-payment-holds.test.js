import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const walletLocks=await readFile(new URL('../src/marketplace/wallet-holds.js',import.meta.url),'utf8');
const app=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
const holdMigration=await readFile(new URL('../sql/migrations/050_wallet_payment_exception_holds.sql',import.meta.url),'utf8');
const reviewMigration=await readFile(new URL('../sql/migrations/051_wallet_payment_exception_reviews.sql',import.meta.url),'utf8');

test('legacy Buyer wallet holds retain unique provider-event identity and immutable release evidence',()=>{
 assert.match(holdMigration,/UNIQUE\(provider,external_event_id\)/);
 assert.match(holdMigration,/status IN \('active','released'\)/);
 assert.match(holdMigration,/released_at IS NOT NULL AND released_by IS NOT NULL/);
 assert.match(holdMigration,/length\(trim\(COALESCE\(resolution_note,''\)\)\)>=8/);
 assert.match(holdMigration,/BEFORE INSERT OR UPDATE OR DELETE ON marketplace_wallet_payment_holds/);
 assert.match(holdMigration,/Released wallet payment holds are immutable/);
 assert.match(reviewMigration,/UNIQUE\(provider,external_event_id\)/);
 assert.match(reviewMigration,/BEFORE UPDATE OR DELETE ON marketplace_wallet_payment_exception_reviews/);
});

test('Buyer spending checks durable active holds under the customer and currency lock',()=>{
 assert.match(walletLocks,/pg_advisory_xact_lock\(hashtext\(\$1\),hashtext\(\$2\)\)/);
 assert.match(walletLocks,/status='active'[\s\S]*FOR UPDATE/);
 assert.match(server,/lockBuyerWalletForSpending\(/);
});

test('Admin can list and release historical wallet holds only with independent evidence',()=>{
 const list=server.slice(server.indexOf("app.get('/api/v1/admin/wallet-payment-holds'"),server.indexOf("app.post('/api/v1/admin/wallet-payment-holds/:id/release'"));
 const release=server.slice(server.indexOf("app.post('/api/v1/admin/wallet-payment-holds/:id/release'"));
 assert.match(list,/req\.user\.role!=='admin'/);
 assert.match(list,/WHERE h\.status='active'/);
 assert.match(release,/req\.user\.role!=='admin'/);
 assert.match(release,/resolutionReference\.trim\(\)\.length<3/);
 assert.match(release,/resolutionNote\.trim\(\)\.length<8/);
 assert.match(release,/billing\.wallet_payment_hold_released/);
 assert.match(app,/loadWalletPaymentHolds/);
 assert.match(app,/data-wallet-hold-release/);
 assert.doesNotMatch(app,/wallet-payment-exceptions|wallet-exception/);
 assert.match(html,/id="wallet-hold-review-card"/);
});
