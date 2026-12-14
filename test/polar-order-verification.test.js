import test from 'node:test';
import assert from 'node:assert/strict';
import {fetchPolarOrder,fetchPolarProduct,verifyPolarPaidOrder,verifyPolarRecurringProduct} from '../src/integrations/polar.js';

const orderId='123e4567-e89b-42d3-a456-426614174010';
const intentId='123e4567-e89b-42d3-a456-426614174000';
const customerId='123e4567-e89b-42d3-a456-426614174001';
const productId='123e4567-e89b-42d3-a456-426614174002';
const checkoutId='123e4567-e89b-42d3-a456-426614174003';
const expected={orderId,intentId,customerId,productId,checkoutId,amountMinor:2500};
const paidOrder={id:orderId,status:'paid',paid:true,currency:'usd',subtotal_amount:2500,total_amount:2700,product_id:productId,checkout_id:checkoutId,metadata:{iom_payment_provider:'polar',iom_payment_intent_id:intentId},customer:{external_id:customerId}};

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

test('Polar paid-order verification binds paid status, exact base amount, product, checkout, Buyer and internal intent',()=>{
 assert.equal(verifyPolarPaidOrder(paidOrder,expected),true);
 assert.equal(verifyPolarPaidOrder({...paidOrder,total_amount:5000},expected),true); // Polar taxes may change total; wallet credit is the exact base subtotal.
 for(const patch of [
  {status:'pending'},{paid:false},{currency:'eur'},{subtotal_amount:2499},{product_id:'other'},
  {checkout_id:'other'},{metadata:{iom_payment_provider:'paypal',iom_payment_intent_id:intentId}},
  {metadata:{iom_payment_provider:'polar',iom_payment_intent_id:'other'}},
  {customer:{external_id:'other'}}
 ])assert.equal(verifyPolarPaidOrder({...paidOrder,...patch},expected),false);
 assert.equal(verifyPolarPaidOrder(paidOrder,{...expected,amountMinor:0}),false);
});

test('Polar subscription order verification binds the monthly or annual recurring interval',()=>{
 const monthly={...paidOrder,subscription:{recurring_interval:'month',recurring_interval_count:1}};
 assert.equal(verifyPolarPaidOrder(monthly,{...expected,expectedRecurringInterval:'month'}),true);
 assert.equal(verifyPolarPaidOrder(monthly,{...expected,expectedRecurringInterval:'year'}),false);
 assert.equal(verifyPolarPaidOrder({...monthly,subscription:{recurring_interval:'month',recurring_interval_count:12}},{...expected,expectedRecurringInterval:'month'}),false);
});

test('Polar direct subscriptions can use low prices while wallet checkout keeps its higher minimum',()=>{
 assert.equal(verifyPolarPaidOrder({...paidOrder,subtotal_amount:1,subscription:{recurring_interval:'month',recurring_interval_count:1}},{...expected,amountMinor:1,minimumAmountMinor:1,expectedRecurringInterval:'month'}),true);
 assert.equal(verifyPolarPaidOrder({...paidOrder,subtotal_amount:1,subscription:{recurring_interval:'month',recurring_interval_count:1}},{...expected,amountMinor:1,expectedRecurringInterval:'month'}),false);
});

test('Polar recurring product configuration must be active, custom-priced USD, and match the requested cadence',()=>{
 const product={id:productId,is_recurring:true,is_archived:false,visibility:'public',recurring_interval:'month',recurring_interval_count:1,prices:[{amount_type:'custom',price_currency:'usd',is_archived:false}]};
 assert.equal(verifyPolarRecurringProduct(product,{productId,interval:'month'}),true);
 assert.equal(verifyPolarRecurringProduct(product,{productId,interval:'year'}),false);
 assert.equal(verifyPolarRecurringProduct({...product,is_archived:true},{productId,interval:'month'}),false);
 assert.equal(verifyPolarRecurringProduct({...product,prices:[{amount_type:'fixed',price_currency:'usd'}]},{productId,interval:'month'}),false);
 assert.equal(verifyPolarRecurringProduct({...product,recurring_interval_count:12},{productId,interval:'month'}),false);
});

test('Polar product lookup uses only the official HTTPS product endpoint and rejects mismatched IDs',async()=>{
 let called=false;
 const product={id:productId,is_recurring:true,is_archived:false,visibility:'public',recurring_interval:'month',recurring_interval_count:1,prices:[{amount_type:'custom',price_currency:'usd'}]};
 const result=await fetchPolarProduct({accessToken:'p'.repeat(32),productId,fetchImpl:async(url,options)=>{
  called=true;assert.equal(url,'https://api.polar.sh/v1/products/'+productId);assert.equal(options.method,'GET');assert.equal(options.redirect,'error');return {ok:true,json:async()=>product};
 }});
 assert.equal(called,true);assert.equal(result.id,productId);
 await assert.rejects(()=>fetchPolarProduct({accessToken:'p'.repeat(32),productId,apiBaseUrl:'https://evil.example',fetchImpl:async()=>{throw new Error('must not call');}}));
 await assert.rejects(()=>fetchPolarProduct({accessToken:'p'.repeat(32),productId,fetchImpl:async()=>({ok:true,json:async()=>({...product,id:checkoutId})})}));
});
