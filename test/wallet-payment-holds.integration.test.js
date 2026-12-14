import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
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

test('migrations enforce one-way immutable holds and immutable unlinked exception reviews',{skip:!databaseUrl},async()=>{
 const schema='wallet_hold_migration_test_'+randomUUID().replaceAll('-','');
 const admin=new Client({connectionString:databaseUrl});
 await admin.connect();
 try{
  await admin.query('CREATE SCHEMA "'+schema+'"');
  await admin.query('SET search_path TO "'+schema+'"');
  await admin.query('CREATE TABLE admin_users(id uuid PRIMARY KEY)');
  await admin.query('CREATE TABLE marketplace_customers(id uuid PRIMARY KEY)');
  await admin.query('CREATE TABLE marketplace_alt_payment_intents(id uuid PRIMARY KEY)');
  await admin.query('CREATE TABLE marketplace_provider_webhook_events(provider text NOT NULL,external_event_id text NOT NULL,event_type text NOT NULL,payload_hash text,related_order_id text,PRIMARY KEY(provider,external_event_id))');
  const holdSql=await readFile(new URL('../sql/migrations/050_wallet_payment_exception_holds.sql',import.meta.url),'utf8');
  const reviewSql=await readFile(new URL('../sql/migrations/051_wallet_payment_exception_reviews.sql',import.meta.url),'utf8');
  await admin.query(holdSql);
  await admin.query(reviewSql);
  await admin.query("INSERT INTO marketplace_provider_webhook_events(provider,external_event_id,event_type,payload_hash,related_order_id) VALUES('lemon_squeezy','event-refund-1','order_refunded','hash','987654')");
  const related=(await admin.query("SELECT related_order_id FROM marketplace_provider_webhook_events WHERE external_event_id='event-refund-1'")).rows[0];
  assert.equal(related.related_order_id,'987654');

  const adminId=randomUUID(),customerId=randomUUID(),intentId=randomUUID();
  await admin.query('INSERT INTO admin_users(id) VALUES($1)',[adminId]);
  await admin.query('INSERT INTO marketplace_customers(id) VALUES($1)',[customerId]);
  await admin.query('INSERT INTO marketplace_alt_payment_intents(id) VALUES($1)',[intentId]);
  const holdId=(await admin.query("INSERT INTO marketplace_wallet_payment_holds(customer_id,payment_intent_id,provider,external_event_id,currency,amount_minor,reason) VALUES($1,$2,'lemon_squeezy','event-hold-1','USD',2500,'order_refunded') RETURNING id",[customerId,intentId])).rows[0].id;
  await admin.query("UPDATE marketplace_wallet_payment_holds SET status='released',released_at=now(),released_by=$1,resolution_reference='CASE-123',resolution_note='Provider refund independently reconciled' WHERE id=$2",[adminId,holdId]);
  await assert.rejects(()=>admin.query("UPDATE marketplace_wallet_payment_holds SET status='active',released_at=NULL,released_by=NULL,resolution_reference=NULL,resolution_note=NULL WHERE id=$1",[holdId]),/Released wallet payment holds are immutable/);
  await assert.rejects(()=>admin.query("DELETE FROM marketplace_wallet_payment_holds WHERE id=$1",[holdId]),/cannot be deleted/);
  await assert.rejects(()=>admin.query("INSERT INTO marketplace_wallet_payment_holds(customer_id,payment_intent_id,provider,external_event_id,currency,amount_minor,reason,status,released_at,released_by,resolution_reference,resolution_note) VALUES($1,$2,'lemon_squeezy','event-hold-2','USD',2500,'order_refunded','released',now(),$3,'CASE-456','Already released')",[customerId,intentId,adminId]),/must be created active/);

  const reviewId=(await admin.query("INSERT INTO marketplace_wallet_payment_exception_reviews(provider,external_event_id,event_type,resolution_reference,resolution_note,resolved_by) VALUES('lemon_squeezy','event-unlinked-1','dispute_created','CASE-789','No matching wallet intent after provider investigation', $1) RETURNING id",[adminId])).rows[0].id;
  await assert.rejects(()=>admin.query("UPDATE marketplace_wallet_payment_exception_reviews SET resolution_note='Changed after review' WHERE id=$1",[reviewId]),/review records are immutable/);
  await assert.rejects(()=>admin.query("DELETE FROM marketplace_wallet_payment_exception_reviews WHERE id=$1",[reviewId]),/review records are immutable/);
 }finally{
  await admin.query('DROP SCHEMA IF EXISTS "'+schema+'" CASCADE').catch(()=>{});
  await admin.end();
 }
});
