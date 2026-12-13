import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const app=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
const listStart=server.indexOf("app.get('/api/v1/admin/wallet-payments'");
const confirmStart=server.indexOf("app.post('/api/v1/admin/wallet-payments/:id/confirm'");
const confirmEnd=server.indexOf("app.post('/mcp/v1'",confirmStart);
const listRoute=server.slice(listStart,confirmStart),confirmRoute=server.slice(confirmStart,confirmEnd);

test('Wise Buyer deposit review queue is admin-only and returns only pending Wise transfer metadata',()=>{
 assert.ok(listStart>=0&&confirmStart>listStart);
 assert.match(listRoute,/req\.user\.role!=='admin'/);
 assert.match(listRoute,/payment_method='wise_transfer' AND i\.status='awaiting_payment'/);
 assert.match(listRoute,/JOIN marketplace_customers c ON c\.id=i\.customer_id/);
 assert.doesNotMatch(listRoute,/account_number|token_contract|expected_asset_units|metadata/);
});

test('Wise Buyer deposit confirmation requires a real bank reference and independent review note',()=>{
 assert.match(confirmRoute,/req\.user\.role!=='admin'/);
 assert.match(confirmRoute,/required:\['bankStatementReference','note'\]/);
 assert.match(confirmRoute,/note:\{type:'string',minLength:8/);
 assert.match(confirmRoute,/FOR UPDATE/);
 assert.match(confirmRoute,/providerClearingOwnerRef\('wise_transfer'\)/);
 assert.match(confirmRoute,/idempotencyKey:'alt-wallet-topup:'\+intent\.id/);
 assert.match(confirmRoute,/bankStatementReference/);
});

test('admin UI renders the Wise review queue and requires a bank reference plus note before confirmation',()=>{
 assert.match(html,/id="wallet-payment-review-card"/);
 assert.match(app,/loadWalletPaymentQueue/);
 assert.match(app,/data-wallet-payment-confirm/);
 assert.match(app,/reference\.length<3\|\|note\.length<8/);
 assert.match(app,/wallet-payments\/'\+encodeURIComponent\(id\)\+'\/confirm/);
});
