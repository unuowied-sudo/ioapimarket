// Automatic Seller payouts from a server-held hot wallet.
// Keys come only from environment variables the operator sets in Railway; they are never logged,
// stored in the database or returned by any API. Each rail signs locally and returns the
// transaction id before broadcasting so the caller can persist it first (no double sends).
import { createHash, createPrivateKey, createPublicKey, sign as edSign } from 'node:crypto';
import { Wallet, JsonRpcProvider, Interface, SigningKey, computeAddress, keccak256 } from 'ethers';
import { tronAddressHex } from './alternative-payments.js';

const B58='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function base58Encode(bytes){let n=0n;for(const b of bytes)n=n*256n+BigInt(b);let out='';while(n>0n){out=B58[Number(n%58n)]+out;n/=58n;}let z=0;while(z<bytes.length&&bytes[z]===0)z++;return '1'.repeat(z)+out;}
export function base58Decode(text){let n=0n;for(const ch of String(text)){const v=B58.indexOf(ch);if(v<0)throw new Error('Invalid base58');n=n*58n+BigInt(v);}let hex=n.toString(16);if(hex.length%2)hex='0'+hex;let bytes=n===0n?Buffer.alloc(0):Buffer.from(hex,'hex');let z=0;for(const ch of String(text)){if(ch!=='1')break;z++;}return Buffer.concat([Buffer.alloc(z),bytes]);}
const sha256=b=>createHash('sha256').update(b).digest();
export function tronBase58FromHex20(hex20){const payload=Buffer.from('41'+hex20.replace(/^0x/i,'').toLowerCase(),'hex');return base58Encode(Buffer.concat([payload,sha256(sha256(payload)).subarray(0,4)]));}

export const OFFICIAL_USDT_BEP20='0x55d398326f99059ff775485246999027b3197955';
export const OFFICIAL_USDT_TRC20='TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
export const OFFICIAL_USDC_SOLANA='EPjFWdd5AufqSSHfdkn2zLvYHUM3QCFkNRDxJbzdd5s';
const TOKEN_PROGRAM='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';

function evmKey(raw){const v=String(raw||'').trim();if(!v)return null;const hex=v.startsWith('0x')?v:'0x'+v;if(!/^0x[0-9a-fA-F]{64}$/.test(hex))throw new Error('invalid_key_format');return hex;}
function solanaKey(raw){const v=String(raw||'').trim();if(!v)return null;let bytes;if(v.startsWith('['))bytes=Buffer.from(JSON.parse(v));else bytes=base58Decode(v);if(bytes.length!==64)throw new Error('invalid_key_format');const seed=bytes.subarray(0,32),pub=bytes.subarray(32);const key=createPrivateKey({key:Buffer.concat([Buffer.from('302e020100300506032b657004220420','hex'),seed]),format:'der',type:'pkcs8'});const derived=createPublicKey(key).export({format:'der',type:'spki'}).subarray(-32);if(!derived.equals(pub))throw new Error('invalid_key_format');return {key,publicKey:base58Encode(pub)};}

// Returns, per rail, whether a hot wallet key is configured, its derived address and whether it
// matches the configured treasury address (verification pins the sender to that address).
export function hotWalletStatus(env=process.env){
 const out={};
 const check=(rail,fn,treasury)=>{try{const r=fn();if(!r){out[rail]={configured:false};return;}out[rail]={configured:true,address:r,matchesTreasury:Boolean(treasury)&&r.toLowerCase()===String(treasury).toLowerCase()};}catch{out[rail]={configured:true,error:'Key format is invalid'};}};
 check('usdt_bep20',()=>{const k=evmKey(env.BEP20_PAYOUT_PRIVATE_KEY);return k&&computeAddress(k);},env.BEP20_PAYOUT_TREASURY_ADDRESS);
 check('usdt_trc20',()=>{const k=evmKey(env.TRON_PAYOUT_PRIVATE_KEY);return k&&tronBase58FromHex20(computeAddress(k).slice(2));},env.TRON_PAYOUT_TREASURY_ADDRESS);
 check('usdc_solana',()=>solanaKey(env.SOLANA_PAYOUT_SECRET_KEY)?.publicKey,env.SOLANA_PAYOUT_TREASURY_OWNER);
 for(const v of Object.values(out))v.ready=Boolean(v.configured&&v.address&&v.matchesTreasury);
 return out;
}

export function autoSendLimits(env=process.env){
 const daily=Number.parseInt(env.PAYOUT_AUTO_SEND_DAILY_LIMIT_MINOR||'50000',10);
 const single=Number.parseInt(env.PAYOUT_AUTO_SEND_MAX_MINOR||String(daily),10);
 return {dailyLimitMinor:Number.isSafeInteger(daily)&&daily>0?daily:50000,maxPerPayoutMinor:Number.isSafeInteger(single)&&single>0?single:daily};
}

// ---- BEP20 (BSC) ----
const ERC20=new Interface(['function transfer(address to,uint256 amount) returns (bool)']);
export async function prepareBep20Transfer({recipient,units,nonce=null,env=process.env}){
 const provider=new JsonRpcProvider(env.BEP20_RPC_URL||env.USDT_BEP20_RPC_URL,56,{staticNetwork:true});
 const network=await provider.getNetwork();if(network.chainId!==56n)throw new Error('BEP20 RPC is not BNB Smart Chain mainnet');
 const wallet=new Wallet(evmKey(env.BEP20_PAYOUT_PRIVATE_KEY),provider);
 const data=ERC20.encodeFunctionData('transfer',[recipient,BigInt(units)]);
 const usedNonce=nonce??await provider.getTransactionCount(wallet.address,'pending');
 const fee=await provider.getFeeData();
 const tx=await wallet.populateTransaction({to:OFFICIAL_USDT_BEP20,data,nonce:usedNonce,chainId:56,type:0,gasPrice:fee.gasPrice,gasLimit:100000n});
 const signed=await wallet.signTransaction(tx);
 return {transactionHash:keccak256(signed).toLowerCase(),nonce:usedNonce,broadcast:async()=>{await provider.broadcastTransaction(signed);}};
}

// ---- TRC20 (TRON) ----
function tronHeaders(env){return {'content-type':'application/json',...(env.TRON_PRO_API_KEY?{'TRON-PRO-API-KEY':env.TRON_PRO_API_KEY}:{})};}
export function trc20TransferData(recipientBase58,units){const hex=tronAddressHex(recipientBase58);if(!hex)throw new Error('Invalid TRON recipient');return 'a9059cbb'+hex.padStart(64,'0')+BigInt(units).toString(16).padStart(64,'0');}
export function signTronTransaction(transaction,privateKeyHex,{owner,data}){
 const raw=transaction?.raw_data,c=raw?.contract?.[0]?.parameter?.value;
 if(!transaction?.raw_data_hex||sha256(Buffer.from(transaction.raw_data_hex,'hex')).toString('hex')!==transaction.txID)throw new Error('TRON transaction id does not match its body');
 if(raw.contract.length!==1||raw.contract[0].type!=='TriggerSmartContract'||c.owner_address!==owner||c.contract_address!==OFFICIAL_USDT_TRC20||String(c.data).toLowerCase()!==data||Number(c.call_value||0)!==0)throw new Error('TRON node returned a different transaction than requested');
 if(!Buffer.from(transaction.raw_data_hex,'hex').includes(Buffer.from(data,'hex')))throw new Error('TRON transaction body does not contain the transfer');
 const sig=new SigningKey(privateKeyHex).sign('0x'+transaction.txID);
 return sig.r.slice(2)+sig.s.slice(2)+Number(sig.v).toString(16).padStart(2,'0');
}
export async function prepareTrc20Transfer({recipient,units,env=process.env}){
 const key=evmKey(env.TRON_PAYOUT_PRIVATE_KEY),owner=tronBase58FromHex20(computeAddress(key).slice(2));
 const api=(env.TRON_FULLNODE_API_URL||'https://api.trongrid.io').replace(/\/$/,'');
 const data=trc20TransferData(recipient,units);
 const res=await fetch(api+'/wallet/triggersmartcontract',{method:'POST',headers:tronHeaders(env),body:JSON.stringify({owner_address:owner,contract_address:OFFICIAL_USDT_TRC20,function_selector:'transfer(address,uint256)',parameter:data.slice(8),fee_limit:Number.parseInt(env.TRON_PAYOUT_FEE_LIMIT_SUN||'50000000',10),call_value:0,visible:true}),signal:AbortSignal.timeout(15000)});
 const body=await res.json().catch(()=>null);
 if(!res.ok||!body?.result?.result||!body.transaction)throw new Error('TRON node could not build the transfer');
 const transaction=body.transaction;
 const signature=signTronTransaction(transaction,key,{owner,data});
 return {transactionHash:transaction.txID.toLowerCase(),broadcast:async()=>{const r=await fetch(api+'/wallet/broadcasttransaction',{method:'POST',headers:tronHeaders(env),body:JSON.stringify({...transaction,signature:[signature]}),signal:AbortSignal.timeout(15000)});const b=await r.json().catch(()=>null);if(!r.ok||!b?.result)throw new Error('TRON broadcast rejected: '+String(b?.code||r.status));}};
}

// ---- USDC (Solana), legacy transaction with one TransferChecked instruction ----
function shortvec(n){const out=[];let v=n;for(;;){let b=v&0x7f;v>>=7;if(v){out.push(b|0x80);}else{out.push(b);return Buffer.from(out);}}}
export function buildSolanaTransferMessage({owner,source,destination,mint,units,decimals,recentBlockhash}){
 const keys=[owner,source,destination,mint,TOKEN_PROGRAM].map(k=>{const b=base58Decode(k);if(b.length!==32)throw new Error('Invalid Solana key');return b;});
 const amount=Buffer.alloc(8);amount.writeBigUInt64LE(BigInt(units));
 const data=Buffer.concat([Buffer.from([12]),amount,Buffer.from([decimals])]);
 const blockhash=base58Decode(recentBlockhash);if(blockhash.length!==32)throw new Error('Invalid blockhash');
 // header: 1 signer (owner, writable), 0 read-only signers, 2 read-only unsigned (mint, token program)
 const instruction=Buffer.concat([Buffer.from([4]),shortvec(4),Buffer.from([1,3,2,0]),shortvec(data.length),data]);
 return Buffer.concat([Buffer.from([1,0,2]),shortvec(keys.length),...keys,blockhash,shortvec(1),instruction]);
}
async function solRpc(url,method,params){const r=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),signal:AbortSignal.timeout(15000)});const b=await r.json().catch(()=>null);if(!r.ok||b?.error)throw new Error('Solana RPC '+method+' failed'+(b?.error?.message?': '+b.error.message:''));return b.result;}
async function usdcAccount(url,owner,mint){const r=await solRpc(url,'getTokenAccountsByOwner',[owner,{mint},{encoding:'jsonParsed',commitment:'confirmed'}]);const accounts=(r?.value||[]).filter(a=>a.account?.owner===TOKEN_PROGRAM&&a.account?.data?.parsed?.info?.mint===mint&&a.account.data.parsed.info.owner===owner&&a.account.data.parsed.info.state==='initialized');accounts.sort((a,b)=>BigInt(b.account.data.parsed.info.tokenAmount.amount)>BigInt(a.account.data.parsed.info.tokenAmount.amount)?1:-1);return accounts[0]||null;}
export async function prepareSolanaTransfer({recipient,units,env=process.env}){
 const {key,publicKey:owner}=solanaKey(env.SOLANA_PAYOUT_SECRET_KEY);
 const url=env.SOLANA_RPC_URL||env.USDC_SOLANA_RPC_URL;
 if(await solRpc(url,'getGenesisHash',[])!=='5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp')throw new Error('Solana RPC is not mainnet');
 const source=await usdcAccount(url,owner,OFFICIAL_USDC_SOLANA);
 if(!source||BigInt(source.account.data.parsed.info.tokenAmount.amount)<BigInt(units))throw new Error('Treasury USDC balance is too low');
 const destination=await usdcAccount(url,recipient,OFFICIAL_USDC_SOLANA);
 if(!destination)throw new Error('The Seller wallet has no USDC account yet; ask the Seller to receive any USDC once, or pay manually');
 const {value}=await solRpc(url,'getLatestBlockhash',[{commitment:'finalized'}]);
 const message=buildSolanaTransferMessage({owner,source:source.pubkey,destination:destination.pubkey,mint:OFFICIAL_USDC_SOLANA,units,decimals:6,recentBlockhash:value.blockhash});
 const signature=edSign(null,message,key);
 const wire=Buffer.concat([shortvec(1),signature,message]).toString('base64');
 return {transactionHash:base58Encode(signature),broadcast:async()=>{await solRpc(url,'sendTransaction',[wire,{encoding:'base64',preflightCommitment:'confirmed'}]);}};
}

export async function preparePayoutTransfer(provider,{recipient,units,nonce=null,env=process.env}){
 if(provider==='usdt_bep20')return prepareBep20Transfer({recipient,units,nonce,env});
 if(provider==='usdt_trc20')return prepareTrc20Transfer({recipient,units,env});
 if(provider==='usdc_solana')return prepareSolanaTransfer({recipient,units,env});
 throw new Error('Unsupported payout rail');
}
