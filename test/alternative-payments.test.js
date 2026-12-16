import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyBep20Receipt, verifySolanaTokenTransaction, verifyTrc20Receipt, tronAddressHex, amountMinorToTokenUnits, uniqueStablecoinAmount, createPayPalOrder, getPayPalApiBase } from '../src/marketplace/alternative-payments.js';

const contract='0x55d398326f99059ff775485246999027b3197955';
const recipient='0x1111111111111111111111111111111111111111';
const topic='0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const recipientTopic='0x'+recipient.slice(2).padStart(64,'0');

test('validates exact BEP20 token contract, recipient and amount',()=>{
 const receipt={status:'0x1',logs:[{address:contract,topics:[topic,'0x'+'2'.repeat(64),recipientTopic],data:'0x2710'}]};
 assert.equal(verifyBep20Receipt(receipt,{contractAddress:contract,recipientAddress:recipient,expectedUnits:'10000'}),true);
 assert.equal(verifyBep20Receipt(receipt,{contractAddress:contract,recipientAddress:recipient,expectedUnits:'10001'}),false);
 assert.equal(verifyBep20Receipt({...receipt,status:'0x0'},{contractAddress:contract,recipientAddress:recipient,expectedUnits:'10000'}),false);
});
test('validates Solana finalized token balance delta by mint and owner',()=>{
 const tx={meta:{err:null,preTokenBalances:[{mint:'mint1',owner:'wallet1',uiTokenAmount:{amount:'100'}}],postTokenBalances:[{mint:'mint1',owner:'wallet1',uiTokenAmount:{amount:'1100'}}]}};
 assert.equal(verifySolanaTokenTransaction(tx,{mintAddress:'mint1',recipientOwner:'wallet1',expectedUnits:'1000'}),true);
 assert.equal(verifySolanaTokenTransaction(tx,{mintAddress:'mint2',recipientOwner:'wallet1',expectedUnits:'1000'}),false);
});
test('converts stablecoin minor amount to raw units and adds unique dust',()=>{
 assert.equal(amountMinorToTokenUnits(1000,6),'10000000');
 const a=uniqueStablecoinAmount(1000,6);
 assert.equal(BigInt(a.units)>10000000n,true);
 assert.match(a.display,/^10\.[0-9]{6}$/);
});

test('verifies exact TRC20 contract, recipient, successful solidified receipt and amount',()=>{
 const contract='41'+'22'.repeat(20),recipient='41'+'11'.repeat(20);
 const info={id:'a'.repeat(64),receipt:{result:'SUCCESS'},log:[{address:contract.slice(2),topics:[topic,'0x'+'2'.repeat(64),'0x'+recipient.slice(2).padStart(64,'0')],data:'0x'+'0'.repeat(60)+'2710'}]};
 assert.equal(verifyTrc20Receipt(info,{contractAddress:contract,recipientAddress:recipient,expectedUnits:'10000'}),true);
 assert.equal(verifyTrc20Receipt(info,{contractAddress:contract,recipientAddress:recipient,expectedUnits:'10001'}),false);
 assert.equal(verifyTrc20Receipt({...info,receipt:{result:'FAILED'}},{contractAddress:contract,recipientAddress:recipient,expectedUnits:'10000'}),false);
 assert.equal(verifyTrc20Receipt(info,{contractAddress:'41'+'33'.repeat(20),recipientAddress:recipient,expectedUnits:'10000'}),false);
});

test('outgoing BEP20 verifier binds the transfer to the configured treasury sender',()=>{
 const sender='0x'+'2'.repeat(40),senderTopic='0x'+sender.slice(2).padStart(64,'0');
 const receipt={status:'0x1',logs:[{address:contract,topics:[topic,senderTopic,recipientTopic],data:'0x2710'}]};
 assert.equal(verifyBep20Receipt(receipt,{contractAddress:contract,recipientAddress:recipient,senderAddress:sender,expectedUnits:'10000'}),true);
 assert.equal(verifyBep20Receipt(receipt,{contractAddress:contract,recipientAddress:recipient,senderAddress:'0x'+'3'.repeat(40),expectedUnits:'10000'}),false);
});
test('outgoing Solana verifier requires exact treasury debit and destination credit',()=>{
 const tx={meta:{err:null,preTokenBalances:[{mint:'mint1',owner:'wallet1',uiTokenAmount:{amount:'1000'}},{mint:'mint1',owner:'treasury',uiTokenAmount:{amount:'5000'}}],postTokenBalances:[{mint:'mint1',owner:'wallet1',uiTokenAmount:{amount:'2000'}},{mint:'mint1',owner:'treasury',uiTokenAmount:{amount:'4000'}}]}};
 assert.equal(verifySolanaTokenTransaction(tx,{mintAddress:'mint1',recipientOwner:'wallet1',senderOwner:'treasury',expectedUnits:'1000'}),true);
 assert.equal(verifySolanaTokenTransaction(tx,{mintAddress:'mint1',recipientOwner:'wallet1',senderOwner:'other',expectedUnits:'1000'}),false);
});

test('pins the official Tether USDT TRC20 contract address',()=>{
 assert.equal(tronAddressHex('TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'),'a614f803b6fd780986a42c78ec9c7f77e6ded13c');
});
test('TRC20 indexed sender and recipient topics must be canonical ABI-padded addresses',()=>{
 const tronContract='41'+'22'.repeat(20),tronRecipient='41'+'11'.repeat(20),sender='41'+'33'.repeat(20);
 const recipientTopic='0x'+tronRecipient.slice(2).padStart(64,'0');
 const senderTopic='0x'+sender.slice(2).padStart(64,'0');
 const info={id:'a'.repeat(64),receipt:{result:'SUCCESS'},log:[{address:tronContract.slice(2),topics:[topic,senderTopic,recipientTopic],data:'0x'+'0'.repeat(60)+'2710'}]};
 assert.equal(verifyTrc20Receipt(info,{contractAddress:tronContract,recipientAddress:tronRecipient,senderAddress:sender,expectedUnits:'10000'}),true);
 const malformedRecipient={...info,log:[{...info.log[0],topics:[topic,senderTopic,'0x1'+recipientTopic.slice(2)]}]};
 assert.equal(verifyTrc20Receipt(malformedRecipient,{contractAddress:tronContract,recipientAddress:tronRecipient,senderAddress:sender,expectedUnits:'10000'}),false);
 const malformedSender={...info,log:[{...info.log[0],topics:[topic,'0x1'+senderTopic.slice(2),recipientTopic]}]};
 assert.equal(verifyTrc20Receipt(malformedSender,{contractAddress:tronContract,recipientAddress:tronRecipient,senderAddress:sender,expectedUnits:'10000'}),false);
 const shortRecipient={...info,log:[{...info.log[0],topics:[topic,senderTopic,'0x'+tronRecipient.slice(2)]}]};
 assert.equal(verifyTrc20Receipt(shortRecipient,{contractAddress:tronContract,recipientAddress:tronRecipient,senderAddress:sender,expectedUnits:'10000'}),false);
});
test('outgoing TRC20 verifier binds the transfer to the configured treasury sender',()=>{
 const tronContract='41'+'22'.repeat(20),tronRecipient='41'+'11'.repeat(20),sender='41'+'33'.repeat(20),senderTopic='0x'+sender.slice(2).padStart(64,'0');
 const info={id:'a'.repeat(64),receipt:{result:'SUCCESS'},log:[{address:tronContract.slice(2),topics:[topic,senderTopic,'0x'+tronRecipient.slice(2).padStart(64,'0')],data:'0x'+'0'.repeat(60)+'2710'}]};
 assert.equal(verifyTrc20Receipt(info,{contractAddress:tronContract,recipientAddress:tronRecipient,senderAddress:sender,expectedUnits:'10000'}),true);
 assert.equal(verifyTrc20Receipt(info,{contractAddress:tronContract,recipientAddress:tronRecipient,senderAddress:'41'+'44'.repeat(20),expectedUnits:'10000'}),false);
});

test('PayPal checkout binds signed return and cancel URLs to the internal payment intent',async()=>{
 process.env.PAYPAL_CLIENT_ID='test-client';process.env.PAYPAL_CLIENT_SECRET='test-secret';process.env.PAYPAL_ENV='sandbox';process.env.APP_PUBLIC_URL='https://market.example';
 const calls=[];const fetchImpl=async(url,options)=>{
  calls.push({url,options});
  if(String(url).endsWith('/v1/oauth2/token'))return {ok:true,json:async()=>({access_token:'access-token'})};
  return {ok:true,json:async()=>({id:'ORDER-12345678',links:[{rel:'approve',href:'https://www.sandbox.paypal.com/checkoutnow?token=ORDER-12345678'}]})};
 };
 const referenceId='123e4567-e89b-42d3-a456-426614174000';
 const result=await createPayPalOrder({amountMinor:2500,referenceId,fetchImpl});
 assert.equal(result.orderId,'ORDER-12345678');
 const request=JSON.parse(calls[1].options.body);
 assert.equal(request.purchase_units[0].reference_id,referenceId);
 assert.equal(request.application_context.return_url,'https://market.example/marketplace?paypal=return&intent='+referenceId);
 assert.equal(request.application_context.cancel_url,'https://market.example/marketplace?paypal=cancel&intent='+referenceId);
 assert.equal(request.application_context.shipping_preference,'NO_SHIPPING');
});

test('PayPal live mode accepts both canonical PAYPAL_ENV and deployed PAYPAL_MODE settings',()=>{
 assert.equal(getPayPalApiBase({PAYPAL_ENV:'live'}),'https://api-m.paypal.com');
 assert.equal(getPayPalApiBase({PAYPAL_MODE:'live'}),'https://api-m.paypal.com');
 assert.equal(getPayPalApiBase({PAYPAL_MODE:'sandbox'}),'https://api-m.sandbox.paypal.com');
 assert.equal(getPayPalApiBase({}),'https://api-m.sandbox.paypal.com');
});
