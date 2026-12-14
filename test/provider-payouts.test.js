import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyPayPalPayoutBatch, verifyWiseTransfer } from '../src/marketplace/provider-payouts.js';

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
 assert.match(server,/settlementReference=preverifiedPaypal\.payoutItemId/);
 assert.match(server,/providerBatchReference:preverifiedPaypal\?\.batchId/);
 assert.match(adminUi,/PayPal payout batch ID \(API verification required\)/);
});

test('Wise payout uses provider API verification while ordinary bank transfers remain manual-evidence flows',()=>{
 assert.match(adminUi,/Wise transfer ID \(API verification required\)/);
 assert.match(adminUi,/Bank transfer reference \(manual verification\)/);
 assert.match(adminUi,/Independent settlement evidence/);
 assert.match(server,/verifyWiseTransfer\(\{transferId:req\.body\.providerReference/);
 assert.match(server,/payout\.destination_id!==preverifiedWise\.destinationId/);
 assert.match(server,/preverifiedWise\.bankCode!==destination\.bank_code/);
 assert.match(server,/payout\.destination_id!==preverifiedPaypal\.destinationId/);
});

test('PayPal payout rejects Venmo wallet items even when receiver and amount match',async()=>{
 globalThis.fetch=async(url)=>{
  if(url.endsWith('/v1/oauth2/token'))return new Response(JSON.stringify({access_token:'test-token'}),{status:200});
  return new Response(JSON.stringify(batch('SUCCESS',[item({payout_item:{recipient_type:'EMAIL',recipient_wallet:'Venmo',receiver:'owner@example.com',amount:{currency:'USD',value:'25.00'}}})])),{status:200});
 };
 const result=await verifyPayPalPayoutBatch({batchId:'BATCH-123456',receiver:'owner@example.com',amountMinor:2500});
 assert.deepEqual(result,{verified:false,reason:'matching_batch_item_not_found'});
});

const wiseEnv={WISE_USER_ACCESS_TOKEN:'wise-test-token',WISE_PROFILE_ID:'7654321',WISE_API_BASE_URL:'https://api.wise.com/2026Q4'};
const wiseTransfer={id:12345,business:7654321,status:'outgoing_payment_sent',hasActiveIssues:false,targetCurrency:'IDR',targetValue:250000,targetAccount:9001};
const wiseRecipient={id:9001,profileId:7654321,active:true,currency:'IDR',country:'ID',legalEntityType:'BUSINESS',name:{fullName:'PT EXAMPLE INDONESIA'},commonFieldMap:{accountNumberField:'accountNumber',bankCodeField:'bankCode'},details:{accountNumber:'1234567890',bankCode:'BCA'}};

test('Wise payout requires a sent transfer and exact active recipient bank account, code, name, currency and amount',async()=>{
 const calls=[];
 const fetchImpl=async url=>{
  calls.push(url);
  return new Response(JSON.stringify(url.includes('/transfers/')?wiseTransfer:wiseRecipient),{status:200});
 };
 const result=await verifyWiseTransfer({transferId:'12345',amountMinor:250000,currency:'IDR',bankCode:'BCA',accountName:'PT EXAMPLE INDONESIA',accountNumber:'1234567890',fetchImpl,env:wiseEnv});
 assert.equal(result.verified,true);
 assert.equal(result.recipientAccountId,'9001');
 assert.deepEqual(calls,['https://api.wise.com/2026Q4/transfers/12345','https://api.wise.com/2026Q4/accounts/9001']);
});

test('Wise payout rejects pending or issue-flagged transfers before looking up the recipient',async()=>{
 let calls=0;
 const fetchImpl=async()=>{
  calls++;
  return new Response(JSON.stringify({...wiseTransfer,status:'processing'}),{status:200});
 };
 const result=await verifyWiseTransfer({transferId:'12345',amountMinor:250000,bankCode:'BCA',accountName:'PT EXAMPLE INDONESIA',accountNumber:'1234567890',fetchImpl,env:wiseEnv});
 assert.equal(result.verified,false);
 assert.equal(result.reason,'transfer_not_sent_or_has_active_issues');
 assert.equal(calls,1);
});

test('Wise payout rejects recipient account number, bank code and legal name mismatches',async()=>{
 const mismatches=[
  {...wiseRecipient,details:{...wiseRecipient.details,accountNumber:'9999999999'}},
  {...wiseRecipient,details:{...wiseRecipient.details,bankCode:'BNI'}},
  {...wiseRecipient,name:{fullName:'OTHER COMPANY'}}
 ];
 for(const recipient of mismatches){
  const fetchImpl=async url=>new Response(JSON.stringify(url.includes('/transfers/')?wiseTransfer:recipient),{status:200});
  const result=await verifyWiseTransfer({transferId:'12345',amountMinor:250000,bankCode:'BCA',accountName:'PT EXAMPLE INDONESIA',accountNumber:'1234567890',fetchImpl,env:wiseEnv});
  assert.deepEqual(result,{verified:false,reason:'recipient_bank_details_mismatch'});
 }
});

test('Wise payout rejects transfer amount/currency mismatch, malformed IDs and untrusted API hosts',async()=>{
 let called=false;
 const fetchImpl=async()=>{called=true;return new Response(JSON.stringify({...wiseTransfer,targetValue:250001}),{status:200});};
 const amount=await verifyWiseTransfer({transferId:'12345',amountMinor:250000,bankCode:'BCA',accountName:'PT EXAMPLE INDONESIA',accountNumber:'1234567890',fetchImpl,env:wiseEnv});
 const id=await verifyWiseTransfer({transferId:'../12345',amountMinor:250000,bankCode:'BCA',accountName:'PT EXAMPLE INDONESIA',accountNumber:'1234567890',fetchImpl,env:wiseEnv});
 assert.equal(amount.reason,'transfer_amount_or_currency_mismatch');
 assert.equal(id.reason,'invalid_transfer_reference');
 await assert.rejects(()=>verifyWiseTransfer({transferId:'12345',amountMinor:250000,bankCode:'BCA',accountName:'PT EXAMPLE INDONESIA',accountNumber:'1234567890',fetchImpl,env:{...wiseEnv,WISE_API_BASE_URL:'https://evil.example/api'}}));
 assert.equal(called,true);
});

test('Wise business payout matches the legal recipient name, not an unrelated ultimate beneficiary name',async()=>{
 const fetchImpl=async url=>new Response(JSON.stringify(url.includes('/transfers/')?wiseTransfer:{...wiseRecipient,ultimateBeneficiary:{name:{fullName:'Individual Beneficial Owner'}}}),{status:200});
 const result=await verifyWiseTransfer({transferId:'12345',amountMinor:250000,bankCode:'BCA',accountName:'PT EXAMPLE INDONESIA',accountNumber:'1234567890',fetchImpl,env:wiseEnv});
 assert.equal(result.verified,true);
});

test('Wise payout rejects a transfer or recipient from another Wise business profile',async()=>{
 const fetchImpl=async url=>new Response(JSON.stringify(url.includes('/transfers/')?{...wiseTransfer,business:7654322}:{...wiseRecipient,profileId:7654322}),{status:200});
 const result=await verifyWiseTransfer({transferId:'12345',amountMinor:250000,bankCode:'BCA',accountName:'PT EXAMPLE INDONESIA',accountNumber:'1234567890',fetchImpl,env:wiseEnv});
 assert.deepEqual(result,{verified:false,reason:'transfer_business_profile_mismatch'});
});

test('Wise outgoing_payment_sent is not marked paid; funds remain in clearing pending independent bank-credit confirmation',()=>{
 const settleStart=server.indexOf("app.post('/api/v1/admin/payouts/:id/settle'");
 const settleEnd=server.indexOf("\\n});",settleStart);
 const settle=server.slice(settleStart,settleEnd);
 const holdIndex=settle.indexOf("billing.wise_payout_sent_pending_delivery");
 const clearingIndex=settle.indexOf("const clearingId=await ensureBillingAccount");
 assert.ok(holdIndex>0&&holdIndex<clearingIndex);
 assert.match(settle,/status='reconciliation_hold',provider_reference=\\$1/);
 assert.match(settle,/bankCreditConfirmationRequired:true/);
 assert.match(settle,/reservedFundsRetained:true/);
 assert.match(adminUi,/Verify Wise transfer & hold pending bank credit/);
 assert.match(adminUi,/Provider reference:/);
 assert.match(adminUi,/pending independent bank-credit confirmation/);
});
