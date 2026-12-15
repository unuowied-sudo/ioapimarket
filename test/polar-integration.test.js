import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {buildPolarCheckoutPayload,createPolarCheckout,ensurePolarCustomer,createPolarCustomerPortalSession,buildPolarProductPayload,listPolarProducts,createPolarProduct,publishPolarCatalogProduct,withPolarCatalogAdvisoryLock,fetchPolarSubscription,verifyPolarSubscriptionSnapshot,persistPolarCatalogDraft,persistPolarSubscriptionSnapshot,ingestPolarUsageEvent,verifyPolarWebhook,polarWebhookEventIdentity,polarWebhookPayloadHash,verifyPolarPaidOrder} from '../src/integrations/polar.js';

const intentId='123e4567-e89b-42d3-a456-426614174000';
const customerId='123e4567-e89b-42d3-a456-426614174001';
const productId='123e4567-e89b-42d3-a456-426614174002';
const input={productId,amountMinor:2500,intentId,customerId,email:'buyer@example.com',successUrl:'https://market.example/marketplace?payment=complete',returnUrl:'https://market.example/marketplace'};

test('Polar checkout payload binds exact amount, product, buyer, and internal intent',()=>{
 const payload=buildPolarCheckoutPayload(input);
 assert.deepEqual(payload.products,[productId]);
 assert.equal(payload.amount,2500);
 assert.equal(payload.currency,'usd');
 assert.equal(payload.allow_discount_codes,false);
 assert.equal(payload.external_customer_id,customerId);
 assert.equal(payload.metadata.iom_payment_intent_id,intentId);
 assert.equal(payload.metadata.iom_payment_provider,'polar');
 assert.match(payload.success_url,/checkout_id=\{CHECKOUT_ID\}/);
});

test('Polar checkout rejects malformed IDs, amounts, email, and unsafe redirects',()=>{
 for(const patch of [{productId:'x'},{intentId:'not-uuid'},{customerId:'x'},{amountMinor:999},{amountMinor:100000000},{amountMinor:1000000000},{email:'bad'},{successUrl:'javascript:alert(1)'},{returnUrl:'https://x.example/#frag'}])
  assert.throws(()=>buildPolarCheckoutPayload({...input,...patch}));
});

test('Polar checkout API accepts only verified official Polar checkout URLs and matching amounts',async()=>{
 const fake=async(url,options)=>{
  assert.equal(url,'https://api.polar.sh/v1/checkouts');
  const payload=JSON.parse(options.body);
  assert.equal(payload.amount,2500);
  return {ok:true,json:async()=>({id:'123e4567-e89b-42d3-a456-426614174003',url:'https://buy.polar.sh/checkout/abc',status:'open',currency:'usd',amount:2500,product_id:productId})};
 };
 const result=await createPolarCheckout({...input,accessToken:'p'.repeat(32),fetchImpl:fake});
 assert.equal(result.checkoutId,'123e4567-e89b-42d3-a456-426614174003');
 await assert.rejects(()=>createPolarCheckout({...input,accessToken:'p'.repeat(32),fetchImpl:async()=>({ok:true,json:async()=>({id:'123e4567-e89b-42d3-a456-426614174003',url:'https://evil.example/checkout',status:'open',currency:'usd',amount:2500,product_id:productId})})}));
 await assert.rejects(()=>createPolarCheckout({...input,accessToken:'p'.repeat(32),fetchImpl:async()=>({ok:true,json:async()=>({id:'123e4567-e89b-42d3-a456-426614174003',url:'https://buy.polar.sh/checkout/abc',status:'open',currency:'usd',amount:1,product_id:productId})})}));
});


test('Polar fixed-price checkout uses the catalog price and never sends a custom amount override',async()=>{
 const priceId='123e4567-e89b-42d3-a456-426614174004';
 const payload=buildPolarCheckoutPayload({...input,priceId});
 assert.deepEqual(payload.products,[productId]);
 assert.equal(Object.hasOwn(payload,'amount'),false);
 const result=await createPolarCheckout({...input,priceId,accessToken:'p'.repeat(32),fetchImpl:async(url,options)=>{
  const sent=JSON.parse(options.body);
  assert.equal(options.redirect,'error');
  assert.deepEqual(sent.products,[productId]);
  assert.equal(Object.hasOwn(sent,'amount'),false);
  return {ok:true,json:async()=>({id:'123e4567-e89b-42d3-a456-426614174005',url:'https://buy.polar.sh/checkout/fixed',status:'open',currency:'usd',amount:2500,product_id:productId,product_price_id:priceId})};
 }});
 assert.equal(result.checkoutId,'123e4567-e89b-42d3-a456-426614174005');
 await assert.rejects(()=>createPolarCheckout({...input,priceId,accessToken:'p'.repeat(32),fetchImpl:async()=>({ok:true,json:async()=>({id:'123e4567-e89b-42d3-a456-426614174005',url:'https://buy.polar.sh/checkout/fixed',status:'open',currency:'usd',amount:2500,product_id:productId,product_price_id:'123e4567-e89b-42d3-a456-426614174006'})})}),/fixed price/);
});

test('Polar paid-order verification reads fixed price from documented order line items',()=>{
 const priceId='123e4567-e89b-42d3-a456-426614174004';
 const polarCustomerId='123e4567-e89b-42d3-a456-426614174009';
 const subscriptionId='123e4567-e89b-42d3-a456-426614174010';
 const order={id:'123e4567-e89b-42d3-a456-426614174007',status:'paid',paid:true,currency:'usd',subtotal_amount:2500,discount_amount:0,net_amount:2500,tax_amount:200,total_amount:2700,applied_balance_amount:0,due_amount:0,refunded_amount:0,refunded_tax_amount:0,platform_fee_amount:125,platform_fee_currency:'usd',product_id:productId,checkout_id:'123e4567-e89b-42d3-a456-426614174008',subscription_id:subscriptionId,billing_reason:'subscription_create',items:[{product_price_id:priceId,amount:2500,proration:false}],customer_id:polarCustomerId,metadata:{iom_payment_provider:'polar',iom_payment_intent_id:intentId},customer:{id:polarCustomerId,external_id:customerId}};
 const args={orderId:order.id,intentId,customerId,productId,priceId,checkoutId:order.checkout_id,amountMinor:2500,subscriptionId,billingReason:'subscription_create'};
 assert.equal(verifyPolarPaidOrder(order,args),true);
 assert.equal(verifyPolarPaidOrder({...order,items:[{...order.items[0],product_price_id:'123e4567-e89b-42d3-a456-426614174006'}]},args),false);
 assert.equal(verifyPolarPaidOrder({...order,refunded_amount:1},args),false);
 assert.equal(verifyPolarPaidOrder({...order,subscription_id:'123e4567-e89b-42d3-a456-426614174011'},args),false);
});


test('Polar usage event ingestion binds a stable Buyer and event ID and accepts provider duplicate acknowledgement',async()=>{
 const eventId='123e4567-e89b-42d3-a456-426614174010';
 const externalCustomerId='123e4567-e89b-42d3-a456-426614174011';
 const result=await ingestPolarUsageEvent({accessToken:'p'.repeat(32),eventId,externalCustomerId,metadata:{listing_id:'123e4567-e89b-42d3-a456-426614174012',outcome:'success'},fetchImpl:async(url,options)=>{
  assert.equal(url,'https://api.polar.sh/v1/events/ingest');
  const payload=JSON.parse(options.body);
  assert.equal(payload.events.length,1);
  assert.equal(payload.events[0].name,'ioapimarket.api_call.completed');
  assert.equal(payload.events[0].external_id,eventId);
  assert.equal(payload.events[0].external_customer_id,externalCustomerId);
  assert.equal(payload.events[0].metadata.outcome,'success');
  assert.equal(options.redirect,'error');
  return {ok:true,json:async()=>({inserted:0,duplicates:1})};
 }});
 assert.deepEqual(result,{inserted:false,duplicate:true});
});

test('Polar usage ingestion rejects unsafe identity, timestamps, metadata and noncanonical API origins',async()=>{
 const base={accessToken:'p'.repeat(32),eventId:'123e4567-e89b-42d3-a456-426614174010',externalCustomerId:'123e4567-e89b-42d3-a456-426614174011'};
 await assert.rejects(()=>ingestPolarUsageEvent({...base,eventId:'not-a-uuid'}),/stable event and Buyer UUIDs/);
 await assert.rejects(()=>ingestPolarUsageEvent({...base,timestamp:'invalid'}),/timestamp is invalid/);
 await assert.rejects(()=>ingestPolarUsageEvent({...base,metadata:[]} ),/metadata must be an object/);
 await assert.rejects(()=>ingestPolarUsageEvent({...base,apiBaseUrl:'https://attacker.example'}),/official production API origin/);
 await assert.rejects(()=>ingestPolarUsageEvent({...base,metadata:{payload:'x'.repeat(9000)}}),/metadata exceeds/);
});

test('Polar usage ingestion treats ambiguous provider responses as reconciliation failures',async()=>{
 await assert.rejects(()=>ingestPolarUsageEvent({accessToken:'p'.repeat(32),eventId:'123e4567-e89b-42d3-a456-426614174010',externalCustomerId:'123e4567-e89b-42d3-a456-426614174011',fetchImpl:async()=>({ok:true,json:async()=>({inserted:0,duplicates:0})})}),/exactly one inserted or duplicate/);
 await assert.rejects(()=>ingestPolarUsageEvent({accessToken:'p'.repeat(32),eventId:'123e4567-e89b-42d3-a456-426614174010',externalCustomerId:'123e4567-e89b-42d3-a456-426614174011',fetchImpl:async()=>({ok:false,status:503,json:async()=>({detail:'temporary'})})}),error=>error.providerStatus===503);
});

function headersFor(rawBody,secret,id='msg_123',timestamp=String(1790035200),standard=false){
 const key=standard?Buffer.from(secret.slice(6),'base64'):Buffer.from(secret,'utf8');
 const signature=createHmac('sha256',key).update(id+'.'+timestamp+'.'+rawBody).digest('base64');
 return {'webhook-id':id,'webhook-timestamp':timestamp,'webhook-signature':'v1,'+signature};
}

test('verifies Polar legacy raw-body HMAC with the full whsec secret',()=>{
 const raw='{"foo":"bar"}',secret='whsec_legacyPolarToken',headers=headersFor(raw,secret);
 assert.equal(verifyPolarWebhook(raw,headers,secret,{now:1790035200}),true);
 assert.equal(verifyPolarWebhook(raw+' ',headers,secret,{now:1790035200}),false);
 assert.equal(verifyPolarWebhook(raw,headers,'whsec_wrongPolarToken',{now:1790035200}),false);
});

test('verifies legacy Polar endpoint secrets using the polar_whs_ prefix',()=>{
 const raw='{"legacy":true}',secret='polar_whs_legacySigningSecretValue';
 const headers=headersFor(raw,secret,'msg_legacy','1790035200');
 assert.equal(verifyPolarWebhook(raw,headers,secret,{now:1790035200}),true);
});

test('verifies Polar Standard Webhooks key format and supports multiple v1 signatures',()=>{
 const key=Buffer.from('0123456789abcdef0123456789abcdef');
 const secret='whsec_'+key.toString('base64');
 const raw='{"order":"paid"}',headers=headersFor(raw,secret,'msg_456','1790035200',true);
 headers['webhook-signature']='v0,invalid '+headers['webhook-signature'];
 assert.equal(verifyPolarWebhook(raw,headers,secret,{now:1790035200}),true);
});

test('Polar webhook rejects missing headers, stale timestamps, malformed signatures and oversized replay windows',()=>{
 const raw='{}',secret='whsec_legacyPolarToken',headers=headersFor(raw,secret);
 assert.equal(verifyPolarWebhook(raw,{},secret,{now:1790035200}),false);
 assert.equal(verifyPolarWebhook(raw,{...headers,'webhook-timestamp':'1'},secret,{now:1790035200}),false);
 assert.equal(verifyPolarWebhook(raw,{...headers,'webhook-signature':'v1,not-base64!'},secret,{now:1790035200}),false);
 assert.equal(verifyPolarWebhook(raw,headers,secret,{now:1790035200,toleranceSeconds:9999}),false);
});

test('Polar webhook event identity is the delivery ID and payload hashes preserve exact bytes',()=>{
 const headers={'webhook-id':'msg_123'};
 assert.equal(polarWebhookEventIdentity(headers),'msg_123');
 assert.equal(polarWebhookEventIdentity({}),null);
 assert.notEqual(polarWebhookPayloadHash('{"a":1}'),polarWebhookPayloadHash('{ "a":1}'));
});


test('Polar customer sync retrieves an existing customer by stable Buyer external ID',async()=>{
 const calls=[];
 const result=await ensurePolarCustomer({accessToken:'p'.repeat(32),externalId:customerId,email:'buyer@example.com',fetchImpl:async(url,options)=>{
  calls.push({url,options});
  return {ok:true,status:200,json:async()=>({id:'123e4567-e89b-42d3-a456-426614174099',external_id:customerId,email:'buyer@example.com',deleted_at:null})};
 }});
 assert.equal(calls.length,1);
 assert.equal(calls[0].url,'https://api.polar.sh/v1/customers/external/'+customerId);
 assert.equal(result.externalId,customerId);
 assert.equal(result.email,'buyer@example.com');
});

test('Polar customer sync creates a missing customer and handles a concurrent create safely',async()=>{
 let lookup=0,created=0;
 const result=await ensurePolarCustomer({accessToken:'p'.repeat(32),externalId:customerId,email:'buyer@example.com',name:'Buyer',fetchImpl:async(url,options)=>{
  if(options.method==='GET'){
   lookup++;
   if(lookup===1)return {ok:false,status:404};
   return {ok:true,status:200,json:async()=>({id:'123e4567-e89b-42d3-a456-426614174099',external_id:customerId,email:'buyer@example.com',deleted_at:null})};
  }
  created++;
  assert.equal(url,'https://api.polar.sh/v1/customers/');
  const payload=JSON.parse(options.body);
  assert.equal(payload.external_id,customerId);
  assert.equal(payload.type,'individual');
  return {ok:false,status:409};
 }});
 assert.equal(created,1);
 assert.equal(lookup,2);
 assert.equal(result.customerId,'123e4567-e89b-42d3-a456-426614174099');
});

test('Polar customer sync rejects identity/email mismatch, deleted records, and non-Polar API origins',async()=>{
 const fake=async()=>({ok:true,status:200,json:async()=>({id:'123e4567-e89b-42d3-a456-426614174099',external_id:customerId,email:'other@example.com',deleted_at:null})});
 await assert.rejects(()=>ensurePolarCustomer({accessToken:'p'.repeat(32),externalId:customerId,email:'buyer@example.com',fetchImpl:fake}),/email differs/);
 await assert.rejects(()=>ensurePolarCustomer({accessToken:'p'.repeat(32),externalId:customerId,email:'buyer@example.com',apiBaseUrl:'https://evil.example',fetchImpl:fake}),/official production API origin/);
 await assert.rejects(()=>ensurePolarCustomer({accessToken:'p'.repeat(32),externalId:'not-a-uuid',email:'buyer@example.com',fetchImpl:fake}),/Buyer UUID/);
});


test('Polar customer portal session is bound to the expected customer and trusted Polar URL',async()=>{
 const result=await createPolarCustomerPortalSession({accessToken:'p'.repeat(32),customerId:'123e4567-e89b-42d3-a456-426614174099',returnUrl:'https://market.example/marketplace',fetchImpl:async(url,options)=>{
  assert.equal(url,'https://api.polar.sh/v1/customer-sessions/');
  assert.equal(options.method,'POST');
  assert.deepEqual(JSON.parse(options.body),{customer_id:'123e4567-e89b-42d3-a456-426614174099',return_url:'https://market.example/marketplace'});
  return {ok:true,json:async()=>({customer_id:'123e4567-e89b-42d3-a456-426614174099',token:'opaque-session-token',expires_at:'2027-01-01T00:00:00Z',customer_portal_url:'https://polar.sh/customer-portal/session/opaque'})};
 }});
 assert.equal(result.portalUrl,'https://polar.sh/customer-portal/session/opaque');
 assert.equal(result.expiresAt,'2027-01-01T00:00:00Z');
});

test('Polar portal rejects cross-customer, malformed, and untrusted redirects',async()=>{
 const input={accessToken:'p'.repeat(32),customerId:'123e4567-e89b-42d3-a456-426614174099',returnUrl:'https://market.example/marketplace'};
 await assert.rejects(()=>createPolarCustomerPortalSession({...input,fetchImpl:async()=>({ok:true,json:async()=>({customer_id:'123e4567-e89b-42d3-a456-426614174000',token:'x',expires_at:'2027-01-01T00:00:00Z',customer_portal_url:'https://polar.sh/session/x'})})}),/does not match/);
 await assert.rejects(()=>createPolarCustomerPortalSession({...input,fetchImpl:async()=>({ok:true,json:async()=>({customer_id:input.customerId,token:'x',expires_at:'2027-01-01T00:00:00Z',customer_portal_url:'https://evil.example/session/x'})})}),/untrusted/);
 await assert.rejects(()=>createPolarCustomerPortalSession({...input,returnUrl:'http://market.example/marketplace',fetchImpl:async()=>{throw new Error('must not call provider')}}),/HTTPS/);
});


const catalogInput={catalogKey:'skill-basic-monthly-v1',name:'Skill Basic Monthly',description:'Basic monthly Skill subscription',prices:[{amount_type:'fixed',price_currency:'usd',price_amount:1900}],recurringInterval:'month',recurringIntervalCount:1,visibility:'draft',metadata:{iom_tier:'basic',iom_catalog_version:1}};

test('Polar product payload creates a versioned draft monthly/yearly or one-time catalog price',()=>{
 const payload=buildPolarProductPayload(catalogInput);
 assert.equal(payload.visibility,'draft');
 assert.equal(payload.recurring_interval,'month');
 assert.equal(payload.recurring_interval_count,1);
 assert.equal(payload.prices[0].price_amount,1900);
 assert.equal(payload.metadata.iom_catalog_key,catalogInput.catalogKey);
 assert.equal(payload.metadata.iom_catalog_version,1);
 assert.equal(buildPolarProductPayload({...catalogInput,catalogKey:'skill-pro-yearly-v1',recurringInterval:'year'}).recurring_interval,'year');
 const once=buildPolarProductPayload({...catalogInput,catalogKey:'skill-once-v1',recurringInterval:null});
 assert.equal(Object.hasOwn(once,'recurring_interval'),false);
 assert.equal(Object.hasOwn(once,'recurring_interval_count'),false);
});

test('Polar catalog rejects unsafe or ambiguous pricing and public auto-publishing',()=>{
 for(const patch of [
  {catalogKey:'bad key'}, {name:'x'}, {prices:[]}, {prices:[{amount_type:'fixed',price_amount:0}]},
  {prices:[{amount_type:'custom',price_currency:'usd'}]}, {prices:[{amount_type:'fixed',price_currency:'eur',price_amount:100}]},
  {recurringInterval:'weekly'}, {recurringIntervalCount:0}, {visibility:'public'}, {visibility:'private'},
  {metadata:{['x'.repeat(41)]:'bad'}}, {metadata:{x:{nested:true}}}
 ]) assert.throws(()=>buildPolarProductPayload({...catalogInput,...patch}));
});

test('Polar product listing validates pagination and provider product records',async()=>{
 const product={id:'123e4567-e89b-42d3-a456-426614174099',prices:[],metadata:{iom_catalog_key:'existing-v1'}};
 const result=await listPolarProducts({accessToken:'p'.repeat(32),organizationId:'123e4567-e89b-42d3-a456-426614174001',fetchImpl:async(url,options)=>{
  assert.equal(url,'https://api.polar.sh/v1/products/?page=1&limit=100&organization_id=123e4567-e89b-42d3-a456-426614174001');
  assert.equal(options.redirect,'error');
  return {ok:true,json:async()=>({items:[product],pagination:{total_count:1,max_page:1}})};
 }});
 assert.equal(result.items.length,1);
 assert.equal(result.pagination.maxPage,1);
 await assert.rejects(()=>listPolarProducts({accessToken:'p'.repeat(32),page:0,fetchImpl:async()=>{throw new Error('must not call')}}),/pagination/);
 await assert.rejects(()=>listPolarProducts({accessToken:'p'.repeat(32),fetchImpl:async()=>({ok:true,json:async()=>({items:[{...product,id:'bad'}],pagination:{total_count:1,max_page:1}})})}),/invalid or duplicate/);
 await assert.rejects(()=>listPolarProducts({accessToken:'p'.repeat(32),fetchImpl:async()=>({ok:true,json:async()=>({items:[product],pagination:{total_count:101,max_page:1}})})}),/pagination is inconsistent/);
});

test('Polar product creation is draft-only, binds catalog key, and refuses duplicate keys',async()=>{
 let calls=0;
 const fetchImpl=async(url,options)=>{
  calls++;
  if(options.method==='GET')return {ok:true,json:async()=>({items:[],pagination:{total_count:0,max_page:1}})};
  const payload=JSON.parse(options.body);
  assert.equal(payload.visibility,'draft');
  assert.equal(payload.metadata.iom_catalog_key,catalogInput.catalogKey);
  return {ok:true,json:async()=>({id:'123e4567-e89b-42d3-a456-426614174099',name:payload.name,visibility:'draft',recurring_interval:'month',prices:[{id:'123e4567-e89b-42d3-a456-426614174098',amount_type:'fixed',price_amount:1900,price_currency:'usd'}],metadata:payload.metadata})};
 };
 const result=await createPolarProduct({accessToken:'p'.repeat(32),catalog:catalogInput,dbPool:{connect:async()=>({query:async()=>({}),release:()=>{}})},fetchImpl});
 assert.equal(result.productId,'123e4567-e89b-42d3-a456-426614174099');
 assert.equal(result.priceId,'123e4567-e89b-42d3-a456-426614174098');
 assert.equal(calls,2);
 await assert.rejects(()=>createPolarProduct({accessToken:'p'.repeat(32),catalog:catalogInput,dbPool:{connect:async()=>({query:async()=>({}),release:()=>{}})},fetchImpl:async(url,options)=>({ok:true,json:async()=>({items:[{id:'123e4567-e89b-42d3-a456-426614174099',prices:[],metadata:{iom_catalog_key:catalogInput.catalogKey}}],pagination:{total_count:1,max_page:1}})})}),/already exists/);
 await assert.rejects(()=>createPolarProduct({accessToken:'p'.repeat(32),catalog:catalogInput,dbPool:{connect:async()=>({query:async()=>({}),release:()=>{}})},fetchImpl:async(url,options)=>({ok:true,json:async()=>({items:[],pagination:{total_count:101,max_page:2}})})}),/exceeds one page/);
});


test('Polar product identity permits a new immutable version without colliding with the prior version',async()=>{
 const versionTwo={...catalogInput,version:2,catalogKey:catalogInput.catalogKey};
 let created=false;
 const result=await createPolarProduct({accessToken:'p'.repeat(32),catalog:versionTwo,dbPool:{connect:async()=>({query:async()=>({}),release:()=>{}})},fetchImpl:async(url,options)=>{
  if(options.method==='GET')return {ok:true,json:async()=>({items:[{id:'123e4567-e89b-42d3-a456-426614174099',prices:[],metadata:{iom_catalog_key:catalogInput.catalogKey,iom_catalog_version:1}}],pagination:{total_count:1,max_page:1}})};
  const payload=JSON.parse(options.body);created=true;
  assert.equal(payload.metadata.iom_catalog_key,catalogInput.catalogKey);
  assert.equal(payload.metadata.iom_catalog_version,2);
  return {ok:true,json:async()=>({id:'123e4567-e89b-42d3-a456-426614174110',name:payload.name,visibility:'draft',recurring_interval:'month',prices:[{id:'123e4567-e89b-42d3-a456-426614174111',amount_type:'fixed',price_amount:1900,price_currency:'usd'}],metadata:payload.metadata})};
 }});
 assert.equal(created,true);
 assert.equal(result.productId,'123e4567-e89b-42d3-a456-426614174110');
});

test('Polar product creation refuses to run without a PostgreSQL pool',async()=>{
 await assert.rejects(()=>createPolarProduct({accessToken:'p'.repeat(32),catalog:catalogInput,fetchImpl:async()=>{throw new Error('must not call')}}),/PostgreSQL pool/);
});

test('Polar catalog advisory lock releases its PostgreSQL connection',async()=>{
 const calls=[];
 const pool={connect:async()=>({query:async(sql,args)=>{calls.push([sql,args]);return {rows:[]};},release:()=>calls.push(['release'])})};
 const result=await withPolarCatalogAdvisoryLock(pool,catalogInput.catalogKey,async()=>42);
 assert.equal(result,42);
 assert.equal(calls.length,3);
 assert.match(calls[0][0],/pg_advisory_lock/);
 assert.match(calls[1][0],/pg_advisory_unlock/);
 assert.deepEqual(calls[2],['release']);
});


const polarSubscriptionCatalog={catalogKey:'skill-basic-monthly-v1',productId:'123e4567-e89b-42d3-a456-426614174099',priceId:'123e4567-e89b-42d3-a456-426614174098',priceAmountMinor:1900,recurringInterval:'month',recurringIntervalCount:1};
const polarSubscriptionFixture=()=>({
 id:'123e4567-e89b-42d3-a456-426614174097',
 customer_id:'123e4567-e89b-42d3-a456-426614174096',
 customer:{id:'123e4567-e89b-42d3-a456-426614174096',external_id:'123e4567-e89b-42d3-a456-426614174095'},
 product_id:polarSubscriptionCatalog.productId,
 product:{id:polarSubscriptionCatalog.productId,metadata:{iom_catalog_key:polarSubscriptionCatalog.catalogKey}},
 prices:[{id:polarSubscriptionCatalog.priceId,product_id:polarSubscriptionCatalog.productId,amount_type:'fixed',price_amount:1900,price_currency:'usd'}],
 amount:1900,currency:'usd',recurring_interval:'month',recurring_interval_count:1,status:'active',
 current_period_start:'2026-12-01T00:00:00.000Z',current_period_end:'2027-01-01T00:00:00.000Z',
 created_at:'2026-11-20T00:00:00.000Z',modified_at:'2026-12-01T00:00:00.000Z',cancel_at_period_end:false
});

test('Polar authoritative subscription lookup pins the official API and subscription ID',async()=>{
 const id='123e4567-e89b-42d3-a456-426614174097';
 const resource=polarSubscriptionFixture();
 const found=await fetchPolarSubscription({accessToken:'p'.repeat(32),subscriptionId:id,fetchImpl:async(url,options)=>{
  assert.equal(url,'https://api.polar.sh/v1/subscriptions/'+id);
  assert.equal(options.redirect,'error');
  return {ok:true,json:async()=>resource};
 }});
 assert.equal(found.id,id);
 await assert.rejects(()=>fetchPolarSubscription({accessToken:'p'.repeat(32),subscriptionId:'bad',fetchImpl:async()=>{throw new Error('must not call')}}),/UUID/);
 await assert.rejects(()=>fetchPolarSubscription({accessToken:'p'.repeat(32),subscriptionId:id,fetchImpl:async()=>({ok:true,json:async()=>({...resource,id:'123e4567-e89b-42d3-a456-426614174001'})})}),/mismatched/);
});

test('Polar subscription snapshot must match Buyer, customer, product, exact price and period',()=>{
 const args={subscriptionId:'123e4567-e89b-42d3-a456-426614174097',customerId:'123e4567-e89b-42d3-a456-426614174096',externalBuyerId:'123e4567-e89b-42d3-a456-426614174095',catalog:polarSubscriptionCatalog};
 assert.equal(verifyPolarSubscriptionSnapshot(polarSubscriptionFixture(),args),true);
 assert.equal(verifyPolarSubscriptionSnapshot({...polarSubscriptionFixture(),status:'revoked'},args),true);
 for(const patch of [
  {customer:{...polarSubscriptionFixture().customer,external_id:'123e4567-e89b-42d3-a456-426614174001'}},
  {product_id:'123e4567-e89b-42d3-a456-426614174001'},
  {prices:[{...polarSubscriptionFixture().prices[0],price_amount:1901}]},
  {currency:'eur'},
  {recurring_interval:'year'},
  {status:'unknown'},
  {current_period_end:'2026-11-30T00:00:00.000Z'}
 ]) assert.equal(verifyPolarSubscriptionSnapshot({...polarSubscriptionFixture(),...patch},args),false);
 assert.equal(verifyPolarSubscriptionSnapshot(polarSubscriptionFixture(),{...args,externalBuyerId:'123e4567-e89b-42d3-a456-426614174001'}),false);
});


test('Polar catalog draft persistence is versioned, immutable, and idempotent under a database lock',async()=>{
 const state={row:null,version:0,calls:[]};
 const pool={connect:async()=>({query:async(sql,args=[])=>{
  state.calls.push(sql);
  if(sql==='BEGIN'||sql==='COMMIT'||sql==='ROLLBACK'||sql.includes('pg_advisory_xact_lock'))return {rows:[]};
  if(sql.startsWith('SELECT id,tier'))return {rows:state.row&&state.version===args[1]?[state.row]:[]};
  if(sql.startsWith('SELECT COALESCE(MAX(version)'))return {rows:[{version:state.version}]};
  if(sql.startsWith('INSERT INTO marketplace_polar_catalog_versions')){
   state.row={id:'123e4567-e89b-42d3-a456-426614174090',tier:args[2],charge_model:args[3],recurring_interval:args[4],recurring_interval_count:args[5],currency:'USD',price_amount_minor:args[6],polar_product_id:args[7],polar_price_id:args[8],listing_id:args[9],plan_id:args[10],entitlement_config:JSON.parse(args[11]),metadata:JSON.parse(args[12]),status:'draft'};
   state.version=args[1];return {rows:[{id:state.row.id}]};
  }
  throw new Error('Unexpected SQL: '+sql);
 },release:()=>state.calls.push('RELEASE')})};
 const catalog={catalogKey:'skill-basic-monthly-v1',version:1,tier:'basic',chargeModel:'subscription',recurringInterval:'month',recurringIntervalCount:1,priceAmountMinor:1900,productId:'123e4567-e89b-42d3-a456-426614174099',priceId:'123e4567-e89b-42d3-a456-426614174098',entitlementConfig:{includedCalls:1000},metadata:{iom_tier:'basic'}};
 const first=await persistPolarCatalogDraft({dbPool:pool,catalog});
 assert.equal(first.duplicate,false);
 const duplicate=await persistPolarCatalogDraft({dbPool:pool,catalog});
 assert.equal(duplicate.duplicate,true);
 assert.equal(state.calls.filter(sql=>String(sql).includes('pg_advisory_xact_lock')).length,2);
 await assert.rejects(()=>persistPolarCatalogDraft({dbPool:pool,catalog:{...catalog,version:3}}),/inserted sequentially/);
 await assert.rejects(()=>persistPolarCatalogDraft({dbPool:pool,catalog:{...catalog,priceAmountMinor:2000}}),/different terms/);
});


test('Polar marketplace catalog mapping requires a complete listing and plan identity',async()=>{
 let connected=false;const dbPool={connect:async()=>{connected=true;throw new Error('must not connect')}};
 const base={catalogKey:'skill-basic-monthly-v1',version:1,tier:'basic',chargeModel:'subscription',recurringInterval:'month',recurringIntervalCount:1,priceAmountMinor:1900,productId:'123e4567-e89b-42d3-a456-426614174099',priceId:'123e4567-e89b-42d3-a456-426614174098'};
 await assert.rejects(()=>persistPolarCatalogDraft({dbPool,catalog:{...base,listingId:'123e4567-e89b-42d3-a456-426614174097'}}),/both listingId and planId/);
 await assert.rejects(()=>persistPolarCatalogDraft({dbPool,catalog:{...base,listingId:'not-a-uuid',planId:'123e4567-e89b-42d3-a456-426614174096'}}),/valid USD per-skill/);
 await assert.rejects(()=>persistPolarCatalogDraft({dbPool,catalog:{...base,listingId:'123e4567-e89b-42d3-a456-426614174097',planId:'123e4567-e89b-42d3-a456-426614174096',priceAmountMinor:999999999}}),/valid USD per-skill/);
 assert.equal(connected,false);
});
test('Polar catalog draft persistence rejects unsafe recurrence and non-USD assumptions before DB access',async()=>{
 let connected=false;const dbPool={connect:async()=>{connected=true;throw new Error('must not connect')}};
 const base={catalogKey:'skill-basic-monthly-v1',version:1,tier:'basic',chargeModel:'subscription',recurringInterval:'week',recurringIntervalCount:1,priceAmountMinor:1900,productId:'123e4567-e89b-42d3-a456-426614174099',priceId:'123e4567-e89b-42d3-a456-426614174098'};
 await assert.rejects(()=>persistPolarCatalogDraft({dbPool,catalog:base}),/monthly or yearly/);
 assert.equal(connected,false);
});


test('Polar subscription lifecycle persists only an authoritative catalog-bound Buyer snapshot',async()=>{
 const calls=[];
 const subscription=polarSubscriptionFixture();
 const catalogRow={catalog_key:polarSubscriptionCatalog.catalogKey,version:1,tier:'basic',charge_model:'subscription',recurring_interval:'month',recurring_interval_count:1,currency:'USD',price_amount_minor:'1900',polar_product_id:polarSubscriptionCatalog.productId,polar_price_id:polarSubscriptionCatalog.priceId,status:'active'};
 const dbPool={connect:async()=>({query:async(sql,args=[])=>{
  calls.push([sql,args]);
  if(['BEGIN','COMMIT','ROLLBACK'].includes(sql)||sql.includes('pg_advisory_xact_lock'))return {rows:[]};
  if(sql.startsWith('INSERT INTO marketplace_polar_subscription_events'))return {rowCount:1,rows:[{id:'123e4567-e89b-42d3-a456-426614174091'}]};
  if(sql.startsWith('SELECT catalog_key'))return {rows:[catalogRow]};
  if(sql.startsWith('SELECT id FROM marketplace_customers'))return {rows:[{id:args[0]}]};
  if(sql.startsWith('SELECT * FROM marketplace_polar_subscriptions'))return {rows:[]};
  if(sql.startsWith('SELECT polar_subscription_id'))return {rows:[]};
  if(sql.startsWith('INSERT INTO marketplace_polar_subscriptions'))return {rowCount:1,rows:[]};
  if(sql.startsWith('UPDATE marketplace_polar_subscription_events'))return {rowCount:1,rows:[]};
  throw new Error('Unexpected SQL: '+sql);
 },release:()=>calls.push(['RELEASE'])})};
 const result=await persistPolarSubscriptionSnapshot({dbPool,providerEventId:'polar-delivery-001',eventType:'subscription.active',payloadSha256:'a'.repeat(64),subscription});
 assert.equal(result.processing,'processed');
 assert.equal(calls.some(([sql])=>String(sql).startsWith('INSERT INTO marketplace_polar_subscriptions')),true);
 assert.equal(calls.some(([sql])=>/marketplace_ledger|entitlement/i.test(String(sql))),false);
 assert.equal(calls.at(-1)[0],'RELEASE');
});

test('Polar subscription lifecycle rejects event ID payload conflicts and leaves unknown catalog events in manual review',async()=>{
 const subscription=polarSubscriptionFixture();
 const conflictPool={connect:async()=>({query:async(sql)=>sql==='BEGIN'||sql==='ROLLBACK'?{rows:[]}:sql.startsWith('INSERT INTO marketplace_polar_subscription_events')?{rowCount:0,rows:[]}:sql.startsWith('SELECT id,event_type')?{rows:[{id:'x',event_type:'subscription.active',payload_sha256:'b'.repeat(64),processing_status:'received'}]}:{rows:[]},release:()=>{}})};
 await assert.rejects(()=>persistPolarSubscriptionSnapshot({dbPool:conflictPool,providerEventId:'polar-delivery-001',eventType:'subscription.active',payloadSha256:'a'.repeat(64),subscription}),/reused with different evidence/);
 const unknownPool={connect:async()=>({query:async(sql)=>sql==='BEGIN'||sql==='COMMIT'?{rows:[]}:sql.startsWith('INSERT INTO marketplace_polar_subscription_events')?{rowCount:1,rows:[{id:'x'}]}:sql.startsWith('SELECT catalog_key')?{rows:[]}:sql.startsWith('UPDATE marketplace_polar_subscription_events')?{rowCount:1,rows:[]}:({rows:[]}),release:()=>{}})};
 const result=await persistPolarSubscriptionSnapshot({dbPool:unknownPool,providerEventId:'polar-delivery-002',eventType:'subscription.created',payloadSha256:'c'.repeat(64),subscription});
 assert.equal(result.processing,'manual_review');
 assert.equal(result.reason,'catalog_mapping_not_found');
});


test('Polar subscription lifecycle cannot overwrite a newer authoritative snapshot with an older delivery',async()=>{
 const subscription=polarSubscriptionFixture();
 const catalogRow={catalog_key:polarSubscriptionCatalog.catalogKey,version:1,charge_model:'subscription',recurring_interval:'month',recurring_interval_count:1,currency:'USD',price_amount_minor:'1900',polar_product_id:polarSubscriptionCatalog.productId,polar_price_id:polarSubscriptionCatalog.priceId,status:'retired'};
 const existing={customer_id:'123e4567-e89b-42d3-a456-426614174095',catalog_key:polarSubscriptionCatalog.catalogKey,catalog_version:1,polar_customer_id:'123e4567-e89b-42d3-a456-426614174096',polar_product_id:polarSubscriptionCatalog.productId,polar_price_id:polarSubscriptionCatalog.priceId,last_event_created_at:'2026-12-10T00:00:00.000Z'};
 const calls=[];
 const dbPool={connect:async()=>({query:async(sql,args=[])=>{
  calls.push(sql);
  if(['BEGIN','COMMIT','ROLLBACK'].includes(sql)||sql.includes('pg_advisory_xact_lock'))return {rows:[]};
  if(sql.startsWith('INSERT INTO marketplace_polar_subscription_events'))return {rowCount:1,rows:[{id:'event'}]};
  if(sql.startsWith('SELECT catalog_key'))return {rows:[catalogRow]};
  if(sql.startsWith('SELECT id FROM marketplace_customers'))return {rows:[{id:args[0]}]};
  if(sql.startsWith('SELECT * FROM marketplace_polar_subscriptions'))return {rows:[existing]};
  if(sql.startsWith('UPDATE marketplace_polar_subscription_events'))return {rowCount:1,rows:[]};
  throw new Error('Unexpected SQL: '+sql);
 },release:()=>{}})};
 const result=await persistPolarSubscriptionSnapshot({dbPool,providerEventId:'polar-stale-001',eventType:'subscription.updated',payloadSha256:'d'.repeat(64),subscription});
 assert.equal(result.processing,'processed');
 assert.equal(result.stale,true);
 assert.equal(calls.some(sql=>sql.startsWith('UPDATE marketplace_polar_subscriptions')||sql.startsWith('INSERT INTO marketplace_polar_subscriptions')),false);
});

test('Polar subscription lifecycle refuses new purchases from blocked or post-retirement catalog versions',async()=>{
 const subscription=polarSubscriptionFixture();
 const run=async(status,retiredAt=null)=>{
  const catalogRow={catalog_key:polarSubscriptionCatalog.catalogKey,version:1,tier:'basic',charge_model:'subscription',recurring_interval:'month',recurring_interval_count:1,currency:'USD',price_amount_minor:'1900',polar_product_id:polarSubscriptionCatalog.productId,polar_price_id:polarSubscriptionCatalog.priceId,status,retired_at:retiredAt};
  const pool={connect:async()=>({query:async(sql,args=[])=>{
   if(['BEGIN','COMMIT','ROLLBACK'].includes(sql)||sql.includes('pg_advisory_xact_lock'))return {rows:[]};
   if(sql.startsWith('INSERT INTO marketplace_polar_subscription_events'))return {rowCount:1,rows:[{id:'event'}]};
   if(sql.startsWith('SELECT catalog_key'))return {rows:[catalogRow]};
   if(sql.startsWith('SELECT id FROM marketplace_customers'))return {rows:[{id:args[0]}]};
   if(sql.startsWith('SELECT * FROM marketplace_polar_subscriptions'))return {rows:[]};
   if(sql.startsWith('UPDATE marketplace_polar_subscription_events'))return {rowCount:1,rows:[]};
   throw new Error('Unexpected SQL: '+sql);
  },release:()=>{}})};
  return persistPolarSubscriptionSnapshot({dbPool:pool,providerEventId:'blocked-'+status+'-'+String(retiredAt||'none'),eventType:'subscription.created',payloadSha256:'e'.repeat(64),subscription});
 };
 const blocked=await run('blocked');
 assert.equal(blocked.processing,'manual_review');
 assert.equal(blocked.reason,'blocked_catalog_new_subscription');
 const retired=await run('retired','2026-11-01T00:00:00.000Z');
 assert.equal(retired.processing,'manual_review');
 assert.equal(retired.reason,'retired_catalog_new_subscription');
});

test('Polar catalog publication verifies exact immutable product and price before public visibility',async()=>{
 const product={id:'123e4567-e89b-42d3-a456-426614174099',visibility:'draft',is_archived:false,recurring_interval:'month',recurring_interval_count:1,metadata:{iom_catalog_key:catalogInput.catalogKey,iom_catalog_managed:true},prices:[{id:'123e4567-e89b-42d3-a456-426614174098',product_id:'123e4567-e89b-42d3-a456-426614174099',amount_type:'fixed',price_currency:'usd',price_amount:1900,is_archived:false}]};
 const calls=[];
 const result=await publishPolarCatalogProduct({accessToken:'p'.repeat(32),productId:product.id,catalogKey:catalogInput.catalogKey,priceId:product.prices[0].id,priceAmountMinor:1900,recurringInterval:'month',recurringIntervalCount:1,fetchImpl:async(url,options)=>{
  calls.push([url,options.method]);
  if(options.method==='GET')return {ok:true,json:async()=>product};
  assert.deepEqual(JSON.parse(options.body),{visibility:'public',prices:[{id:product.prices[0].id}]});
  return {ok:true,json:async()=>({...product,visibility:'public'})};
 }});
 assert.deepEqual(result,{productId:product.id,visibility:'public',alreadyPublished:false});
 assert.deepEqual(calls.map(call=>call[1]),['GET','PATCH']);
 const already=await publishPolarCatalogProduct({accessToken:'p'.repeat(32),productId:product.id,catalogKey:catalogInput.catalogKey,priceId:product.prices[0].id,priceAmountMinor:1900,recurringInterval:'month',recurringIntervalCount:1,fetchImpl:async()=>({ok:true,json:async()=>({...product,visibility:'public'})})});
 assert.equal(already.alreadyPublished,true);
});

test('Polar catalog publication rejects mismatched price, archived product and untrusted provider response',async()=>{
 const product={id:'123e4567-e89b-42d3-a456-426614174099',visibility:'draft',is_archived:false,recurring_interval:'month',recurring_interval_count:1,metadata:{iom_catalog_key:catalogInput.catalogKey,iom_catalog_managed:true},prices:[{id:'123e4567-e89b-42d3-a456-426614174098',product_id:'123e4567-e89b-42d3-a456-426614174099',amount_type:'fixed',price_currency:'usd',price_amount:1900,is_archived:false}]};
 let patched=false;
 await assert.rejects(()=>publishPolarCatalogProduct({accessToken:'p'.repeat(32),productId:product.id,catalogKey:catalogInput.catalogKey,priceId:product.prices[0].id,priceAmountMinor:2000,recurringInterval:'month',recurringIntervalCount:1,fetchImpl:async()=>({ok:true,json:async()=>product})}),/publication refused/);
 await assert.rejects(()=>publishPolarCatalogProduct({accessToken:'p'.repeat(32),productId:product.id,catalogKey:catalogInput.catalogKey,priceId:product.prices[0].id,priceAmountMinor:1900,recurringInterval:'month',recurringIntervalCount:1,fetchImpl:async(url,options)=>{if(options.method==='PATCH')patched=true;return {ok:true,json:async()=>({...product,is_archived:true})}}}),/publication refused/);
 assert.equal(patched,false);
});
