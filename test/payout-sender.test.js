import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash, generateKeyPairSync, verify as edVerify, createPublicKey } from 'node:crypto';
import { Wallet, SigningKey, recoverAddress, computeAddress } from 'ethers';
import { hotWalletStatus, autoSendLimits, buildSolanaTransferMessage, signTronTransaction, trc20TransferData, tronBase58FromHex20, base58Encode, base58Decode, OFFICIAL_USDT_TRC20 } from '../src/marketplace/payout-sender.js';
import { tronAddressHex } from '../src/marketplace/alternative-payments.js';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
const owner=await readFile(new URL('../public/owner.js',import.meta.url),'utf8');
const pk='0x'+'11'.repeat(32);

test('tron address derived from key round-trips through the checksum validator',()=>{
 const addr=tronBase58FromHex20(computeAddress(pk).slice(2));
 assert.match(addr,/^T[1-9A-HJ-NP-Za-km-z]{33}$/);
 assert.equal(tronAddressHex(addr),computeAddress(pk).slice(2).toLowerCase());
});

test('hot wallet is ready only when the key matches the configured treasury address',()=>{
 const evm=computeAddress(pk),tron=tronBase58FromHex20(evm.slice(2));
 const s=hotWalletStatus({BEP20_PAYOUT_PRIVATE_KEY:pk,BEP20_PAYOUT_TREASURY_ADDRESS:evm.toLowerCase(),TRON_PAYOUT_PRIVATE_KEY:pk.slice(2),TRON_PAYOUT_TREASURY_ADDRESS:'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'});
 assert.equal(s.usdt_bep20.ready,true);
 assert.equal(s.usdt_trc20.ready,false);
 assert.equal(s.usdt_trc20.address,tron);
 assert.equal(s.usdc_solana.configured,false);
 assert.equal(hotWalletStatus({BEP20_PAYOUT_PRIVATE_KEY:'nope'}).usdt_bep20.error,'Key format is invalid');
});

test('solana secret key must match its embedded public key',()=>{
 const {privateKey,publicKey}=generateKeyPairSync('ed25519');
 const seed=privateKey.export({format:'der',type:'pkcs8'}).subarray(-32),pub=publicKey.export({format:'der',type:'spki'}).subarray(-32);
 const good=base58Encode(Buffer.concat([seed,pub]));
 const s=hotWalletStatus({SOLANA_PAYOUT_SECRET_KEY:good,SOLANA_PAYOUT_TREASURY_OWNER:base58Encode(pub)});
 assert.equal(s.usdc_solana.ready,true);
 const bad=base58Encode(Buffer.concat([seed,Buffer.alloc(32,7)]));
 assert.equal(hotWalletStatus({SOLANA_PAYOUT_SECRET_KEY:bad}).usdc_solana.error,'Key format is invalid');
 assert.deepEqual(base58Decode(good),Buffer.concat([seed,pub]));
});

test('solana transfer message has one signer and TransferChecked with exact amount',()=>{
 const k=()=>base58Encode(generateKeyPairSync('ed25519').publicKey.export({format:'der',type:'spki'}).subarray(-32));
 const msg=buildSolanaTransferMessage({owner:k(),source:k(),destination:k(),mint:'EPjFWdd5AufqSSHfdkn2zLvYHUM3QCFkNRDxJbzdd5s',units:'2500000',decimals:6,recentBlockhash:k()});
 assert.deepEqual([...msg.subarray(0,4)],[1,0,2,5]);
 const tail=msg.subarray(-10);
 assert.equal(tail[0],12);
 assert.equal(tail.readBigUInt64LE(1),2500000n);
 assert.equal(tail[9],6);
});

test('tron signing refuses a node-built transaction that differs from the request',()=>{
 const ownerAddr=tronBase58FromHex20(computeAddress(pk).slice(2));
 const recipient=tronBase58FromHex20('22'.repeat(20));
 const data=trc20TransferData(recipient,'1000000');
 const rawHex='0a02'+data+'00';
 const txID=createHash('sha256').update(Buffer.from(rawHex,'hex')).digest('hex');
 const tx={txID,raw_data_hex:rawHex,raw_data:{contract:[{type:'TriggerSmartContract',parameter:{value:{owner_address:ownerAddr,contract_address:OFFICIAL_USDT_TRC20,data}}}]}};
 const sig=signTronTransaction(tx,pk,{owner:ownerAddr,data});
 assert.equal(sig.length,130);
 assert.equal(recoverAddress('0x'+txID,'0x'+sig),computeAddress(pk));
 const evil=structuredClone(tx);evil.raw_data.contract[0].parameter.value.data=trc20TransferData(tronBase58FromHex20('33'.repeat(20)),'1000000');
 assert.throws(()=>signTronTransaction(evil,pk,{owner:ownerAddr,data}),/different transaction/);
 assert.throws(()=>signTronTransaction({...tx,txID:'00'.repeat(32)},pk,{owner:ownerAddr,data}),/does not match/);
});

test('auto send limits default to USD 500 per day',()=>{
 assert.deepEqual(autoSendLimits({}),{dailyLimitMinor:50000,maxPerPayoutMinor:50000});
 assert.deepEqual(autoSendLimits({PAYOUT_AUTO_SEND_DAILY_LIMIT_MINOR:'100000',PAYOUT_AUTO_SEND_MAX_MINOR:'20000'}),{dailyLimitMinor:100000,maxPerPayoutMinor:20000});
});

test('send route stores the transaction id before broadcasting and never resends BEP20',()=>{
 const start=server.indexOf("app.post('/api/v1/owner/seller-payouts/:id/send'");
 const route=server.slice(start,server.indexOf("app.post('/api/v1/owner/seller-payouts/:id/pay'",start));
 assert.ok(route.indexOf('SET auto_send_tx_hash=$1')<route.indexOf('prepared.broadcast()'));
 assert.ok(route.indexOf("COMMIT")<route.indexOf('prepared.broadcast()'));
 assert.match(route,/req\.user\?\.role!=='owner'/);
 assert.match(route,/dailyLimitMinor/);
 assert.match(route,/provider==='usdt_bep20'\)\{await client\.query\('ROLLBACK'\);return reply\.code\(409\)/);
 assert.match(server,/auto_send_tx_hash&&snapshot\.auto_send_tx_hash!==transactionHash/);
 assert.match(server,/status='requested' AND auto_send_tx_hash IS NULL AND auto_send_started_at IS NULL RETURNING/);
 assert.doesNotMatch(route,/PRIVATE_KEY|SECRET_KEY/);
});

test('owner console has a one-click confirm payout that polls on-chain verification',()=>{
 assert.match(owner,/data-payout-send/);
 assert.match(owner,/\/send'/);
 assert.match(owner,/Confirm payout/);
});

test('startup logs hot wallet readiness with public address only',()=>{
 const line=server.split('\n').find(l=>l.includes("'Payout hot wallet '"));
 assert.ok(line);
 assert.doesNotMatch(line,/PRIVATE_KEY|SECRET_KEY|process\.env/);
});
