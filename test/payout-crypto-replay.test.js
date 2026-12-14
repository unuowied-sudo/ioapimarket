import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const migration=await readFile(new URL('../sql/migrations/035_owner_crypto_payout_rails.sql',import.meta.url),'utf8');

const helperStart=server.indexOf('async function verifyOwnerCryptoPayoutOnChain');
const helperEnd=server.indexOf("\napp.post('/api/v1/admin/payouts/:id/settle'",helperStart);
const helper=server.slice(helperStart,helperEnd);
const settleStart=server.indexOf("app.post('/api/v1/admin/payouts/:id/settle'");
const settleEnd=server.indexOf("\n});",settleStart);
const settle=server.slice(settleStart,settleEnd);

test('crypto payout transaction hashes are globally unique per network across all beneficiaries',()=>{
 assert.match(migration,/CREATE UNIQUE INDEX IF NOT EXISTS marketplace_payout_transaction_hash_uq/);
 assert.match(migration,/ON marketplace_payout_requests\(payout_network,payout_transaction_hash\)/);
 assert.match(migration,/WHERE payout_transaction_hash IS NOT NULL/);
});

test('hexadecimal TRON and EVM transaction hashes are canonicalized before chain verification and persistence',()=>{
 assert.match(helper,/\['BEP20','TRC20'\]\.includes\(payout\.payout_network\).*transactionHash=transactionHash\.toLowerCase\(\)/);
 assert.match(helper,/return \{ok:true,transactionHash,/);
 assert.match(settle,/payout_transaction_hash=\$2/);
});

test('duplicate transaction hash race is rejected as a conflict and cannot post a second payout ledger transaction',()=>{
 assert.match(settle,/if\(error\.code==='23505'\)return reply\.code\(409\)/);
 assert.match(settle,/Payout transaction hash or provider reference has already been used/);
 assert.match(settle,/idempotencyKey:'payout-paid:'\+payout\.id/);
});
