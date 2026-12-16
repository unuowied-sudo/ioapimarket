import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyPayPalPayoutBatch } from '../src/marketplace/provider-payouts.js';

const originalFetch=globalThis.fetch;
const originalEnv={id:process.env.PAYPAL_CLIENT_ID,secret:process.env.PAYPAL_CLIENT_SECRET,env:process.env.PAYPAL_ENV};
const senderItemId='payout-request-123';
const batch=(status='SUCCESS',items=[],page=1,totalPages=1)=>({
 batch_header:{payout_batch_id:'BATCH-123456',batch_status:status},
 total_pages:totalPages,
 items
});
const item=(overrides={})=>({
 payout_item_id:'ITEM-123',payout_batch_id:'BATCH-123456',transaction_id:'TXN-123',transaction_status:'SUCCESS',
 payout_item:{sender_item_id:senderItemId,receiver:'owner@example.com',amount:{currency:'USD',value:'25.00'},recipient_type:'EMAIL',recipient_wallet:'PAYPAL'},
 ...overrides
});

test.beforeEach(()=>{
 process.env.PAYPAL_CLIENT_ID='test-client';
 process.env.PAYPAL_CLIENT_SECRET='test-secret';
 process.env.PAYPAL_ENV='sandbox';
});
test.afterEach(()=>{
 globalThis.fetch=originalFetch;
 if(originalEnv.id===undefined)delete process.env.PAYPAL_CLIENT_ID;else process.env.PAYPAL_CLIENT_ID=originalEnv.id;
 if(originalEnv.secret===undefined)delete process.env.PAYPAL_CLIENT_SECRET;else process.env.PAYPAL_CLIENT_SECRET=originalEnv.secret;
 if(originalEnv.env===undefined)delete process.env.PAYPAL_ENV;else process.env.PAYPAL_ENV=originalEnv.env;
});

test('PayPal payout verifies the exact completed item bound to this payout request',async()=>{
 const calls=[];
 globalThis.fetch=async(url,options)=>{
  calls.push({url,options});
  if(url.endsWith('/v1/oauth2/token'))return new Response(JSON.stringify({access_token:'test-token'}),{status:200});
  return new Response(JSON.stringify(batch('SUCCESS',[item()])),{status:200});
 };
 const result=await verifyPayPalPayoutBatch({batchId:'BATCH-123456',senderItemId,receiver:'OWNER@example.com',amountMinor:2500});
 assert.equal(result.verified,true);
 assert.equal(result.transactionId,'TXN-123');
 assert.equal(result.payoutItemId,'ITEM-123');
 assert.equal(result.senderItemId,senderItemId);
 assert.equal(calls.length,2);
 assert.match(calls[1].url,/v1\/payments\/payouts\/BATCH-123456/);
});

test('PayPal payout rejects pending batch even if an item looks successful',async()=>{
 globalThis.fetch=async(url)=>{
  if(url.endsWith('/v1/oauth2/token'))return new Response(JSON.stringify({access_token:'test-token'}),{status:200});
  return new Response(JSON.stringify(batch('PROCESSING',[item()])),{status:200});
 };
 const result=await verifyPayPalPayoutBatch({batchId:'BATCH-123456',senderItemId,receiver:'owner@example.com',amountMinor:2500});
 assert.deepEqual(result,{verified:false,reason:'batch_not_completed',batchStatus:'PROCESSING'});
});

test('PayPal payout rejects a successful item assigned to a different payout request',async()=>{
 globalThis.fetch=async(url)=>{
  if(url.endsWith('/v1/oauth2/token'))return new Response(JSON.stringify({access_token:'test-token'}),{status:200});
  return new Response(JSON.stringify(batch('SUCCESS',[item({payout_item:{...item().payout_item,sender_item_id:'another-request-456'}})])),{status:200});
 };
 const result=await verifyPayPalPayoutBatch({batchId:'BATCH-123456',senderItemId,receiver:'owner@example.com',amountMinor:2500});
 assert.deepEqual(result,{verified:false,reason:'matching_batch_item_not_found'});
});

test('PayPal payout rejects wrong recipient, amount, currency and ambiguous exact matches',async()=>{
 globalThis.fetch=async(url)=>{
  if(url.endsWith('/v1/oauth2/token'))return new Response(JSON.stringify({access_token:'test-token'}),{status:200});
  return new Response(JSON.stringify(batch('SUCCESS',[
   item({payout_item:{...item().payout_item,receiver:'other@example.com'}}),
   item({payout_item_id:'ITEM-124',transaction_id:'TXN-124',payout_item:{...item().payout_item,amount:{currency:'USD',value:'25.01'}}}),
   item({payout_item_id:'ITEM-125',transaction_id:'TXN-125',payout_item:{...item().payout_item,amount:{currency:'EUR',value:'25.00'}}})
  ])),{status:200});
 };
 const result=await verifyPayPalPayoutBatch({batchId:'BATCH-123456',senderItemId,receiver:'owner@example.com',amountMinor:2500});
 assert.deepEqual(result,{verified:false,reason:'matching_batch_item_not_found'});
});

test('PayPal payout rejects non-success item status and duplicate exact request matches',async()=>{
 globalThis.fetch=async(url)=>{
  if(url.endsWith('/v1/oauth2/token'))return new Response(JSON.stringify({access_token:'test-token'}),{status:200});
  return new Response(JSON.stringify(batch('SUCCESS',[
   item({transaction_status:'UNCLAIMED'}),
   item({payout_item_id:'ITEM-124',transaction_id:'TXN-124'})
  ])),{status:200});
 };
 const result=await verifyPayPalPayoutBatch({batchId:'BATCH-123456',senderItemId,receiver:'owner@example.com',amountMinor:2500});
 assert.deepEqual(result,{verified:false,reason:'ambiguous_batch_item'});
});

test('PayPal payout refuses malformed batch, sender item, and amount values before network calls',async()=>{
 let called=false;
 globalThis.fetch=async()=>{called=true;throw new Error('must not call provider');};
 const badReference=await verifyPayPalPayoutBatch({batchId:'not valid!',senderItemId,receiver:'owner@example.com',amountMinor:2500});
 const badSender=await verifyPayPalPayoutBatch({batchId:'BATCH-123456',senderItemId:'',receiver:'owner@example.com',amountMinor:2500});
 const badAmount=await verifyPayPalPayoutBatch({batchId:'BATCH-123456',senderItemId,receiver:'owner@example.com',amountMinor:1.5});
 assert.equal(badReference.verified,false);
 assert.equal(badSender.verified,false);
 assert.equal(badAmount.verified,false);
 assert.equal(called,false);
});

test('PayPal payout rejects an item whose own batch id differs from the requested batch',async()=>{
 globalThis.fetch=async(url)=>{
  if(url.endsWith('/v1/oauth2/token'))return new Response(JSON.stringify({access_token:'test-token'}),{status:200});
  return new Response(JSON.stringify(batch('SUCCESS',[item({payout_batch_id:'OTHER-BATCH-123'})])),{status:200});
 };
 const result=await verifyPayPalPayoutBatch({batchId:'BATCH-123456',senderItemId,receiver:'owner@example.com',amountMinor:2500});
 assert.deepEqual(result,{verified:false,reason:'matching_batch_item_not_found'});
});

test('PayPal payout verification uses PAYPAL_MODE live compatibility',async()=>{
 const {getPayPalApiBase}=await import('../src/marketplace/alternative-payments.js');
 assert.equal(getPayPalApiBase({PAYPAL_MODE:'live'}),'https://api-m.paypal.com');
});
