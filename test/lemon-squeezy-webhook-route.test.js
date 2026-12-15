import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');

test('Lemon Squeezy is permanently retired from new Buyer payment methods',()=>{
 assert.doesNotMatch(server,/id:'lemon_squeezy',label:'Lemon Squeezy'/);
 assert.doesNotMatch(server,/enum:\[[^\]]*'lemon_squeezy'/);
 assert.doesNotMatch(server,/createLemonSqueezyCheckout|validateLemonSqueezyWalletOrder/);
});

test('legacy Lemon Squeezy webhook endpoints cannot post ledger entries',()=>{
 const buyer=server.match(/app\.post\('\/api\/v1\/integrations\/lemon-squeezy\/buyer-webhook'[\s\S]*?\napp\.get\('\/api\/v1\/admin\/wallet-payments'/)?.[0]||'';
 const settlement=server.match(/app\.post\('\/api\/v1\/integrations\/settlements\/lemon-squeezy\/webhook'[\s\S]*?\napp\.get\('\/api\/v1\/admin\/marketplace-refunds'/)?.[0]||'';
 assert.match(buyer,/code\(410\)/);assert.doesNotMatch(buyer,/postBalancedTransaction|wallet_topup/);
 assert.match(settlement,/code\(410\)/);assert.doesNotMatch(settlement,/INSERT INTO marketplace_provider_webhook_events/);
});
