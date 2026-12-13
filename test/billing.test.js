import test from 'node:test';
import assert from 'node:assert/strict';
import { calculatePayoutRequestAvailability, encryptBankAccount, decryptBankAccount, bankAccountFingerprint, encryptPayoutIdentifier, decryptPayoutIdentifier, payoutIdentifierFingerprint, postBalancedTransaction, buildUsageLedgerPostings, buildOwnerRevenueAllocationPostings, verifyXenditCallbackToken, validateXenditPaymentSessionEvent } from '../src/marketplace/billing.js';

test('encrypts and decrypts a bank account using AES-256-GCM',()=>{
 process.env.MARKETPLACE_PAYOUT_ENCRYPTION_KEY=Buffer.alloc(32,7).toString('base64');
 const encrypted=encryptBankAccount('123456789012');
 assert.notEqual(encrypted,'123456789012');
 assert.equal(decryptBankAccount(encrypted),'123456789012');
 assert.equal(bankAccountFingerprint('123456789012').length,64);
});

test('rejects invalid bank account input and tampered ciphertext',()=>{
 process.env.MARKETPLACE_PAYOUT_ENCRYPTION_KEY=Buffer.alloc(32,7).toString('base64');
 assert.throws(()=>encryptBankAccount('abc'));
 const encrypted=encryptBankAccount('12345678');
 const [iv,tag,data]=encrypted.split('.');
 assert.throws(()=>decryptBankAccount([iv,tag,data.slice(0,-2)+'AA'].join('.')));
});

test('payout encryption key must use canonical base64 encoding',()=>{
 const valid=Buffer.alloc(32,7).toString('base64');
 process.env.MARKETPLACE_PAYOUT_ENCRYPTION_KEY='!'+valid;
 assert.throws(()=>encryptBankAccount('12345678'),/canonical base64-encoded 32-byte key/);
 process.env.MARKETPLACE_PAYOUT_ENCRYPTION_KEY=valid;
 assert.equal(decryptBankAccount(encryptBankAccount('12345678')),'12345678');
});

test('bank account decryption rejects non-canonical, malformed and extra ciphertext segments',()=>{
 process.env.MARKETPLACE_PAYOUT_ENCRYPTION_KEY=Buffer.alloc(32,7).toString('base64');
 const encrypted=encryptBankAccount('12345678');
 const [iv,tag,data]=encrypted.split('.');
 for(const value of [
  [iv+'!',tag,data].join('.'),
  [iv,tag+'=',data].join('.'),
  [iv,tag,data,'extra'].join('.'),
  ['AA',tag,data].join('.'),
  [iv,tag,'AA'].join('.')
 ])assert.throws(()=>decryptBankAccount(value));
});

test('ledger transactions reject duplicate account postings',async()=>{
 const client={query:async()=>({rows:[]})};
 await assert.rejects(()=>postBalancedTransaction(client,{
  idempotencyKey:'duplicate-account',source:'manual_adjustment',description:'duplicate account',
  postings:[
   {accountId:'same-account',debit:100},
   {accountId:'same-account',credit:100}
  ]
 }),/duplicate account postings/);
});

test('ledger posting helper refuses unbalanced entries before writing',async()=>{
 const client={query:async()=>({rows:[]})};
 await assert.rejects(()=>postBalancedTransaction(client,{idempotencyKey:'x',source:'manual_adjustment',description:'test',postings:[
  {accountId:'a',debit:100},{accountId:'b',credit:99}
 ]}),/equal non-zero debit and credit/);
});

test('Xendit callback token comparison rejects invalid and short tokens',()=>{
 assert.equal(verifyXenditCallbackToken('correct-long-token-123','correct-long-token-123'),true);
 assert.equal(verifyXenditCallbackToken('wrong-long-token-123','correct-long-token-123'),false);
 assert.equal(verifyXenditCallbackToken('short','short'),false);
});
test('Xendit payment session callback must match session, merchant reference, amount and currency',()=>{
 const intent={provider_reference:'ps-session-12345678901234567890',merchant_reference:'wallet-order-1',amount_minor:'50000',currency:'IDR'};
 const body={event:'payment_session.completed',data:{payment_session_id:intent.provider_reference,reference_id:intent.merchant_reference,amount:50000,currency:'IDR',session_type:'PAY',status:'COMPLETED',payment_id:'py-123'}};
 assert.deepEqual(validateXenditPaymentSessionEvent(body,intent),{ok:true});
 assert.equal(validateXenditPaymentSessionEvent({...body,data:{...body.data,amount:50001}},intent).ok,false);
 assert.equal(validateXenditPaymentSessionEvent({...body,data:{...body.data,currency:'USD'}},intent).ok,false);
 assert.equal(validateXenditPaymentSessionEvent({...body,data:{...body.data,reference_id:'forged'}},intent).ok,false);
});

test('metered Skill charge and refund postings are exact reversals',()=>{
 const split={walletId:'wallet',sellerId:'seller',platformId:'platform',amountMinor:'10001',platformFeeMinor:'1500',developerEarningMinor:'8501'};
 const charge=buildUsageLedgerPostings({...split,direction:'charge'});
 const refund=buildUsageLedgerPostings({...split,direction:'refund'});
 assert.deepEqual(charge.map(x=>[x.accountId,x.debit,x.credit]),[
  ['wallet','10001','0'],['seller','0','8501'],['platform','0','1500']
 ]);
 assert.deepEqual(refund.map(x=>[x.accountId,x.debit,x.credit]),[
  ['wallet','0','10001'],['seller','8501','0'],['platform','1500','0']
 ]);
});
test('metered Skill ledger refuses an unbalanced split or unknown direction',()=>{
 const base={walletId:'wallet',sellerId:'seller',platformId:'platform',amountMinor:'100',platformFeeMinor:'15',developerEarningMinor:'85'};
 assert.throws(()=>buildUsageLedgerPostings({...base,developerEarningMinor:'84'}),/Invalid marketplace usage ledger split/);
 assert.throws(()=>buildUsageLedgerPostings({...base,direction:'reverse'}),/Invalid marketplace usage ledger direction/);
});

test('payout request availability excludes pending requests and never goes negative',()=>{
 assert.equal(calculatePayoutRequestAvailability('100000','25000'),75000n);
 assert.equal(calculatePayoutRequestAvailability('100000','100000'),0n);
 assert.equal(calculatePayoutRequestAvailability('100000','125000'),0n);
 assert.throws(()=>calculatePayoutRequestAvailability('-1','0'),/cannot be negative/);
});


test('ledger idempotency rejects a key reused for different postings',async()=>{
 const client={query:async(sql)=>{
  if(sql.includes('SELECT id FROM marketplace_billing_accounts WHERE id=ANY'))return {rows:[]};
  if(sql.includes('INSERT INTO marketplace_ledger_transactions'))return {rows:[]};
  if(sql.includes('SELECT id,source,description,metadata'))return {rows:[{id:'ledger-existing',source:'manual_adjustment',description:'original',metadata:{}}]};
  if(sql.includes('SELECT account_id,debit_minor'))return {rows:[
   {account_id:'a',debit:'100',credit:'0'},
   {account_id:'b',debit:'0',credit:'100'}
  ]};
  throw new Error('Unexpected query: '+sql);
 }};
 await assert.rejects(()=>postBalancedTransaction(client,{
  idempotencyKey:'same-key',source:'manual_adjustment',description:'changed',
  postings:[{accountId:'a',debit:100},{accountId:'b',credit:100}]
 }),/already used for a different ledger transaction/);
});

test('ledger idempotency rejects the same postings when transaction metadata differs',async()=>{
 const client={query:async(sql)=>{
  if(sql.includes('SELECT id FROM marketplace_billing_accounts WHERE id=ANY'))return {rows:[]};
  if(sql.includes('INSERT INTO marketplace_ledger_transactions'))return {rows:[]};
  if(sql.includes('SELECT id,source,description,metadata'))return {rows:[{id:'ledger-existing',source:'seller_payout',description:'Payout settled payout-1',metadata:{providerReference:'provider-old'}}]};
  if(sql.includes('SELECT account_id,debit_minor'))return {rows:[
   {account_id:'clearing',debit:'100',credit:'0'},
   {account_id:'cash',debit:'0',credit:'100'}
  ]};
  throw new Error('Unexpected query: '+sql);
 }};
 await assert.rejects(()=>postBalancedTransaction(client,{
  idempotencyKey:'payout-paid:payout-1',source:'seller_payout',description:'Payout settled payout-1',
  metadata:{providerReference:'provider-new'},
  postings:[{accountId:'clearing',debit:100},{accountId:'cash',credit:100}]
 }),/already used for a different ledger transaction/);
});

test('ledger idempotency treats metadata JSON key order and omitted undefined values consistently',async()=>{
 const client={query:async(sql)=>{
  if(sql.includes('SELECT id FROM marketplace_billing_accounts WHERE id=ANY'))return {rows:[]};
  if(sql.includes('INSERT INTO marketplace_ledger_transactions'))return {rows:[]};
  if(sql.includes('SELECT id,source,description,metadata'))return {rows:[{id:'ledger-existing',source:'seller_payout',description:'Payout settled',metadata:{providerReference:'provider-1',details:{currency:'IDR',amount:100}}}]};
  if(sql.includes('SELECT account_id,debit_minor'))return {rows:[
   {account_id:'clearing',debit:'100',credit:'0'},
   {account_id:'cash',debit:'0',credit:'100'}
  ]};
  throw new Error('Unexpected query: '+sql);
 }};
 const result=await postBalancedTransaction(client,{
  idempotencyKey:'payout-paid:metadata-normalization',source:'seller_payout',description:'Payout settled',
  metadata:{details:{amount:100,currency:'IDR'},providerReference:'provider-1',transient:undefined},
  postings:[{accountId:'clearing',debit:100},{accountId:'cash',credit:100}]
 });
 assert.deepEqual(result,{id:'ledger-existing',duplicate:true});
});

test('ledger idempotency accepts an exact replay only',async()=>{
 const client={query:async(sql)=>{
  if(sql.includes('SELECT id FROM marketplace_billing_accounts WHERE id=ANY'))return {rows:[]};
  if(sql.includes('INSERT INTO marketplace_ledger_transactions'))return {rows:[]};
  if(sql.includes('SELECT id,source,description'))return {rows:[{id:'ledger-existing',source:'manual_adjustment',description:'original'}]};
  if(sql.includes('SELECT account_id,debit_minor'))return {rows:[
   {account_id:'b',debit:'0',credit:'100'},
   {account_id:'a',debit:'100',credit:'0'}
  ]};
  throw new Error('Unexpected query: '+sql);
 }};
 const result=await postBalancedTransaction(client,{
  idempotencyKey:'same-key',source:'manual_adjustment',description:'original',
  postings:[{accountId:'a',debit:100},{accountId:'b',credit:100}]
 });
 assert.deepEqual(result,{id:'ledger-existing',duplicate:true});
});


test('ledger postings reject negative, dual-sided, and missing-account entries',async()=>{
 const client={query:async()=>({rows:[]})};
 for(const posting of [
  {accountId:'a',debit:-1,credit:0},
  {accountId:'a',debit:1,credit:1},
  {accountId:'',debit:1,credit:0}
 ]){
  await assert.rejects(()=>postBalancedTransaction(client,{
   idempotencyKey:'invalid-posting',source:'manual_adjustment',description:'invalid',
   postings:[posting,{accountId:'b',debit:0,credit:1}]
  }),/Each ledger posting/);
 }
});

test('ledger transactions lock all affected billing accounts in stable order',async()=>{
 const calls=[];
 const client={query:async(sql,values)=>{
  calls.push({sql,values});
  if(sql.includes('SELECT id FROM marketplace_billing_accounts WHERE id=ANY'))return {rows:[]};
  if(sql.includes('INSERT INTO marketplace_ledger_transactions'))return {rows:[{id:'tx-1'}]};
  return {rows:[]};
 }};
 await postBalancedTransaction(client,{idempotencyKey:'lock-order',source:'manual_adjustment',description:'lock test',postings:[
  {accountId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',debit:100},
  {accountId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',credit:100}
 ]});
 const lock=calls.find(x=>x.sql.includes('SELECT id FROM marketplace_billing_accounts WHERE id=ANY'));
 assert.ok(lock);
 assert.deepEqual(lock.values[0],['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb']);
 assert.match(lock.sql,/ORDER BY id FOR UPDATE/);
});

test('owner commission allocation is balanced and reverses exactly on metered-call refund',()=>{
 const allocation=buildOwnerRevenueAllocationPostings({platformId:'platform',ownerPayableId:'owner',amountMinor:'1500'});
 const reversal=buildOwnerRevenueAllocationPostings({platformId:'platform',ownerPayableId:'owner',amountMinor:'1500',direction:'reverse'});
 assert.deepEqual(allocation.map(p=>[p.accountId,p.debit,p.credit]),[['platform','1500','0'],['owner','0','1500']]);
 assert.deepEqual(reversal.map(p=>[p.accountId,p.debit,p.credit]),[['platform','0','1500'],['owner','1500','0']]);
 assert.throws(()=>buildOwnerRevenueAllocationPostings({platformId:'same',ownerPayableId:'same',amountMinor:'1'}),/Invalid owner revenue allocation/);
 assert.throws(()=>buildOwnerRevenueAllocationPostings({platformId:'platform',ownerPayableId:'owner',amountMinor:'0'}),/Invalid owner revenue allocation/);
});

test('payout identifiers are encrypted and crypto fingerprints preserve base58 case',()=>{
 process.env.MARKETPLACE_PAYOUT_ENCRYPTION_KEY=Buffer.alloc(32,9).toString('base64');
 const address='TAbcdefghijkmnopqrstuvwxyz123456789';
 const encrypted=encryptPayoutIdentifier(address);
 assert.notEqual(encrypted,address);
 assert.equal(decryptPayoutIdentifier(encrypted),address);
 assert.equal(payoutIdentifierFingerprint(address,{caseSensitive:true}),payoutIdentifierFingerprint(address,{caseSensitive:true}));
 assert.notEqual(payoutIdentifierFingerprint(address,{caseSensitive:true}),payoutIdentifierFingerprint(address.toLowerCase(),{caseSensitive:true}));
 assert.equal(payoutIdentifierFingerprint('Owner@Example.com'),payoutIdentifierFingerprint('owner@example.com'));
 assert.throws(()=>decryptPayoutIdentifier(encrypted.slice(0,-2)+'xx'),/Invalid encrypted payout destination|Unsupported state|authentication/);
});
