import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const adminUi=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
const marketplaceUi=await readFile(new URL('../public/marketplace.js',import.meta.url),'utf8');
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
const marketplaceUi=await readFile(new URL('../public/marketplace.js',import.meta.url),'utf8');

test('admin PayPal settlement requires provider API proof for the exact batch, receiver, amount and destination',()=>{
 assert.match(server,/verifyPayPalPayoutBatch\(\{batchId:req\.body\.providerReference,receiver,amountMinor:Number\(snapshot\.amount_minor\),currency:snapshot\.currency\}\)/);
 assert.match(server,/preverifiedPaypal\.destinationFingerprint!==destination\.payout_identifier_fingerprint/);
 assert.match(server,/settlementReference=preverifiedPaypal\.payoutItemId/);
 assert.match(server,/providerBatchReference:preverifiedPaypal\?\.batchId/);
 assert.match(adminUi,/PayPal payout batch ID \(API verification required\)/);
});


test('Payoneer replaces the former Wise rail and Buyer top-ups require approved payer manual review',()=>{
 assert.match(server,/id:'payoneer_transfer',label:'Payoneer bank transfer',currency:'IDR'/);
 assert.match(server,/PAYONEER_RECEIVING_BANK_NAME/);
 assert.match(server,/PAYONEER_RECEIVING_BANK_CODE/);
 assert.match(server,/payment_method!=='payoneer_transfer'/);
 assert.match(server,/provider='payoneer_transfer'/);
 assert.match(server,/payerApprovalReference/);
 assert.match(server,/billing\.payoneer_transfer_confirmed/);
 assert.match(server,/PAYONEER_RECEIVING_ACCOUNT_ENABLED==='true'/);
 assert.match(marketplaceUi,/method\.id==='payoneer_transfer'/);
 assert.match(marketplaceUi,/Only send if Payoneer has approved your payer account/);
 assert.match(adminUi,/Payoneer payment\\/item reference \(manual verification\)/);
 assert.match(adminUi,/Bank transfer reference \(manual verification\)/);
 assert.doesNotMatch(server,/verifyPayoneer|WISE_|wise_business|wise_transfer/i);
 assert.doesNotMatch(server,/integrations\/settlements\/payoneer/);
});

test('Payoneer Owner payouts use a registered USD Mass Payout payee and manual completion evidence',()=>{
 const destinationStart=server.indexOf("app.post('/api/v1/owner/payout-destinations'");
 const destinationEnd=server.indexOf("app.post('/api/v1/owner/payout-destinations/:id/ownership-challenge'",destinationStart);
 const destination=server.slice(destinationStart,destinationEnd);
 assert.match(destination,/destinationKind=provider==='paypal_business'\?'paypal':provider==='payoneer_business'\?'payoneer':'crypto'/);
 assert.match(destination,/registered Mass Payout payee ID/);
 assert.match(destination,/PAYONEER_OUTGOING_PAYOUT_ENABLED!=='true'/);
 const start=server.indexOf("app.post('/api/v1/admin/payouts/:id/settle'");
 const end=server.indexOf("app.post('/api/v1/owner/settlement-accounts'",start);
 const settle=server.slice(start,end);
 assert.match(settle,/Completed Payoneer payment\\/item reference is required/);
 assert.match(settle,/manual_payoneer_payee_review/);
 assert.match(settle,/settlement_evidence_reference/);
 assert.doesNotMatch(settle,/preverifiedPayoneer|verifyPayoneerPayout/);
 assert.match(adminUi,/Confirm the Payoneer Mass Payout is completed in the Payoneer Console/);
});
