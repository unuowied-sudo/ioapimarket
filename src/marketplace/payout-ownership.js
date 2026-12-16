import { createPublicKey, verify as verifyEd25519 } from 'node:crypto';
import { verifyMessage, getAddress, keccak256, concat, toUtf8Bytes, recoverAddress } from 'ethers';
import { tronAddressHex } from './alternative-payments.js';

function base58Decode(value) {
 if(typeof value!=='string'||!value||!/^[1-9A-HJ-NP-Za-km-z]+$/.test(value))throw new Error('Invalid base58 value');
 const alphabet='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
 let n=0n;
 for(const char of value){const digit=alphabet.indexOf(char);if(digit<0)throw new Error('Invalid base58 value');n=n*58n+BigInt(digit);}
 let hex=n.toString(16);if(hex.length%2)hex='0'+hex;
 let bytes=n===0n?Buffer.alloc(0):Buffer.from(hex,'hex');
 let zeros=0;while(value[zeros]==='1')zeros++;
 if(zeros)bytes=Buffer.concat([Buffer.alloc(zeros),bytes]);
 return bytes;
}

// TronLink signMessageV2 (TIP-191) signs keccak256("\x19TRON Signed Message:\n" + byteLength + message).
const TRON_MESSAGE_PREFIX='\x19TRON Signed Message:\n';
export function hashTronMessage(message){const bytes=toUtf8Bytes(message);return keccak256(concat([toUtf8Bytes(TRON_MESSAGE_PREFIX),toUtf8Bytes(String(bytes.length)),bytes]));}
function recoverTronSigner(message,signature){try{return getAddress(recoverAddress(hashTronMessage(message),signature)).toLowerCase();}catch{return null;}}

export function verifyOwnerPayoutWalletSignature({provider,address,message,signature}) {
 if(typeof message!=='string'||message.length<40||message.length>1200||typeof signature!=='string'||signature.length<80||signature.length>300)return false;
 try{
  if(provider==='usdt_bep20'){
   if(!/^0x[0-9a-f]{40}$/i.test(address))return false;
   return getAddress(verifyMessage(message,signature))===getAddress(address);
  }
  if(provider==='usdt_trc20'){
   const hex=tronAddressHex(address);
   if(!hex)return false;
   const expected='0x'+hex.toLowerCase();
   let ethereumStyle=null;try{ethereumStyle=getAddress(verifyMessage(message,signature)).toLowerCase();}catch{}
   return ethereumStyle===expected||recoverTronSigner(message,signature)===expected;
  }
  if(provider==='usdc_solana'){
   const publicBytes=base58Decode(address),signatureBytes=base58Decode(signature);
   if(publicBytes.length!==32||signatureBytes.length!==64)return false;
   const prefix=Buffer.from('302a300506032b6570032100','hex');
   const publicKey=createPublicKey({key:Buffer.concat([prefix,publicBytes]),format:'der',type:'spki'});
   return verifyEd25519(null,Buffer.from(message,'utf8'),publicKey,signatureBytes);
  }
  return false;
 }catch{return false;}
}

/** Structural and checksum validation of a payout address; regex shape alone accepts typos. */
export function isValidPayoutAddress(provider, value) {
 if(typeof value!=='string')return false;
 try{
  if(provider==='usdt_trc20')return /^T/.test(value)&&tronAddressHex(value)!==null;
  if(provider==='usdt_bep20'){
   if(!/^0x[0-9a-fA-F]{40}$/.test(value))return false;
   const body=value.slice(2);
   if(body===body.toLowerCase()||body===body.toUpperCase())return true;
   getAddress(value); // throws on a bad EIP-55 checksum
   return true;
  }
  if(provider==='usdc_solana')return base58Decode(value).length===32;
 }catch{return false;}
 return false;
}
