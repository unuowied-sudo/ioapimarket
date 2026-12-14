import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { lockBuyerWalletForException, lockBuyerWalletForSpending } from '../src/marketplace/wallet-holds.js';

const databaseUrl=process.env.TEST_DATABASE_URL;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

test('a refund webhook holding the customer/currency lock prevents a concurrent wallet debit from passing the hold check',{skip:!databaseUrl},async()=>{
 const schema='wallet_hold_test_'+randomUUID().replaceAll('-','');
 const admin=new Client({connectionString:databaseUrl});
 await admin.connect();
 let eventClient,spendClient,eventTask;
 try{
  await admin.query('CREATE SCHEMA "'+schema+'"');
  await admin.query('SET search_path TO "'+schema+'"');
  await admin.query("CREATE TABLE marketplace_wallet_payment_holds(id text PRIMARY KEY,customer_id text NOT NULL,currency text NOT NULL,status text NOT NULL,created_at timestamptz NOT NULL DEFAULT now())");
  eventClient=new Client({connectionString:databaseUrl});
  spendClient=new Client({connectionString:databaseUrl});
  await Promise.all([eventClient.connect(),spendClient.connect()]);
  await Promise.all([
   eventClient.query('SET search_path TO "'+schema+'"'),
   spendClient.query('SET search_path TO "'+schema+'"')
  ]);

  const customerId='buyer-concurrency-test';
  await eventClient.query('BEGIN');
  await lockBuyerWalletForException(eventClient,customerId,'USD');

  eventTask=(async()=>{
   await sleep(180);
   await eventClient.query("INSERT INTO marketplace_wallet_payment_holds(id,customer_id,currency,status) VALUES('event-1',$1,'USD','active')",[customerId]);
   await eventClient.query('COMMIT');
  })();

  await spendClient.query('BEGIN');
  const started=Date.now();
  const hold=await lockBuyerWalletForSpending(spendClient,customerId,'USD');
  const waitedMs=Date.now()-started;
  assert.ok(hold,'spending path must observe the committed active hold');
  assert.ok(waitedMs>=100,'spending path must wait for the webhook transaction to commit');
  await spendClient.query('ROLLBACK');
  await eventTask;
 }finally{
  if(eventTask)await Promise.allSettled([eventTask]);
  if(spendClient){await spendClient.query('ROLLBACK').catch(()=>{});await spendClient.end();}
  if(eventClient){await eventClient.query('ROLLBACK').catch(()=>{});await eventClient.end();}
  await admin.query('DROP SCHEMA IF EXISTS "'+schema+'" CASCADE').catch(()=>{});
  await admin.end();
 }
});
