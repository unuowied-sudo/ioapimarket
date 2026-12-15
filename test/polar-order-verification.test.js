import test from 'node:test';
import assert from 'node:assert/strict';
import {fetchPolarOrder,verifyPolarPaidOrder} from '../src/integrations/polar.js';

const orderId='123e4567-e89b-42d3-a456-426614174010';
const intentId='123e4567-e89b-42d3-a456-426614174000';
const customerId='123e4567-e89b-42d3-a456-426614174001';
const productId='123e4567-e89b-42d3-a456-426614174002';
const checkoutId='123e4567-e89b-42d3-a456-426614174003';
const expected={orderId,intentId,customerId,productId,checkoutId,amountMinor:2500};
const paidOrder={id:orderId,status:'paid',paid:true,currency:'usd',subtotal_amount:2500,discount_amount:0,net_amount:2500,tax_amount:200,total_amount:2700,applied_balance_amount:0,due_amount:0,refunded_amount:0,refunded_tax_amount:0,platform_fee_amount:125,platform_fee_currency:'usd',product_id:productId,checkout_id:checkoutId,subscription_id:'123e4567-e89b-42d3-a456-426614174004',billing_reason:'subscription_create',items:[{product_price_id:'123e4567-e89b-42d3-a456-426614174005',amount:2500,proration:false}],customer_id:'123e4567-e89b-42d3-a456-426614174006',metadata:{iom_payment_provider:'polar',iom_payment_intent_id:intentId},customer:{id:'123e4567-e89b-42d3-a456-426614174006',external_id:customerId}};

test('Polar order lookup calls only the official HTTPS API with a bearer token and rejects redirects',async()=>{
 let called=false;
 const order=await fetchPolarOrder({accessToken:'p'.repeat(32),orderId,fetchImpl:async(url,options)=>{
  called=true;assert.equal(url,'https://api.polar.sh/v1/orders/'+orderId);assert.equal(options.method,'GET');assert.equal(options.redirect,'error');assert.equal(options.headers.authorization,'Bearer '+'p'.repeat(32));
  return {ok:true,json:async()=>paidOrder};
 }});
 assert.equal(called,true);assert.equal(order.id,orderId);
 await assert.rejects(()=>fetchPolarOrder({accessToken:'p'.repeat(32),orderId,apiBaseUrl:'https://evil.example',fetchImpl:async()=>{throw new Error('must not call');}}));
 await assert.rejects(()=>fetchPolarOrder({accessToken:'p'.repeat(32),orderId:'bad',fetchImpl:async()=>{throw new Error('must not call');}}));
 await assert.rejects(()=>fetchPolarOrder({accessToken:'p'.repeat(32),orderId,fetchImpl:async()=>({ok:true,json:async()=>({...paidOrder,id:checkoutId})})}));
});

test('Polar paid-order verification uses documented line-item price identity and rejects incomplete settlement evidence',()=>{
 const marketplaceExpected={...expected,priceId:'123e4567-e89b-42d3-a456-426614174005',subscriptionId:paidOrder.subscription_id,billingReason:'subscription_create'};
 assert.equal(verifyPolarPaidOrder(paidOrder,marketplaceExpected),true);
 assert.equal(verifyPolarPaidOrder({...paidOrder,tax_amount:2500,total_amount:5000},marketplaceExpected),true); // Tax-inclusive total may exceed the fixed base price.
 for(const patch of [
  {status:'pending'},{paid:false},{currency:'eur'},{subtotal_amount:2499},{discount_amount:1},{net_amount:2499},
  {due_amount:1},{refunded_amount:1},{tax_amount:-1},{total_amount:2699},{refunded_tax_amount:1},{platform_fee_amount:-1},{platform_fee_currency:'eur'},{applied_balance_amount:'0'},{product_id:'other'},{checkout_id:'other'},{subscription_id:'other'},
  {billing_reason:'subscription_cycle'},{items:[{...paidOrder.items[0],product_price_id:'other'}]},
  {items:[{...paidOrder.items[0],amount:2499}]},{items:[paidOrder.items[0],paidOrder.items[0]]},
  {items:[{...paidOrder.items[0],proration:true}]},
  {metadata:{iom_payment_provider:'paypal',iom_payment_intent_id:intentId}},
  {metadata:{iom_payment_provider:'polar',iom_payment_intent_id:'other'}},
  {customer:{...paidOrder.customer,external_id:'other'}},
  {customer_id:'123e4567-e89b-42d3-a456-426614174007'}
 ])assert.equal(verifyPolarPaidOrder({...paidOrder,...patch},marketplaceExpected),false);
 assert.equal(verifyPolarPaidOrder(paidOrder,{...expected,amountMinor:0}),false);
 // Legacy non-marketplace Polar wallet top-ups do not require subscription line-item fields.
 const legacyOrder={...paidOrder,items:undefined,subscription_id:null,billing_reason:'purchase'};
 assert.equal(verifyPolarPaidOrder(legacyOrder,expected),true);
});
