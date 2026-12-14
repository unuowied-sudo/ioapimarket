import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyPayPalPayoutBatch } from '../src/marketplace/provider-payouts.js';

const originalFetch=globalThis.fetch;
const originalEnv={id:process.env.PAYPAL_CLIENT_ID,secret:process.env.PAYPAL_CLIENT_SECRET,env:process.env.PAYPAL_ENV};
const batch=(status='SUCCESS',items=[],page=1,totalPages=1)=>({
 batch_header:{payout_batch_id:'BATCH-123456',batch_status:status},
 total_pages:totalPages,
 items
});
const item=(overrides={})=>({
 payout_item_id:'ITEM-123',transaction_id:'TXN-123',transaction_status:'SUCCESS',
 payout_item:{receiver:'owner@example.com',amount:{currency:'USD',value:'25.00'}},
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

test('PayPal payout is verified only when batch and exact receiver item both succeeded',async()=>{
 const calls=[];
 globalThis.fetch=async(url,options)=>{
  calls.push({url,options});
  if(url.endsWith('/v1/oauth2/token'))return new Response(JSON.stringify({access_token:'test-token'}),{status:200});
  return new Response(JSON.stringify(batch('SUCCESS',[item()])),{status:200});
 };
 const result=await verifyPayPalPayoutBatch({batchId:'BATCH-123456',receiver:'OWNER@example.com',amountMinor:2500});
 assert.equal(result.verified,true);
 assert.equal(result.transactionId,'TXN-123');
 assert.equal(result.payoutItemId,'ITEM-123');
 assert.equal(calls.length,2);
 assert.match(calls[1].url,/v1\/payments\/payouts\/BATCH-123456/);
});

test('PayPal payout rejects pending batch even if an item looks successful',async()=>{
 globalThis.fetch=async(url)=>{
  if(url.endsWith('/v1/oauth2/token'))return new Response(JSON.stringify({access_token:'test-token'}),{status:200});
  return new Response(JSON.stringify(batch('PROCESSING',[item()])),{status:200});
 };
 const result=await verifyPayPalPayoutBatch({batchId:'BATCH-123456',receiver:'owner@example.com',amountMinor:2500});
 assert.deepEqual(result,{verified:false,reason:'batch_not_completed',batchStatus:'PROCESSING'});
});

test('PayPal payout rejects wrong recipient, amount, currency and ambiguous matching items',async()=>{
 globalThis.fetch=async(url)=>{
  if(url.endsWith('/v1/oauth2/token'))return new Response(JSON.stringify({access_token:'test-token'}),{status:200});
  return new Response(JSON.stringify(batch('SUCCESS',[
   item({payout_item:{receiver:'other@example.com',amount:{currency:'USD',value:'25.00'}}}),
   item({payout_item_id:'ITEM-124',transaction_id:'TXN-124',payout_item:{receiver:'owner@example.com',amount:{currency:'USD',value:'25.01'}}}),
   item({payout_item_id:'ITEM-125',transaction_id:'TXN-125',payout_item:{receiver:'owner@example.com',amount:{currency:'EUR',value:'25.00'}}})
  ])),{status:200});
 };
 const result=await verifyPayPalPayoutBatch({batchId:'BATCH-123456',receiver:'owner@example.com',amountMinor:2500});
 assert.deepEqual(result,{verified:false,reason:'matching_batch_item_not_found'});
});

test('PayPal payout rejects non-success item status and duplicate matching items',async()=>{
 globalThis.fetch=async(url)=>{
  if(url.endsWith('/v1/oauth2/token'))return new Response(JSON.stringify({access_token:'test-token'}),{status:200});
  return new Response(JSON.stringify(batch('SUCCESS',[
   item({transaction_status:'UNCLAIMED'}),
   item({payout_item_id:'ITEM-124',transaction_id:'TXN-124'})
  ])),{status:200});
 };
 const result=await verifyPayPalPayoutBatch({batchId:'BATCH-123456',receiver:'owner@example.com',amountMinor:2500});
 assert.deepEqual(result,{verified:false,reason:'ambiguous_batch_item'});
});

test('PayPal payout refuses malformed batch references and malformed amount values',async()=>{
 let called=false;
 globalThis.fetch=async()=>{called=true;throw new Error('must not call provider');};
 const badReference=await verifyPayPalPayoutBatch({batchId:'not valid!',receiver:'owner@example.com',amountMinor:2500});
 const badAmount=await verifyPayPalPayoutBatch({batchId:'BATCH-123456',receiver:'owner@example.com',amountMinor:1.5});
 assert.equal(badReference.verified,false);
 assert.equal(badAmount.verified,false);
 assert.equal(called,false);
});

import { readFile } from 'node:fs/promises';
const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const adminUi=await readFile(new URL('../public/app.js',import.meta.url),'utf8');

test('admin PayPal settlement requires provider API proof for the exact batch, receiver, amount and destination',()=>{
 assert.match(server,/verifyPayPalPayoutBatch\(\{batchId:req\.body\.providerReference,receiver,amountMinor:Number\(snapshot\.amount_minor\),currency:snapshot\.currency\}\)/);
 assert.match(server,/preverifiedPaypal\.destinationFingerprint!==destination\.payout_identifier_fingerprint/);
 assert.match(server,/settlementReference=preverifiedPaypal\.transactionId/);
 assert.match(server,/providerBatchReference:preverifiedPaypal\?\.batchId/);
 assert.match(adminUi,/PayPal payout batch ID \(API verified\)/);
});

test('Wise and ordinary bank payout references remain explicitly manual-evidence flows, not falsely labelled API verified',()=>{
 assert.match(adminUi,/Wise transfer ID \(manual verification\)/);
 assert.match(adminUi,/Bank transfer reference \(manual verification\)/);
 assert.match(server,/Independent settlement evidence/);
 assert.doesNotMatch(server,/verifyWiseTransfer/);
});

test('PayPal payout rejects Venmo wallet items even when receiver and amount match',async()=>{
 globalThis.fetch=async(url)=>{
  if(url.endsWith('/v1/oauth2/token'))return new Response(JSON.stringify({access_token:'test-token'}),{status:200});
  return new Response(JSON.stringify(batch('SUCCESS',[item({payout_item:{recipient_type:'EMAIL',recipient_wallet:'Venmo',receiver:'owner@example.com',amount:{currency:'USD',value:'25.00'}}})])),{status:200});
 };
 const result=await verifyPayPalPayoutBatch({batchId:'BATCH-123456',receiver:'owner@example.com',amountMinor:2500});
 assert.deepEqual(result,{verified:false,reason:'matching_batch_item_not_found'});
});
