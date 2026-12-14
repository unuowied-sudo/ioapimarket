import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const ownerHtml=await readFile(new URL('../public/owner.html',import.meta.url),'utf8');
const ownerJs=await readFile(new URL('../public/owner.js',import.meta.url),'utf8');
const billing=await readFile(new URL('../src/marketplace/billing.js',import.meta.url),'utf8');
const migration=await readFile(new URL('../sql/migrations/059_polar_owner_settlement_accounts.sql',import.meta.url),'utf8');
const buyerMigration=await readFile(new URL('../sql/migrations/058_enable_polar_buyer_webhooks.sql',import.meta.url),'utf8');

const ownerRouteStart=server.indexOf("app.post('/api/v1/owner/settlement-accounts'");
const ownerRouteEnd=server.indexOf("app.get('/api/v1/owner/settlement-accounts'",ownerRouteStart);
const ownerRoute=server.slice(ownerRouteStart,ownerRouteEnd);
const reviewStart=server.indexOf("app.post('/api/v1/admin/settlement-accounts/:id/review'");
const reviewEnd=server.indexOf("app.post('/api/v1/admin/settlement-records'",reviewStart);
const reviewRoute=server.slice(reviewStart,reviewEnd);
const financeStart=server.indexOf("app.get('/api/v1/owner/finance'");
const financeEnd=server.indexOf("app.post('/api/v1/owner/payouts'",financeStart);
const financeRoute=server.slice(financeStart,financeEnd);

test('Owner Polar supplier settlement is a separate, gated provider account, not a withdrawal destination',()=>{
 assert.match(ownerRoute,/provider:\{type:'string',enum:\['polar','lemon_squeezy','payoneer_business'\]\}/);
 assert.match(ownerRoute,/payoutMethod:\{type:'string',enum:\['bank_transfer','paypal','receiving_account','polar_connect'\]\}/);
 assert.ok(ownerRoute.includes("POLAR_OWNER_SETTLEMENT_ENABLED!=='true'"));
 assert.ok(ownerRoute.includes("String(req.body.externalAccountReference||'').trim()!==String(process.env.POLAR_PAYOUT_ACCOUNT_ID||'')"));
 assert.match(ownerRoute,/payoutMethod!=='polar_connect'/);
 assert.match(ownerRoute,/settlementCurrency!=='USD'/);
 assert.match(financeRoute,/polarOwnerSettlementEnabled:process\.env\.POLAR_OWNER_SETTLEMENT_ENABLED==='true'&&POLAR_UUID_PATTERN\.test\(process\.env\.POLAR_PAYOUT_ACCOUNT_ID\|\|''\)/);
 assert.match(billing,/polar:'00000000-0000-4000-8000-000000000009'/);
});

test('Polar owner settlement requires independent admin verification and cannot reactivate when disabled',()=>{
 assert.match(reviewRoute,/existingAccount\.provider==='polar'/);
 assert.match(reviewRoute,/POLAR_OWNER_SETTLEMENT_ENABLED!=='true'/);
 assert.match(reviewRoute,/!POLAR_UUID_PATTERN\\.test\\(process\\.env\\.POLAR_PAYOUT_ACCOUNT_ID\\|\\|''\\)/);
 assert.match(reviewRoute,/Independent admin review required/);
});

test('Owner UI exposes Polar only when the server capability is enabled and fixes method/currency',()=>{
 assert.match(ownerHtml,/option value="polar">Polar\.sh/);
 assert.match(ownerHtml,/option value="polar_connect">Polar payout account/);
 assert.match(ownerJs,/d\.polarOwnerSettlementEnabled/);
 assert.match(ownerJs,/polar\?option\.value!=='polar_connect'/);
 assert.ok(ownerJs.includes("(payoneer||polar)?'USD'"));
 assert.match(ownerJs,/Configured Polar payout account ID/);
});

test('Polar is included in Owner settlement accounts, records and webhook provider constraints without retiring Payoneer',()=>{
 assert.match(migration,/provider IN \('polar','lemon_squeezy','payoneer_business','wise_business'\)/);
 assert.match(migration,/payout_method IN \('bank_transfer','paypal','receiving_account','wise_balance','polar_connect'\)/);
 assert.match(buyerMigration,/provider IN \('polar','lemon_squeezy','payoneer_business','wise_business'\)/);
 assert.match(migration,/marketplace_owner_settlement_records_provider_check/);
 assert.match(migration,/marketplace_provider_webhook_events_provider_check/);
});
