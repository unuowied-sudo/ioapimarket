import test from 'node:test';
import assert from 'node:assert/strict';
import {buildLemonSqueezyCheckoutPayload,createLemonSqueezyCheckout,validateLemonSqueezyWalletOrder} from '../src/integrations/lemon-squeezy.js';

const base={storeId:'123',variantId:'456',amountMinor:2500,intentId:'123e4567-e89b-42d3-a456-426614174000',email:'buyer@example.com',redirectUrl:'https://market.example/marketplace?payment=complete',testMode:true};
const order=()=>({meta:{event_name:'order_created',custom_data:{wallet_topup_intent_id:base.intentId}},data:{type:'orders',id:'987654',attributes:{store_id:123,currency:'USD',status:'paid',refunded:false,refunded_at:null,test_mode:true,discount_total:0,first_order_item:{variant_id:456,price:2500}}}});

test('Lemon Squeezy checkout binds exact amount, variant, store and internal intent',()=>{
 const payload=buildLemonSqueezyCheckoutPayload(base);
 assert.equal(payload.data.attributes.custom_price,2500);
 assert.equal(payload.data.attributes.checkout_data.custom.wallet_topup_intent_id,base.intentId);
 assert.equal(payload.data.relationships.store.data.id,'123');
 assert.equal(payload.data.relationships.variant.data.id,'456');
 assert.equal(payload.data.attributes.test_mode,true);
});

test('Lemon Squeezy checkout rejects unsafe IDs, amount and redirect origins',()=>{
 assert.throws(()=>buildLemonSqueezyCheckoutPayload({...base,storeId:'1; DROP TABLE'}));
 assert.throws(()=>buildLemonSqueezyCheckoutPayload({...base,variantId:'9999999999999999'}));
 assert.throws(()=>buildLemonSqueezyCheckoutPayload({...base,amountMinor:999}));
 assert.throws(()=>buildLemonSqueezyCheckoutPayload({...base,redirectUrl:'javascript:alert(1)'}));
});

test('Lemon Squeezy API checkout accepts only its trusted hosted checkout URL',async()=>{
 const fake=async(url,options)=>({ok:true,json:async()=>({data:{type:'checkouts',id:'123e4567-e89b-42d3-a456-426614174001',attributes:{url:'https://store.lemonsqueezy.com/checkout/custom/abc'}}})});
 const result=await createLemonSqueezyCheckout({...base,apiKey:'a'.repeat(32),fetchImpl:fake});
 assert.match(result.checkoutUrl,/^https:\/\/store\.lemonsqueezy\.com\//);
 await assert.rejects(()=>createLemonSqueezyCheckout({...base,apiKey:'a'.repeat(32),fetchImpl:async()=>({ok:true,json:async()=>({data:{type:'checkouts',id:'123e4567-e89b-42d3-a456-426614174001',attributes:{url:'https://evil.example/checkout'}}})})}));
});

test('Lemon Squeezy paid USD order must match store, variant, price, intent and test mode',()=>{
 assert.deepEqual(validateLemonSqueezyWalletOrder(order(),{storeId:base.storeId,variantId:base.variantId,amountMinor:base.amountMinor,intentId:base.intentId,testMode:true}),{ok:true,orderId:'987654'});
 for(const mutate of [x=>x.meta.custom_data.wallet_topup_intent_id='other',x=>x.data.attributes.currency='EUR',x=>x.data.attributes.status='pending',x=>x.data.attributes.first_order_item.price=2499,x=>x.data.attributes.first_order_item.variant_id=999,x=>x.data.attributes.store_id=999,x=>x.data.attributes.discount_total=100,x=>x.data.attributes.test_mode=false]){
  const bad=order();mutate(bad);assert.equal(validateLemonSqueezyWalletOrder(bad,{storeId:base.storeId,variantId:base.variantId,amountMinor:base.amountMinor,intentId:base.intentId,testMode:true}).ok,false);
 }
});

test('Lemon Squeezy webhook order IDs use numeric JSON:API identifiers and permit unrefunded false',()=>{
 const payload=order();
 assert.deepEqual(validateLemonSqueezyWalletOrder(payload,{storeId:base.storeId,variantId:base.variantId,amountMinor:base.amountMinor,intentId:base.intentId,testMode:true}),{ok:true,orderId:'987654'});
 payload.data.id='not-a-numeric-order-id';
 assert.equal(validateLemonSqueezyWalletOrder(payload,{storeId:base.storeId,variantId:base.variantId,amountMinor:base.amountMinor,intentId:base.intentId,testMode:true}).reason,'invalid_order_event');
});
test('Lemon Squeezy rejects refunded orders and inconsistent order-item test mode',()=>{
 const refunded=order();refunded.data.attributes.refunded=true;
 assert.equal(validateLemonSqueezyWalletOrder(refunded,{storeId:base.storeId,variantId:base.variantId,amountMinor:base.amountMinor,intentId:base.intentId,testMode:true}).reason,'order_status_or_store_mismatch');
 const wrongMode=order();wrongMode.data.attributes.first_order_item.test_mode=false;
 assert.equal(validateLemonSqueezyWalletOrder(wrongMode,{storeId:base.storeId,variantId:base.variantId,amountMinor:base.amountMinor,intentId:base.intentId,testMode:true}).reason,'order_item_test_mode_mismatch');
});

test('Lemon Squeezy test mode can be verified from the order item when absent at order level',()=>{
 const payload=order();
 delete payload.data.attributes.test_mode;
 payload.data.attributes.first_order_item.test_mode=true;
 assert.deepEqual(validateLemonSqueezyWalletOrder(payload,{storeId:base.storeId,variantId:base.variantId,amountMinor:base.amountMinor,intentId:base.intentId,testMode:true}),{ok:true,orderId:'987654'});
});

test('Lemon Squeezy rejects an order when test/live mode evidence is missing',()=>{
 const payload=order();
 delete payload.data.attributes.test_mode;
 delete payload.data.attributes.first_order_item.test_mode;
 assert.equal(validateLemonSqueezyWalletOrder(payload,{storeId:base.storeId,variantId:base.variantId,amountMinor:base.amountMinor,intentId:base.intentId,testMode:true}).reason,'test_mode_mismatch');
});

test('Lemon Squeezy checkout uses the exact stored intent expiry and rejects stale expiry',()=>{
 const expiresAt=new Date(Date.now()+60000).toISOString();
 const payload=buildLemonSqueezyCheckoutPayload({...base,expiresAt});
 assert.equal(payload.data.attributes.expires_at,expiresAt);
 assert.throws(()=>buildLemonSqueezyCheckoutPayload({...base,expiresAt:new Date(Date.now()-1000).toISOString()}),/expiry must be in the future/);
});
