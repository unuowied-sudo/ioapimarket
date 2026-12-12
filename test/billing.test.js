import test from 'node:test';
import assert from 'node:assert/strict';
import { encryptBankAccount, decryptBankAccount, bankAccountFingerprint, postBalancedTransaction } from '../src/marketplace/billing.js';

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

test('ledger posting helper refuses unbalanced entries before writing',async()=>{
 const client={query:async()=>({rows:[]})};
 await assert.rejects(()=>postBalancedTransaction(client,{idempotencyKey:'x',source:'manual_adjustment',description:'test',postings:[
  {accountId:'a',debit:100},{accountId:'b',credit:99}
 ]}),/equal non-zero debit and credit/);
});
