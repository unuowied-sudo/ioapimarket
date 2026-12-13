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

test('Wise deposit review queue is admin-only and limited to pending Wise transfers',()=>{
 assert.ok(listStart>=0&&confirmStart>listStart);
 assert.match(listRoute,/req\.user\.role!=='admin'/);
 assert.match(listRoute,/payment_method='wise_transfer' AND i\.status IN \('awaiting_payment','manual_review'\)/);
 assert.match(listRoute,/JOIN marketplace_customers c ON c\.id=i\.customer_id/);
 assert.doesNotMatch(listRoute,/account_number|token_contract|expected_asset_units|metadata/);
});

test('Wise deposit confirmation requires bank reference and independent note',()=>{
 assert.match(confirmRoute,/req\.user\.role!=='admin'/);
 assert.match(confirmRoute,/required:\['bankStatementReference','note'\]/);
 assert.match(confirmRoute,/note:\{type:'string',minLength:8/);
 assert.match(confirmRoute,/FOR UPDATE/);
 assert.match(confirmRoute,/providerClearingOwnerRef\('wise_transfer'\)/);
 assert.match(confirmRoute,/duplicateWiseReference/);
});

test('admin portal loads and submits Wise deposit evidence',()=>{
 assert.match(html,/id="wallet-payment-review-card"/);
 assert.match(app,/loadWalletPaymentQueue/);
 assert.match(app,/data-wallet-payment-confirm/);
 assert.match(app,/reference\.length<3\|\|note\.length<8/);
});

test('expired Wise transfer intents are sent to manual review and never credited automatically',()=>{
 assert.match(confirmRoute,/new Date\(intent\.expires_at\)\.getTime\(\)<Date\.now\(\)/);
 assert.match(confirmRoute,/status='manual_review'/);
 assert.match(confirmRoute,/billing\.wise_transfer_late_review_required/);
 assert.match(confirmRoute,/payment requires manual reconciliation and was not credited/);
 assert.match(listRoute,/status IN \('awaiting_payment','manual_review'\)/);
 assert.match(app,/Expired transfer intent: do not credit automatically/);
});
