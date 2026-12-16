import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, createHash } from 'node:crypto';
import { Wallet, SigningKey } from 'ethers';
import { verifyOwnerPayoutWalletSignature, hashTronMessage } from '../src/marketplace/payout-ownership.js';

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

test('TRC20 payout wallet ownership validates the Tron Base58Check address',async()=>{
 const wallet=Wallet.createRandom(),payload=Buffer.concat([Buffer.from([0x41]),Buffer.from(wallet.address.slice(2),'hex')]);
 const checksum=createHash('sha256').update(createHash('sha256').update(payload).digest()).digest().subarray(0,4);
 const tronAddress=base58Encode(Buffer.concat([payload,checksum]));
 const message='IO API Market payout address ownership verification\nChallenge: tron-test-123456789';
 const signature=await wallet.signMessage(message);
 assert.equal(verifyOwnerPayoutWalletSignature({provider:'usdt_trc20',address:tronAddress,message,signature}),true);
 assert.equal(verifyOwnerPayoutWalletSignature({provider:'usdt_trc20',address:base58Encode(Buffer.alloc(25)),message,signature}),false);
});

import { isValidPayoutAddress } from '../src/marketplace/payout-ownership.js';
test('payout addresses are checksum-validated, not just shape-matched', () => {
  const evm = Wallet.createRandom().address; // EIP-55 mixed case
  assert.equal(isValidPayoutAddress('usdt_bep20', evm), true);
  assert.equal(isValidPayoutAddress('usdt_bep20', evm.toLowerCase().replace('0x', '0x')), true);
  const flipped = evm.slice(0, 2) + evm.slice(2).split('').map((c, i) => i === 3 ? (c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase()) : c).join('');
  if (flipped !== evm && /[a-f]/i.test(evm[5])) assert.equal(isValidPayoutAddress('usdt_bep20', flipped), false, 'bad EIP-55 checksum');
  assert.equal(isValidPayoutAddress('usdt_bep20', '0x123'), false);
  // TRON: build a valid T-address from a 20-byte payload; corrupt a character.
  const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  const payload = Buffer.concat([Buffer.from([0x41]), Buffer.from(evm.slice(2), 'hex')]);
  const check = createHash('sha256').update(createHash('sha256').update(payload).digest()).digest().subarray(0, 4);
  let n = BigInt('0x' + Buffer.concat([payload, check]).toString('hex')), tron = '';
  while (n > 0n) { tron = B58[Number(n % 58n)] + tron; n /= 58n; }
  assert.equal(isValidPayoutAddress('usdt_trc20', tron), true);
  const typo = tron.slice(0, 10) + (tron[10] === '2' ? '3' : '2') + tron.slice(11);
  assert.equal(isValidPayoutAddress('usdt_trc20', typo), false);
  assert.equal(isValidPayoutAddress('usdt_trc20', '41' + evm.slice(2).toLowerCase()), false);
  // Solana: must decode to exactly 32 bytes.
  const sol = 'So11111111111111111111111111111111111111112';
  assert.equal(isValidPayoutAddress('usdc_solana', sol), true);
  assert.equal(isValidPayoutAddress('usdc_solana', 'abc'), false);
  assert.equal(isValidPayoutAddress('usdc_solana', '1'.repeat(44)), false);
  assert.equal(isValidPayoutAddress('paypal_business', 'a@b.co'), false);
});

test('TRC20 payout wallet ownership accepts TronLink signMessageV2 (TRON-prefixed) signatures from the exact address',()=>{
 const wallet=Wallet.createRandom(),payload=Buffer.concat([Buffer.from([0x41]),Buffer.from(wallet.address.slice(2),'hex')]);
 const checksum=createHash('sha256').update(createHash('sha256').update(payload).digest()).digest().subarray(0,4);
 const tronAddress=base58Encode(Buffer.concat([payload,checksum]));
 const message='IO API Market payout address ownership verification\nChallenge: tronlink-v2-123456789';
 const signature=new SigningKey(wallet.privateKey).sign(hashTronMessage(message)).serialized;
 assert.equal(verifyOwnerPayoutWalletSignature({provider:'usdt_trc20',address:tronAddress,message,signature}),true);
 const other=Wallet.createRandom();
 const otherSig=new SigningKey(other.privateKey).sign(hashTronMessage(message)).serialized;
 assert.equal(verifyOwnerPayoutWalletSignature({provider:'usdt_trc20',address:tronAddress,message,signature:otherSig}),false);
 assert.equal(verifyOwnerPayoutWalletSignature({provider:'usdt_trc20',address:tronAddress,message:message+'x',signature}),false);
 // A TRON-prefixed signature must not validate for the BEP-20 (Ethereum-prefix) rail.
 assert.equal(verifyOwnerPayoutWalletSignature({provider:'usdt_bep20',address:wallet.address,message,signature}),false);
});
