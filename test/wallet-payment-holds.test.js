import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const walletLocks=await readFile(new URL('../src/marketplace/wallet-holds.js',import.meta.url),'utf8');
const app=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
const holdMigration=await readFile(new URL('../sql/migrations/050_wallet_payment_exception_holds.sql',import.meta.url),'utf8');
const reviewMigration=await readFile(new URL('../sql/migrations/051_wallet_payment_exception_reviews.sql',import.meta.url),'utf8');

test('wallet hold schema is unique per signed provider event and requires documented release evidence',()=>{
 assert.match(holdMigration,/UNIQUE\(provider,external_event_id\)/);
 assert.ok(holdMigration.includes('ADD COLUMN IF NOT EXISTS related_order_id text'));
 assert.match(holdMigration,/status IN \('active','released'\)/);
 assert.match(holdMigration,/released_at IS NOT NULL AND released_by IS NOT NULL/);
 assert.match(holdMigration,/length\(trim\(COALESCE\(resolution_note,''\)\)\)>=8/);
 assert.match(holdMigration,/BEFORE INSERT OR UPDATE OR DELETE ON marketplace_wallet_payment_holds/);
 assert.match(holdMigration,/Released wallet payment holds are immutable/);
 assert.match(reviewMigration,/UNIQUE\(provider,external_event_id\)/);
 assert.match(reviewMigration,/BEFORE UPDATE OR DELETE ON marketplace_wallet_payment_exception_reviews/);
});

test('signed Lemon Squeezy refund/dispute events are store and mode scoped and create holds transactionally',()=>{
 const start=server.indexOf("app.post('/api/v1/integrations/lemon-squeezy/buyer-webhook'");
 const end=server.indexOf("app.post('/api/v1/integrations/settlements/lemon-squeezy/webhook'",start);
 const route=server.slice(start,end);
 assert.match(route,/verifyLemonSqueezyWebhook/);
 assert.match(route,/eventName.length>100/);
 assert.match(route,/refundEvents=\['order_refunded','subscription_payment_refunded','dispute_created','dispute_resolved'\]/);
 assert.match(route,/storeMatches=Boolean\(process\.env\.LEMON_SQUEEZY_STORE_ID\)/);
 assert.match(route,/modeMatches=typeof eventAttributes\.test_mode==='boolean'/);
 assert.match(route,/BEGIN/);
 assert.match(route,/lockBuyerWalletForException\(client,linkedIntent\.customer_id/);
 assert.match(route,/canBindUnclaimedOrder=linkedIntent&&!linkedIntent\.transaction_reference/);
 assert.match(route,/transaction_reference=COALESCE\(transaction_reference,\$2\)/);
 const lockIndex=route.indexOf('lockBuyerWalletForException(client,linkedIntent.customer_id');
 const intentLockIndex=route.indexOf('FOR UPDATE',lockIndex);
 assert.ok(lockIndex>=0&&intentLockIndex>lockIndex,'wallet advisory lock must precede intent row lock');
 assert.match(route,/INSERT INTO marketplace_wallet_payment_holds/);
 assert.ok(route.includes('related_order_id'));
 assert.match(route,/ON CONFLICT\(provider,external_event_id\) DO NOTHING/);
 assert.match(route,/timingSafeEqual/);
});

test('refund/dispute webhooks arriving before order_created remain linked and block later credit',()=>{
 const start=server.indexOf("app.post('/api/v1/integrations/lemon-squeezy/buyer-webhook'");
 const end=server.indexOf("app.get('/api/v1/admin/wallet-payment-holds'",start);
 const route=server.slice(start,end);
 const orderCreated=route.slice(route.indexOf("const orderId=String(body?.data?.id||'')"));
 assert.ok(orderCreated.includes('related_order_id=$1'));
 assert.ok(orderCreated.includes('prior_refund_or_dispute_exception'));
 assert.ok(orderCreated.includes('lockBuyerWalletForException(client,intent.customer_id'));
 assert.ok(orderCreated.includes('INSERT INTO marketplace_wallet_payment_holds'));
});

test('wallet purchases and paid MCP calls use the shared hold lock before balance reads',()=>{
 const purchaseStart=server.indexOf("app.post('/api/v1/customers/orders'");
 const purchaseEnd=server.indexOf("app.post('/api/v1/customers/api-keys'",purchaseStart);
 const purchase=server.slice(purchaseStart,purchaseEnd);
 const purchaseHold=purchase.indexOf("lockBuyerWalletForSpending(client,customer.id,pricing.currency)");
 const purchaseBalance=purchase.indexOf("getBillingBalance");
 assert.ok(purchaseHold>=0&&purchaseBalance>purchaseHold);
 const mcpStart=server.indexOf("app.post('/mcp/v1'");
 const mcp=server.slice(mcpStart);
 const mcpHold=mcp.indexOf("lockBuyerWalletForSpending(reservation,key.customer_id,currency)");
 const mcpBalance=mcp.indexOf("getBillingBalance(reservation");
 assert.ok(mcpHold>=0&&mcpBalance>mcpHold);
 const webhook=server.slice(server.indexOf("app.post('/api/v1/integrations/lemon-squeezy/buyer-webhook'"),server.indexOf("app.post('/api/v1/integrations/settlements/lemon-squeezy/webhook'"));
 assert.match(webhook,/lockBuyerWalletForException\(client,linkedIntent\.customer_id/);
 assert.match(walletLocks,/pg_advisory_xact_lock\(hashtext\(\$1\),hashtext\(\$2\)\)/);
 assert.match(walletLocks,/status='active'[\s\S]*FOR UPDATE/);
});

test('admin hold and unlinked exception endpoints enforce admin role and durable audit evidence',()=>{
 const listStart=server.indexOf("app.get('/api/v1/admin/wallet-payment-holds'");
 const resolveStart=server.indexOf("app.post('/api/v1/admin/wallet-payment-exceptions/:eventId/resolve'");
 const releaseStart=server.indexOf("app.post('/api/v1/admin/wallet-payment-holds/:id/release'");
 const settleStart=server.indexOf("app.post('/api/v1/integrations/settlements/lemon-squeezy/webhook'");
 assert.ok(listStart>=0&&resolveStart>listStart&&releaseStart>resolveStart&&settleStart>releaseStart);
 const routes=server.slice(listStart,settleStart);
 assert.equal((routes.match(/req\\.user\\.role!=='admin'/g)||[]).length,4);
 assert.match(routes,/app\\.post\\('\\/api\\/v1\\/admin\\/polar\\/catalog\\/:catalogKey\\/:version\\/publish'/);
 assert.match(routes,/billing\.wallet_payment_exception_resolved/);
 assert.match(routes,/billing\.wallet_payment_hold_released/);
 assert.match(routes,/FOR UPDATE/);
});

test('admin-only UI exposes hold resolution without reintroducing retired Wise deposit workflows',()=>{
 assert.match(html,/id="wallet-hold-review-card"/);
 assert.match(html,/id="wallet-hold-review-items"/);
 assert.match(app,/loadWalletPaymentHolds/);
 assert.match(app,/data-wallet-hold-release/);
 assert.match(app,/data-wallet-exception-resolve/);
 assert.doesNotMatch(html,/Wise Buyer deposit review/);
 assert.doesNotMatch(app,/wise_transfer/);
});
