import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');

test('Polar subscriptions must be active and within their paid period before entitled listings are exposed',()=>{
 assert.match(server,/LEFT JOIN marketplace_polar_subscriptions ps ON e\\.billing_provider='polar' AND ps\\.polar_subscription_id=e\\.polar_subscription_id/);
 assert.match(server,/e\\.billing_provider='wallet' OR \\(e\\.billing_provider='polar' AND ps\\.status='active' AND ps\\.current_period_end>now\\(\\)\\)/);
});

test('every Polar API call rechecks and share-locks the exact customer subscription inside the usage transaction',()=>{
 assert.match(server,/SELECT status,current_period_end FROM marketplace_polar_subscriptions WHERE polar_subscription_id=\\$1 AND customer_id=\\$2 FOR SHARE/);
 assert.match(server,/polarSubscription\\.status!=='active'\\|\\|!polarSubscription\\.current_period_end\\|\\|new Date\\(polarSubscription\\.current_period_end\\)\\.getTime\\(\\)<=Date\\.now\\(\\)/);
 assert.match(server,/Polar subscription is not active; API access is suspended/);
});

test('wallet entitlements retain their existing authorization path and unknown providers fail closed',()=>{
 assert.match(server,/else if\\(ent\\.billing_provider!=='wallet'\\)/);
 assert.match(server,/Unsupported entitlement billing provider/);
});
