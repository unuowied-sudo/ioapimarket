import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { Wallet } from 'ethers';
import { verifyOwnerPayoutWalletSignature } from '../src/marketplace/payout-ownership.js';

function base58Encode(bytes) {
 const alphabet='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
 let n=BigInt('0x'+bytes.toString('hex')),out='';
 while(n>0n){const r=Number(n%58n);out=alphabet[r]+out;n/=58n;}
 let zeros=0;while(zeros<bytes.length&&bytes[zeros]===0)zeros++;
 return '1'.repeat(zeros)+(out||'');
}

test('BEP20 payout wallet ownership requires a valid signature from the exact destination',async()=>{
 const wallet=Wallet.createRandom(),message='IO API Market payout address ownership verification\nChallenge: test-1234567890';
 const signature=await wallet.signMessage(message);
 assert.equal(verifyOwnerPayoutWalletSignature({provider:'usdt_bep20',address:wallet.address,message,signature}),true);
 assert.equal(verifyOwnerPayoutWalletSignature({provider:'usdt_bep20',address:Wallet.createRandom().address,message,signature}),false);
 assert.equal(verifyOwnerPayoutWalletSignature({provider:'usdt_bep20',address:wallet.address,message,signature:'0x'+'0'.repeat(130)}),false);
});

test('Solana payout wallet ownership verifies Ed25519 signature and exact public key',()=>{
 const {publicKey,privateKey}=generateKeyPairSync('ed25519');
 const der=publicKey.export({format:'der',type:'spki'}),address=base58Encode(der.subarray(-32));
 const message='IO API Market payout address ownership verification\nChallenge: solana-test-123456789';
 const signature=base58Encode(sign(null,Buffer.from(message),privateKey));
 assert.equal(verifyOwnerPayoutWalletSignature({provider:'usdc_solana',address,message,signature}),true);
 assert.equal(verifyOwnerPayoutWalletSignature({provider:'usdc_solana',address:base58Encode(Buffer.alloc(32,7)),message,signature}),false);
});
