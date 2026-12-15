import { createHmac, createHash, timingSafeEqual } from 'node:crypto';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const UUID_ANY=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function polarSigningKeys(secret) {
 if(typeof secret!=='string'||!(/^(whsec_|polar_whs_)/.test(secret))||secret.length<16) return [];
 const keys=[Buffer.from(secret,'utf8')];
 const encoded=secret.startsWith('whsec_')?secret.slice(6):'';
 if(encoded&&/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
  const decoded=Buffer.from(encoded,'base64');
  if(decoded.length>=16&&decoded.toString('base64').replace(/=+$/,'')===encoded.replace(/=+$/,''))keys.push(decoded);
 }
 return keys;
}

export function verifyPolarWebhook(rawBody,headers,secret,{now=Math.floor(Date.now()/1000),toleranceSeconds=300}={}) {
 if(typeof rawBody!=='string'||!Number.isFinite(now)||!Number.isInteger(toleranceSeconds)||toleranceSeconds<1||toleranceSeconds>900)return false;
 const id=String(headers?.['webhook-id']||''),timestamp=String(headers?.['webhook-timestamp']||''),signature=String(headers?.['webhook-signature']||'');
 if(!/^[A-Za-z0-9._:-]{1,200}$/.test(id)||!/^\d{10}$/.test(timestamp)||!signature||signature.length>4096)return false;
 const seconds=Number(timestamp);
 if(!Number.isSafeInteger(seconds)||Math.abs(now-seconds)>toleranceSeconds)return false;
 const signed=Buffer.concat([Buffer.from(id+'.'+timestamp+'.','utf8'),Buffer.from(rawBody,'utf8')]);
 const signatures=signature.split(/\s+/).filter(part=>part.startsWith('v1,')).map(part=>{
  const encoded=part.slice(3);
  if(!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))return null;
  const decoded=Buffer.from(encoded,'base64');
  return decoded.length===32&&decoded.toString('base64')===encoded?decoded:null;
 }).filter(Boolean);
 if(!signatures.length)return false;
 return polarSigningKeys(secret).some(key=>{
  const expected=createHmac('sha256',key).update(signed).digest();
  return signatures.some(actual=>actual.length===expected.length&&timingSafeEqual(actual,expected));
 });
}

export function polarWebhookEventIdentity(headers) {
 const id=String(headers?.['webhook-id']||'');
 return /^[A-Za-z0-9._:-]{1,200}$/.test(id)?id:null;
}

export function polarWebhookPayloadHash(rawBody) {
 if(typeof rawBody!=='string')throw new Error('Polar webhook raw body is required');
 return createHash('sha256').update(rawBody,'utf8').digest('hex');
}

export function buildPolarCheckoutPayload({productId,amountMinor,intentId,customerId,email,successUrl,returnUrl,priceId=null}) {
 if(typeof productId!=='string'||!UUID_ANY.test(productId))throw new Error('A valid Polar product UUID is required');
 if(!Number.isSafeInteger(amountMinor)||amountMinor<1000||amountMinor>99999999)throw new Error('Polar checkout amount is outside the permitted range');
 if(priceId!==null&&!UUID_ANY.test(String(priceId)))throw new Error('A valid fixed Polar product price UUID is required');
 if(typeof intentId!=='string'||!UUID.test(intentId)||typeof customerId!=='string'||!UUID_ANY.test(customerId))throw new Error('Valid internal payment and customer IDs are required');
 if(typeof email!=='string'||email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw new Error('A valid customer email is required');
 const safeUrl=value=>{
  const url=new URL(value);
  if(url.protocol!=='https:'||url.username||url.password||url.hash)return null;
  return url.toString();
 };
 const success=safeUrl(successUrl),back=safeUrl(returnUrl);
 if(!success||!back)throw new Error('Polar redirect URLs must be credential-free HTTPS URLs without fragments');
 return {
  products:[productId],
  ...(priceId===null?{amount:amountMinor}:{}),
  currency:'usd',
  allow_discount_codes:false,
  require_billing_address:false,
  external_customer_id:customerId,
  customer_email:email,
  success_url:success+(success.includes('?')?'&':'?')+'checkout_id={CHECKOUT_ID}',
  return_url:back,
  locale:'en',
  metadata:{iom_payment_intent_id:intentId,iom_payment_provider:'polar'}
 };
}

export async function createPolarCheckout({accessToken,productId,priceId=null,amountMinor,intentId,customerId,email,successUrl,returnUrl,apiBaseUrl='https://api.polar.sh',fetchImpl=fetch}) {
 if(typeof accessToken!=='string'||accessToken.length<20)throw new Error('Polar access token is not configured');
 const base=new URL(apiBaseUrl);
 if(base.protocol!=='https:'||base.hostname!=='api.polar.sh'||base.pathname!=='/'||base.search||base.hash)throw new Error('Polar API base URL must be the official production API origin');
 const payload=buildPolarCheckoutPayload({productId,priceId,amountMinor,intentId,customerId,email,successUrl,returnUrl});
 const response=await fetchImpl('https://api.polar.sh/v1/checkouts',{
  method:'POST',
  headers:{authorization:'Bearer '+accessToken,'content-type':'application/json',accept:'application/json'},
  body:JSON.stringify(payload),
  redirect:'error',
  signal:AbortSignal.timeout(12000)
 });
 if(!response.ok){const error=new Error('Polar checkout creation failed with HTTP '+response.status);error.providerStatus=response.status;throw error;}
 const body=await response.json();
 if(typeof body?.id!=='string'||!UUID_ANY.test(body.id)||typeof body?.url!=='string')throw new Error('Polar returned an invalid checkout response');
 let checkoutUrl;try{checkoutUrl=new URL(body.url);}catch{throw new Error('Polar returned an invalid checkout URL');}
 if(checkoutUrl.protocol!=='https:'||!/(^|\.)polar\.sh$/i.test(checkoutUrl.hostname)||checkoutUrl.username||checkoutUrl.password)throw new Error('Polar returned an untrusted checkout URL');
 if(body.status!=='open'||body.currency!=='usd'||body.amount!==amountMinor||body.product_id!==productId||(priceId!==null&&body.product_price_id!==priceId))throw new Error('Polar checkout response does not match the requested product, fixed price and payment intent');
 return {checkoutId:body.id,checkoutUrl:checkoutUrl.toString(),expiresAt:body.expires_at||null};
}


export async function fetchPolarOrder({accessToken,orderId,apiBaseUrl='https://api.polar.sh',fetchImpl=fetch}) {
 if(typeof accessToken!=='string'||accessToken.length<20)throw new Error('Polar access token is not configured');
 if(typeof orderId!=='string'||!UUID_ANY.test(orderId))throw new Error('A valid Polar order UUID is required');
 let base;try{base=new URL(apiBaseUrl);}catch{throw new Error('Polar API base URL is invalid');}
 if(base.protocol!=='https:'||base.hostname!=='api.polar.sh'||base.pathname!=='/'||base.search||base.hash)throw new Error('Polar API base URL must be the official production API origin');
 const response=await fetchImpl('https://api.polar.sh/v1/orders/'+encodeURIComponent(orderId),{
  method:'GET',
  headers:{authorization:'Bearer '+accessToken,accept:'application/json'},
  redirect:'error',
  signal:AbortSignal.timeout(12000)
 });
 if(!response.ok){const error=new Error('Polar order lookup failed with HTTP '+response.status);error.providerStatus=response.status;throw error;}
 const order=await response.json();
 if(!order||typeof order!=='object'||Array.isArray(order)||order.id!==orderId)throw new Error('Polar order lookup returned a mismatched order');
 return order;
}

export function verifyPolarPaidOrder(order,{orderId,intentId,customerId,productId,priceId=null,checkoutId,amountMinor,subscriptionId=null,billingReason=null}) {
 if(!order||typeof order!=='object'||Array.isArray(order))return false;
 if(!UUID_ANY.test(String(orderId||''))||!UUID.test(String(intentId||''))||!UUID_ANY.test(String(customerId||''))||!UUID_ANY.test(String(productId||''))||!UUID_ANY.test(String(checkoutId||'')))return false;
 if(!Number.isSafeInteger(amountMinor)||amountMinor<1000||amountMinor>99999999)return false;
 if(subscriptionId!==null&&!UUID_ANY.test(String(subscriptionId)))return false;
 const customerMatches=order.customer&&typeof order.customer==='object'
  &&UUID_ANY.test(String(order.customer.id||''))
  &&order.customer_id===order.customer.id
  &&order.customer.external_id===customerId;
 const amountMatches=order.subtotal_amount===amountMinor
  &&order.discount_amount===0
  &&order.net_amount===amountMinor
  &&Number.isSafeInteger(order.tax_amount)&&order.tax_amount>=0
  &&Number.isSafeInteger(order.total_amount)&&order.total_amount===order.net_amount+order.tax_amount
  &&Number.isSafeInteger(order.applied_balance_amount)
  &&order.due_amount===0
  &&order.refunded_amount===0
  &&Number.isSafeInteger(order.refunded_tax_amount)&&order.refunded_tax_amount===0
  &&Number.isSafeInteger(order.platform_fee_amount)&&order.platform_fee_amount>=0
  &&(order.platform_fee_currency===null||String(order.platform_fee_currency||'').toLowerCase()==='usd');
 const itemMatches=priceId===null||(
  Array.isArray(order.items)&&order.items.length===1
  &&order.items[0]?.product_price_id===priceId
  &&order.items[0]?.amount===amountMinor
  &&order.items[0]?.proration===false
 );
 return order.id===orderId
  &&order.status==='paid'
  &&order.paid===true
  &&String(order.currency||'').toLowerCase()==='usd'
  &&amountMatches
  &&order.product_id===productId
  &&itemMatches
  &&order.checkout_id===checkoutId
  &&(subscriptionId===null||order.subscription_id===subscriptionId)
  &&(billingReason===null||order.billing_reason===billingReason)
  &&(priceId===null||UUID_ANY.test(String(order.subscription_id||'')))
  &&order.metadata?.iom_payment_provider==='polar'
  &&order.metadata?.iom_payment_intent_id===intentId
  &&customerMatches;
}


function validatePolarCustomer(customer,{externalId,email}) {
 if(!customer||typeof customer!=='object'||Array.isArray(customer))throw new Error('Polar returned an invalid customer resource');
 if(customer.external_id!==externalId)throw new Error('Polar customer external ID does not match the internal Buyer');
 if(typeof customer.id!=='string'||!UUID_ANY.test(customer.id))throw new Error('Polar returned an invalid customer ID');
 if(typeof customer.email!=='string'||customer.email.toLowerCase()!==email.toLowerCase())throw new Error('Polar customer email differs from the verified Buyer email; manual reconciliation is required');
 if(customer.deleted_at)throw new Error('Polar customer is deleted; manual reconciliation is required');
 return {customerId:customer.id,externalId:customer.external_id,email:customer.email};
}

export async function ensurePolarCustomer({accessToken,externalId,email,name=null,apiBaseUrl='https://api.polar.sh',fetchImpl=fetch}) {
 if(typeof accessToken!=='string'||accessToken.length<20)throw new Error('Polar access token is not configured');
 if(typeof externalId!=='string'||!UUID_ANY.test(externalId))throw new Error('A valid internal Buyer UUID is required as Polar external ID');
 if(typeof email!=='string'||email.length>254||email.trim()!==email||email.split('@').length!==2||!email.split('@')[0]||!email.split('@')[1].includes('.')||email.split('@')[1].startsWith('.')||email.split('@')[1].endsWith('.')||Array.from(email).some(char=>char.charCodeAt(0)<=32||char.charCodeAt(0)===127))throw new Error('A valid verified Buyer email is required');
 if(name!==null&&(typeof name!=='string'||name.length>256))throw new Error('Polar customer name is invalid');
 let base;try{base=new URL(apiBaseUrl);}catch{throw new Error('Polar API base URL is invalid');}
 if(base.protocol!=='https:'||base.hostname!=='api.polar.sh'||base.pathname!=='/'||base.search||base.hash)throw new Error('Polar API base URL must be the official production API origin');
 const headers={authorization:'Bearer '+accessToken,accept:'application/json'};
 const endpoint='https://api.polar.sh/v1/customers/external/'+encodeURIComponent(externalId);
 const request=async(url,options)=>fetchImpl(url,{...options,redirect:'error',signal:AbortSignal.timeout(12000)});
 const existing=await request(endpoint,{method:'GET',headers});
 if(existing.ok)return validatePolarCustomer(await existing.json(),{externalId,email});
 if(existing.status!==404){const error=new Error('Polar customer lookup failed with HTTP '+existing.status);error.providerStatus=existing.status;throw error;}
 const payload={external_id:externalId,email,type:'individual'};
 if(name)payload.name=name;
 const created=await request('https://api.polar.sh/v1/customers/',{method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify(payload)});
 if(created.ok)return validatePolarCustomer(await created.json(),{externalId,email});
 if(created.status===409){
  const raced=await request(endpoint,{method:'GET',headers});
  if(raced.ok)return validatePolarCustomer(await raced.json(),{externalId,email});
 }
 const error=new Error('Polar customer creation failed with HTTP '+created.status);error.providerStatus=created.status;throw error;
}


export async function createPolarCustomerPortalSession({accessToken,customerId,returnUrl,apiBaseUrl='https://api.polar.sh',fetchImpl=fetch}) {
 if(typeof accessToken!=='string'||accessToken.length<20)throw new Error('Polar access token is not configured');
 if(typeof customerId!=='string'||!UUID_ANY.test(customerId))throw new Error('A valid Polar customer UUID is required');
 let base;try{base=new URL(apiBaseUrl);}catch{throw new Error('Polar API base URL is invalid');}
 if(base.protocol!=='https:'||base.hostname!=='api.polar.sh'||base.pathname!=='/'||base.search||base.hash)throw new Error('Polar API base URL must be the official production API origin');
 let back;try{back=new URL(returnUrl);}catch{throw new Error('Polar portal return URL is invalid');}
 if(back.protocol!=='https:'||back.username||back.password||back.hash)throw new Error('Polar portal return URL must be credential-free HTTPS');
 const response=await fetchImpl('https://api.polar.sh/v1/customer-sessions/',{
  method:'POST',headers:{authorization:'Bearer '+accessToken,'content-type':'application/json',accept:'application/json'},
  body:JSON.stringify({customer_id:customerId,return_url:back.toString()}),redirect:'error',signal:AbortSignal.timeout(12000)
 });
 if(!response.ok){const error=new Error('Polar customer portal session creation failed with HTTP '+response.status);error.providerStatus=response.status;throw error;}
 const body=await response.json();
 let portalUrl;try{portalUrl=new URL(body?.customer_portal_url||'');}catch{throw new Error('Polar returned an invalid customer portal URL');}
 if(portalUrl.protocol!=='https:'||!(portalUrl.hostname.toLowerCase()==='polar.sh'||portalUrl.hostname.toLowerCase().endsWith('.polar.sh'))||portalUrl.username||portalUrl.password)throw new Error('Polar returned an untrusted customer portal URL');
 if(body.customer_id!==customerId||typeof body.token!=='string'||!body.token||!Number.isFinite(Date.parse(body.expires_at)))throw new Error('Polar customer portal session does not match the requested customer');
 return {portalUrl:portalUrl.toString(),expiresAt:body.expires_at};
}


function polarApiOrigin(apiBaseUrl) {
 let base;try{base=new URL(apiBaseUrl);}catch{throw new Error('Polar API base URL is invalid');}
 if(base.protocol!=='https:'||base.hostname!=='api.polar.sh'||base.pathname!=='/'||base.search||base.hash)throw new Error('Polar API base URL must be the official production API origin');
 return 'https://api.polar.sh';
}

function validatePolarCatalogPrice(price,{recurring}) {
 if(!price||typeof price!=='object'||Array.isArray(price)||price.amount_type!=='fixed')throw new Error('Only explicit fixed Polar catalog prices are currently supported');
 if(!Number.isSafeInteger(price.price_amount)||price.price_amount<1||price.price_amount>999999999)throw new Error('Polar price must be a positive integer in USD minor units');
 if(String(price.price_currency||'usd').toLowerCase()!=='usd')throw new Error('Polar catalog currency must be USD for this billing rail');
 if(price.recurring_interval!==undefined)throw new Error('Set recurrence on the Polar product, not on a legacy price');
 if(price.type!==undefined)throw new Error('Do not pass provider response fields in a Polar price create request');
 return {amount_type:'fixed',price_currency:'usd',price_amount:price.price_amount};
}

export function buildPolarProductPayload({catalogKey,catalogVersion=1,name,description=null,prices,recurringInterval=null,recurringIntervalCount=1,visibility='draft',metadata={}}) {
 if(typeof catalogKey!=='string'||!/^[a-z0-9][a-z0-9._-]{2,79}$/.test(catalogKey))throw new Error('A stable internal Polar catalog key is required');
 if(!Number.isInteger(catalogVersion)||catalogVersion<1)throw new Error('A positive immutable Polar catalog version is required');
 if(typeof name!=='string'||name.trim().length<3||name.trim().length>64)throw new Error('Polar product name must be 3–64 characters');
 if(description!==null&&(typeof description!=='string'||description.length>2000))throw new Error('Polar product description is invalid');
 if(!Array.isArray(prices)||prices.length!==1)throw new Error('Exactly one fixed price is required for this catalog version');
 const recurring=recurringInterval!==null;
 if(recurring&&!['month','year'].includes(recurringInterval))throw new Error('Only monthly or yearly subscription products are supported');
 if(!Number.isInteger(recurringIntervalCount)||recurringIntervalCount<1||recurringIntervalCount>999)throw new Error('Invalid Polar recurring interval count');
 if(visibility!=='draft')throw new Error('New Polar catalog products must remain draft until explicitly approved');
 if(!metadata||typeof metadata!=='object'||Array.isArray(metadata))throw new Error('Polar product metadata must be an object');
 const entries=Object.entries(metadata);
 if(entries.length>49)throw new Error('Polar product metadata exceeds the safe key limit');
 for(const [key,value] of entries)if(key.length>40||!(typeof value==='string'&&value.length<=500||typeof value==='boolean'||typeof value==='number'&&Number.isFinite(value)))throw new Error('Polar product metadata contains an invalid value');
 const payload={
  name:name.trim(),description,visibility,prices:prices.map(price=>validatePolarCatalogPrice(price,{recurring})),
  metadata:{...metadata,iom_catalog_key:catalogKey,iom_catalog_version:catalogVersion,iom_catalog_managed:true}
 };
 if(recurring){payload.recurring_interval=recurringInterval;payload.recurring_interval_count=recurringIntervalCount;}
 return payload;
}

export async function fetchPolarProduct({accessToken,productId,apiBaseUrl='https://api.polar.sh',fetchImpl=fetch}) {
 if(typeof accessToken!=='string'||accessToken.length<20)throw new Error('Polar access token is not configured');
 if(typeof productId!=='string'||!UUID_ANY.test(productId))throw new Error('A valid Polar product UUID is required');
 const origin=polarApiOrigin(apiBaseUrl);
 const response=await fetchImpl(origin+'/v1/products/'+encodeURIComponent(productId),{method:'GET',headers:{authorization:'Bearer '+accessToken,accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(12000)});
 if(!response.ok){const error=new Error('Polar product lookup failed with HTTP '+response.status);error.providerStatus=response.status;throw error;}
 const product=await response.json();
 if(!product||typeof product!=='object'||Array.isArray(product)||product.id!==productId||!Array.isArray(product.prices))throw new Error('Polar returned a mismatched product resource');
 return product;
}

export async function publishPolarCatalogProduct({accessToken,productId,catalogKey,catalogVersion=null,priceId,priceAmountMinor,recurringInterval=null,recurringIntervalCount=null,apiBaseUrl='https://api.polar.sh',fetchImpl=fetch}) {
 if(typeof catalogKey!=='string'||!/^[a-z0-9][a-z0-9._-]{2,79}$/.test(catalogKey))throw new Error('Invalid Polar catalog key');
 if(!UUID_ANY.test(String(priceId||''))||!Number.isSafeInteger(priceAmountMinor)||priceAmountMinor<1||priceAmountMinor>999999999)throw new Error('Invalid immutable Polar catalog price mapping');
 if(recurringInterval!==null&&!['month','year'].includes(recurringInterval))throw new Error('Invalid Polar catalog recurrence');
 if(recurringInterval!==null&&(!Number.isInteger(recurringIntervalCount)||recurringIntervalCount<1||recurringIntervalCount>999))throw new Error('Invalid Polar recurrence count');
 const product=await fetchPolarProduct({accessToken,productId,apiBaseUrl,fetchImpl});
 const matches=product.prices.filter(price=>price?.id===priceId&&price.product_id===productId&&price.amount_type==='fixed'&&String(price.price_currency||'').toLowerCase()==='usd'&&price.price_amount===priceAmountMinor&&!price.is_archived);
 const valid=product.metadata?.iom_catalog_key===catalogKey&&product.metadata?.iom_catalog_managed===true&&(catalogVersion===null||Number(product.metadata?.iom_catalog_version??1)===catalogVersion)&&product.prices.length===1&&matches.length===1&&product.is_archived===false&&(product.recurring_interval??null)===recurringInterval&&(recurringInterval===null||product.recurring_interval_count===recurringIntervalCount);
 if(!valid)throw new Error('Polar product does not match the immutable catalog version; publication refused');
 if(product.visibility==='public')return {productId,visibility:'public',alreadyPublished:true};
 if(!['draft','private'].includes(product.visibility))throw new Error('Polar product is not in a publishable visibility state');
 const origin=polarApiOrigin(apiBaseUrl);
 const response=await fetchImpl(origin+'/v1/products/'+encodeURIComponent(productId),{method:'PATCH',headers:{authorization:'Bearer '+accessToken,'content-type':'application/json',accept:'application/json'},body:JSON.stringify({visibility:'public',prices:[{id:priceId}]}),redirect:'error',signal:AbortSignal.timeout(12000)});
 if(!response.ok){const error=new Error('Polar product publication failed with HTTP '+response.status);error.providerStatus=response.status;throw error;}
 const published=await response.json();
 if(!published||published.id!==productId||published.visibility!=='public'||published.metadata?.iom_catalog_key!==catalogKey||published.metadata?.iom_catalog_managed!==true||!Array.isArray(published.prices)||published.prices.length!==1||published.prices.filter(price=>price?.id===priceId&&price.product_id===productId&&price.amount_type==='fixed'&&String(price.price_currency||'').toLowerCase()==='usd'&&price.price_amount===priceAmountMinor&&!price.is_archived).length!==1||published.is_archived!==false||(published.recurring_interval??null)!==recurringInterval||(recurringInterval!==null&&published.recurring_interval_count!==recurringIntervalCount))throw new Error('Polar publication response does not match the approved catalog version');
 return {productId,visibility:'public',alreadyPublished:false};
}

export async function listPolarProducts({accessToken,organizationId=null,page=1,limit=100,apiBaseUrl='https://api.polar.sh',fetchImpl=fetch}) {
 if(typeof accessToken!=='string'||accessToken.length<20)throw new Error('Polar access token is not configured');
 if(!Number.isInteger(page)||page<1||!Number.isInteger(limit)||limit<1||limit>100)throw new Error('Invalid Polar catalog pagination');
 if(organizationId!==null&&!UUID_ANY.test(organizationId))throw new Error('Invalid Polar organization UUID');
 const origin=polarApiOrigin(apiBaseUrl),url=new URL(origin+'/v1/products/');
 url.searchParams.set('page',String(page));url.searchParams.set('limit',String(limit));
 if(organizationId)url.searchParams.set('organization_id',organizationId);
 const response=await fetchImpl(url.toString(),{method:'GET',headers:{authorization:'Bearer '+accessToken,accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(12000)});
 if(!response.ok){const error=new Error('Polar product catalog lookup failed with HTTP '+response.status);error.providerStatus=response.status;throw error;}
 const body=await response.json();
 if(!body||!Array.isArray(body.items)||!body.pagination||!Number.isSafeInteger(body.pagination.total_count)||body.pagination.total_count<0||!Number.isInteger(body.pagination.max_page)||body.pagination.max_page<1||body.items.length>limit||body.pagination.total_count<body.items.length)throw new Error('Polar returned an invalid product catalog response');
 const expectedMaxPage=Math.max(1,Math.ceil(body.pagination.total_count/limit));
 if(body.pagination.max_page!==expectedMaxPage||body.pagination.max_page<page)throw new Error('Polar product catalog pagination is inconsistent; refusing incomplete reconciliation');
 const seen=new Set();
 for(const product of body.items){
  if(!product||typeof product.id!=='string'||!UUID_ANY.test(product.id)||seen.has(product.id)||!Array.isArray(product.prices))throw new Error('Polar returned an invalid or duplicate catalog product');
  seen.add(product.id);
 }
 return {items:body.items,pagination:{totalCount:body.pagination.total_count,maxPage:body.pagination.max_page,page,limit}};
}

export async function createPolarProduct({accessToken,catalog,dbPool,apiBaseUrl='https://api.polar.sh',fetchImpl=fetch}) {
 if(typeof accessToken!=='string'||accessToken.length<20)throw new Error('Polar access token is not configured');
 if(!dbPool||typeof dbPool.connect!=='function')throw new Error('A PostgreSQL pool is required to prevent concurrent duplicate Polar products');
 const catalogVersion=catalog.version??Number(catalog.metadata?.iom_catalog_version??1);
 const origin=polarApiOrigin(apiBaseUrl),payload=buildPolarProductPayload({...catalog,catalogVersion});
 return withPolarCatalogAdvisoryLock(dbPool,catalog.catalogKey,async()=>{
  const existing=await listPolarProducts({accessToken,organizationId:catalog.organizationId||null,page:1,limit:100,apiBaseUrl,fetchImpl});
  const duplicate=existing.items.find(product=>product.metadata?.iom_catalog_key===catalog.catalogKey&&Number(product.metadata?.iom_catalog_version??1)===catalogVersion);
  if(duplicate)throw new Error('Polar catalog key already exists; refusing to create a duplicate product');
  if(existing.pagination.maxPage>1)throw new Error('Polar catalog exceeds one page; complete catalog reconciliation before creating products');
  const response=await fetchImpl(origin+'/v1/products/',{method:'POST',headers:{authorization:'Bearer '+accessToken,'content-type':'application/json',accept:'application/json'},body:JSON.stringify({...payload,...(catalog.organizationId?{organization_id:catalog.organizationId}:{})}),redirect:'error',signal:AbortSignal.timeout(12000)});
  if(!response.ok){const error=new Error('Polar product creation failed with HTTP '+response.status);error.providerStatus=response.status;throw error;}
  const product=await response.json();
  if(!product||!UUID_ANY.test(String(product.id||''))||product.metadata?.iom_catalog_key!==catalog.catalogKey||Number(product.metadata?.iom_catalog_version??1)!==catalogVersion||product.visibility!=='draft'||!Array.isArray(product.prices)||product.prices.length!==1||!UUID_ANY.test(String(product.prices[0]?.id||''))||product.prices[0].amount_type!=='fixed'||product.prices[0].price_amount!==payload.prices[0].price_amount||String(product.prices[0].price_currency).toLowerCase()!=='usd'||(product.recurring_interval??null)!==(catalog.recurringInterval||null))throw new Error('Polar product response does not match the requested immutable catalog version');
  return {productId:product.id,priceId:product.prices[0].id,catalogKey:catalog.catalogKey,name:product.name,visibility:product.visibility,recurringInterval:product.recurring_interval??null,prices:product.prices};
 });
}


export async function withPolarCatalogAdvisoryLock(pool,catalogKey,work) {
 if(!pool||typeof pool.connect!=='function')throw new Error('A PostgreSQL pool is required for Polar catalog locking');
 if(typeof catalogKey!=='string'||!/^[a-z0-9][a-z0-9._-]{2,79}$/.test(catalogKey)||typeof work!=='function')throw new Error('Invalid Polar catalog lock request');
 const client=await pool.connect();
 const lockKey='ioapimarket:polar-catalog:'+catalogKey;
 let acquired=false;
 try {
  await client.query('SELECT pg_advisory_lock(hashtext($1))',[lockKey]);
  acquired=true;
  return await work();
 } finally {
  if(acquired){try{await client.query('SELECT pg_advisory_unlock(hashtext($1))',[lockKey]);}finally{client.release();}}
  else client.release();
 }
}


export async function fetchPolarSubscription({accessToken,subscriptionId,apiBaseUrl='https://api.polar.sh',fetchImpl=fetch}) {
 if(typeof accessToken!=='string'||accessToken.length<20)throw new Error('Polar access token is not configured');
 if(typeof subscriptionId!=='string'||!UUID_ANY.test(subscriptionId))throw new Error('A valid Polar subscription UUID is required');
 const origin=polarApiOrigin(apiBaseUrl);
 const response=await fetchImpl(origin+'/v1/subscriptions/'+encodeURIComponent(subscriptionId),{
  method:'GET',headers:{authorization:'Bearer '+accessToken,accept:'application/json'},
  redirect:'error',signal:AbortSignal.timeout(12000)
 });
 if(!response.ok){const error=new Error('Polar subscription lookup failed with HTTP '+response.status);error.providerStatus=response.status;throw error;}
 const subscription=await response.json();
 if(!subscription||typeof subscription!=='object'||Array.isArray(subscription)||subscription.id!==subscriptionId)throw new Error('Polar returned a mismatched subscription resource');
 return subscription;
}

export function verifyPolarSubscriptionSnapshot(subscription,{subscriptionId,customerId,externalBuyerId,catalog}) {
 const statuses=['incomplete','incomplete_expired','trialing','active','past_due','canceled','unpaid','paused','trial_ended','revoked'];
 if(!subscription||typeof subscription!=='object'||Array.isArray(subscription))return false;
 if(!UUID_ANY.test(String(subscriptionId||''))||!UUID_ANY.test(String(customerId||''))||!UUID_ANY.test(String(externalBuyerId||'')))return false;
 if(!catalog||!UUID_ANY.test(String(catalog.productId||''))||!UUID_ANY.test(String(catalog.priceId||''))||!Number.isSafeInteger(catalog.priceAmountMinor)||!['month','year'].includes(catalog.recurringInterval)||!Number.isInteger(catalog.recurringIntervalCount)||catalog.recurringIntervalCount<1)return false;
 const priceList=Array.isArray(subscription.prices)?subscription.prices:[];
 const price=priceList.find(item=>item?.id===catalog.priceId);
 const start=Date.parse(subscription.current_period_start),end=Date.parse(subscription.current_period_end);
 const modified=Date.parse(subscription.modified_at||subscription.created_at);
 return subscription.id===subscriptionId
  &&subscription.customer_id===customerId
  &&subscription.customer?.id===customerId
  &&subscription.customer?.external_id===externalBuyerId
  &&subscription.product_id===catalog.productId
  &&subscription.product?.id===catalog.productId
  &&subscription.product?.metadata?.iom_catalog_key===catalog.catalogKey
  &&price?.product_id===catalog.productId
  &&price?.amount_type==='fixed'
  &&price?.price_amount===catalog.priceAmountMinor
  &&String(price?.price_currency||'').toLowerCase()==='usd'
  &&Number(subscription.amount)===catalog.priceAmountMinor
  &&String(subscription.currency||'').toLowerCase()==='usd'
  &&subscription.recurring_interval===catalog.recurringInterval
  &&subscription.recurring_interval_count===catalog.recurringIntervalCount
  &&statuses.includes(subscription.status)
  &&Number.isFinite(start)&&Number.isFinite(end)&&end>start
  &&Number.isFinite(modified)
  &&typeof subscription.cancel_at_period_end==='boolean';
}


function canonicalCatalogJson(value) {
 if(Array.isArray(value))return '['+value.map(canonicalCatalogJson).join(',')+']';
 if(value&&typeof value==='object')return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonicalCatalogJson(value[key])).join(',')+'}';
 return JSON.stringify(value);
}

export async function ingestPolarUsageEvent({accessToken,eventId,externalCustomerId,timestamp=new Date().toISOString(),metadata={},apiBaseUrl='https://api.polar.sh',fetchImpl=fetch}) {
 if(typeof accessToken!=='string'||accessToken.length<20)throw new Error('Polar access token is not configured');
 if(!UUID_ANY.test(String(eventId||''))||!UUID_ANY.test(String(externalCustomerId||'')))throw new Error('Polar usage event requires stable event and Buyer UUIDs');
 const occurredAt=new Date(timestamp);
 if(!Number.isFinite(occurredAt.getTime())||Math.abs(Date.now()-occurredAt.getTime())>90*86400000)throw new Error('Polar usage event timestamp is invalid or outside the permitted replay window');
 if(!metadata||typeof metadata!=='object'||Array.isArray(metadata))throw new Error('Polar usage event metadata must be an object');
 const metadataJson=JSON.stringify(metadata);
 if(Buffer.byteLength(metadataJson,'utf8')>8192)throw new Error('Polar usage event metadata exceeds the permitted size');
 const base=new URL(apiBaseUrl);
 if(base.protocol!=='https:'||base.hostname!=='api.polar.sh'||base.pathname!=='/'||base.search||base.hash)throw new Error('Polar API base URL must be the official production API origin');
 const response=await fetchImpl(new URL('/v1/events/ingest',base).toString(),{
  method:'POST',
  headers:{Authorization:'Bearer '+accessToken,'Content-Type':'application/json'},
  body:JSON.stringify({events:[{name:'ioapimarket.api_call.completed',external_customer_id:externalCustomerId,external_id:eventId,timestamp:occurredAt.toISOString(),metadata}]}),
  redirect:'error',
  signal:AbortSignal.timeout(12000)
 });
 let body;try{body=await response.json();}catch{throw new Error('Polar usage ingestion returned an invalid response');}
 if(!response.ok){const error=new Error('Polar usage ingestion failed with HTTP '+response.status);error.providerStatus=response.status;throw error;}
 if(!body||!Number.isSafeInteger(body.inserted)||!Number.isSafeInteger(body.duplicates)||body.inserted<0||body.duplicates<0||body.inserted+body.duplicates!==1){
  throw new Error('Polar usage ingestion response did not confirm exactly one inserted or duplicate event');
 }
 return {inserted:body.inserted===1,duplicate:body.duplicates===1};
}

export async function persistPolarCatalogDraft({dbPool,catalog,createdBy=null}) {
 if(!dbPool||typeof dbPool.connect!=='function')throw new Error('A PostgreSQL pool is required to persist the Polar catalog mapping');
 if(!catalog||typeof catalog!=='object')throw new Error('Polar catalog draft is required');
 const {catalogKey,version,tier,chargeModel,recurringInterval=null,recurringIntervalCount=null,priceAmountMinor,productId,priceId,listingId=null,planId=null,entitlementConfig={},metadata={}}=catalog;
 if(typeof catalogKey!=='string'||!/^[a-z0-9][a-z0-9._-]{2,79}$/.test(catalogKey))throw new Error('Invalid Polar catalog key');
 if(!Number.isInteger(version)||version<1)throw new Error('Polar catalog version must be a positive integer');
 if(!['basic','plus','pro','custom'].includes(tier))throw new Error('Invalid Polar catalog tier');
 if(!['one_time','subscription'].includes(chargeModel))throw new Error('Invalid Polar catalog charge model');
 if(chargeModel==='subscription'&&!['month','year'].includes(recurringInterval))throw new Error('Polar subscription catalog requires monthly or yearly recurrence');
 if(chargeModel==='subscription'&&(!Number.isInteger(recurringIntervalCount)||recurringIntervalCount<1||recurringIntervalCount>999))throw new Error('Invalid Polar recurring interval count');
 if(chargeModel==='one_time'&&(recurringInterval!==null||recurringIntervalCount!==null))throw new Error('One-time Polar products cannot have a recurring interval');
 if(!Number.isSafeInteger(priceAmountMinor)||priceAmountMinor<1||priceAmountMinor>999999999)throw new Error('Invalid Polar catalog price amount');
 if(!UUID_ANY.test(String(productId||''))||!UUID_ANY.test(String(priceId||'')))throw new Error('Polar catalog product and price UUIDs are required');
 if((listingId===null)!==(planId===null))throw new Error('Polar marketplace catalog mapping requires both listingId and planId');
 if(listingId!==null&&(!UUID_ANY.test(String(listingId))||!UUID_ANY.test(String(planId))||chargeModel!=='subscription'||recurringIntervalCount!==1||!['basic','plus','pro'].includes(tier)||priceAmountMinor<1000||priceAmountMinor>99999999))throw new Error('Polar marketplace catalog mapping requires a valid USD per-skill subscription plan and supported fixed price');
 if(createdBy!==null&&!UUID_ANY.test(String(createdBy)))throw new Error('Invalid Polar catalog creator ID');
 if(!entitlementConfig||typeof entitlementConfig!=='object'||Array.isArray(entitlementConfig)||!metadata||typeof metadata!=='object'||Array.isArray(metadata))throw new Error('Polar catalog entitlement config and metadata must be objects');
 const client=await dbPool.connect();
 try {
  await client.query('BEGIN');
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',['ioapimarket:polar-catalog:'+catalogKey]);
  const prior=(await client.query('SELECT id,tier,charge_model,recurring_interval,recurring_interval_count,currency,price_amount_minor::text AS price_amount_minor,polar_product_id,polar_price_id,listing_id,plan_id,entitlement_config,metadata,status FROM marketplace_polar_catalog_versions WHERE catalog_key=$1 AND version=$2 FOR UPDATE',[catalogKey,version])).rows[0];
  if(prior){
   const same=prior.tier===tier&&prior.charge_model===chargeModel&&prior.recurring_interval===recurringInterval&&prior.recurring_interval_count===recurringIntervalCount&&prior.currency==='USD'&&BigInt(prior.price_amount_minor)===BigInt(priceAmountMinor)&&prior.polar_product_id===productId&&prior.polar_price_id===priceId&&prior.listing_id===listingId&&prior.plan_id===planId&&canonicalCatalogJson(prior.entitlement_config||{})===canonicalCatalogJson(entitlementConfig)&&canonicalCatalogJson(prior.metadata||{})===canonicalCatalogJson(metadata);
   if(!same||prior.status!=='draft')throw new Error('Polar catalog key/version already exists with different terms or is no longer a draft');
   await client.query('COMMIT');
   return {catalogVersionId:prior.id,catalogKey,version,duplicate:true};
  }
  const latest=(await client.query('SELECT COALESCE(MAX(version),0)::int AS version FROM marketplace_polar_catalog_versions WHERE catalog_key=$1',[catalogKey])).rows[0]?.version||0;
  if(version!==latest+1)throw new Error('Polar catalog versions must be inserted sequentially; reconcile the latest version first');
  const inserted=await client.query(
   "INSERT INTO marketplace_polar_catalog_versions(catalog_key,version,tier,charge_model,recurring_interval,recurring_interval_count,currency,price_amount_minor,polar_product_id,polar_price_id,listing_id,plan_id,visibility,status,entitlement_config,metadata,created_by) VALUES($1,$2,$3,$4,$5,$6,'USD',$7,$8,$9,$10,$11,'draft','draft',$12::jsonb,$13::jsonb,$14) RETURNING id",
   [catalogKey,version,tier,chargeModel,recurringInterval,recurringIntervalCount,String(priceAmountMinor),productId,priceId,listingId,planId,JSON.stringify(entitlementConfig),JSON.stringify(metadata),createdBy]
  );
  if(!inserted.rows[0]?.id)throw new Error('Polar catalog draft could not be persisted');
  await client.query('COMMIT');
  return {catalogVersionId:inserted.rows[0].id,catalogKey,version,duplicate:false};
 }catch(error){
  try{await client.query('ROLLBACK');}catch{}
  throw error;
 }finally{client.release();}
}


export async function persistPolarSubscriptionSnapshot({dbPool,providerEventId,eventType,payloadSha256,subscription}) {
 if(!dbPool||typeof dbPool.connect!=='function')throw new Error('A PostgreSQL pool is required for Polar subscription persistence');
 if(typeof providerEventId!=='string'||providerEventId.length<1||providerEventId.length>200||!/^[A-Za-z0-9._:-]+$/.test(providerEventId))throw new Error('Invalid Polar subscription event ID');
 const supportedEvents=['subscription.created','subscription.updated','subscription.active','subscription.canceled','subscription.uncanceled','subscription.revoked','subscription.past_due'];
 if(!supportedEvents.includes(eventType))throw new Error('Unsupported Polar subscription event type');
 if(typeof payloadSha256!=='string'||!/^[0-9a-f]{64}$/.test(payloadSha256))throw new Error('Invalid Polar subscription event payload hash');
 if(!subscription||typeof subscription!=='object'||Array.isArray(subscription)||!UUID_ANY.test(String(subscription.id||'')))throw new Error('Invalid authoritative Polar subscription');
 const modifiedAt=Date.parse(subscription.modified_at||subscription.created_at);
 const createdAt=Date.parse(subscription.created_at);
 if(!Number.isFinite(modifiedAt)||!Number.isFinite(createdAt))throw new Error('Polar subscription timestamps are invalid');
 const externalBuyerId=String(subscription.customer?.external_id||'');
 if(!UUID_ANY.test(externalBuyerId))throw new Error('Polar subscription is not bound to an internal Buyer UUID');
 const priceMatches=(Array.isArray(subscription.prices)?subscription.prices:[]).filter(price=>price?.amount_type==='fixed'&&String(price.price_currency||'').toLowerCase()==='usd'&&price.product_id===subscription.product_id&&price.price_amount===subscription.amount);
 if(priceMatches.length!==1)throw new Error('Polar subscription has an ambiguous or unsupported fixed price');
 const polarPriceId=priceMatches[0].id;
 if(!UUID_ANY.test(String(polarPriceId||'')))throw new Error('Polar subscription price ID is invalid');
 const catalogKey=String(subscription.product?.metadata?.iom_catalog_key||'');
 const client=await dbPool.connect();
 try {
  await client.query('BEGIN');
  const eventInsert=await client.query(
   "INSERT INTO marketplace_polar_subscription_events(provider_event_id,event_type,payload_sha256,polar_subscription_id,event_created_at,metadata) VALUES($1,$2,$3,$4,$5,$6::jsonb) ON CONFLICT(provider_event_id) DO NOTHING RETURNING id",
   [providerEventId,eventType,payloadSha256,subscription.id,new Date(modifiedAt).toISOString(),JSON.stringify({catalogKey:catalogKey||null,buyerId:externalBuyerId})]
  );
  if(!eventInsert.rowCount){
   const prior=(await client.query("SELECT id,event_type,payload_sha256,processing_status FROM marketplace_polar_subscription_events WHERE provider_event_id=$1 FOR UPDATE",[providerEventId])).rows[0];
   if(!prior||prior.event_type!==eventType||prior.payload_sha256!==payloadSha256)throw new Error('Polar subscription event ID was reused with different evidence');
   if(prior.processing_status==='processed'||prior.processing_status==='rejected'){
    await client.query('COMMIT');
    return {processing:prior.processing_status,duplicate:true};
   }
  }
  const catalog=(await client.query(
   "SELECT catalog_key,version,tier,charge_model,recurring_interval,recurring_interval_count,currency,price_amount_minor::text AS price_amount_minor,polar_product_id,polar_price_id,status,retired_at FROM marketplace_polar_catalog_versions WHERE catalog_key=$1 AND polar_product_id=$2 AND polar_price_id=$3 AND charge_model='subscription' AND status IN ('active','retired','blocked')",
   [catalogKey,subscription.product_id,polarPriceId]
  )).rows[0];
  const manualReview=async code=>{
   await client.query("UPDATE marketplace_polar_subscription_events SET processing_status='manual_review',error_code=$1 WHERE provider_event_id=$2",[code,providerEventId]);
   await client.query('COMMIT');
   return {processing:'manual_review',duplicate:!eventInsert.rowCount,reason:code};
  };
  if(!catalog)return await manualReview('catalog_mapping_not_found');
  const buyer=(await client.query('SELECT id FROM marketplace_customers WHERE id=$1',[externalBuyerId])).rows[0];
  if(!buyer)return await manualReview('buyer_mapping_not_found');
  const catalogSnapshot={catalogKey:catalog.catalog_key,productId:catalog.polar_product_id,priceId:catalog.polar_price_id,priceAmountMinor:Number(catalog.price_amount_minor),recurringInterval:catalog.recurring_interval,recurringIntervalCount:catalog.recurring_interval_count};
  if(!verifyPolarSubscriptionSnapshot(subscription,{subscriptionId:subscription.id,customerId:subscription.customer_id,externalBuyerId,catalog:catalogSnapshot}))return await manualReview('subscription_snapshot_mismatch');
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',['ioapimarket:polar-subscription:'+externalBuyerId+':'+catalog.catalog_key]);
  const existing=(await client.query('SELECT * FROM marketplace_polar_subscriptions WHERE polar_subscription_id=$1 FOR UPDATE',[subscription.id])).rows[0];
  const periodStart=new Date(subscription.current_period_start).toISOString();
  const periodEnd=new Date(subscription.current_period_end).toISOString();
  const providerCreatedAt=new Date(createdAt).toISOString();
  const providerModifiedAt=new Date(modifiedAt).toISOString();
  if(!existing&&catalog.status==='blocked')return await manualReview('blocked_catalog_new_subscription');
  if(!existing&&catalog.status==='retired'&&catalog.retired_at&&createdAt>=Date.parse(catalog.retired_at))return await manualReview('retired_catalog_new_subscription');
  if(existing){
   const identityMatches=String(existing.customer_id)===externalBuyerId&&existing.catalog_key===catalog.catalog_key&&existing.catalog_version===catalog.version&&existing.polar_customer_id===subscription.customer_id&&existing.polar_product_id===catalog.polar_product_id&&existing.polar_price_id===catalog.polar_price_id;
   if(!identityMatches)return await manualReview('subscription_identity_conflict');
   const existingModified=Date.parse(existing.last_event_created_at);
   if(existingModified>modifiedAt){
    await client.query("UPDATE marketplace_polar_subscription_events SET processing_status='processed',processed_at=now(),metadata=metadata||'{\"stale_snapshot\":true}'::jsonb WHERE provider_event_id=$1",[providerEventId]);
    await client.query('COMMIT');
    return {processing:'processed',duplicate:!eventInsert.rowCount,stale:true};
   }
   if(existingModified===modifiedAt){
    const same=existing.status===subscription.status&&String(existing.price_amount_minor)===String(subscription.amount)&&existing.recurring_interval===subscription.recurring_interval&&existing.recurring_interval_count===subscription.recurring_interval_count&&new Date(existing.current_period_start).getTime()===Date.parse(periodStart)&&new Date(existing.current_period_end).getTime()===Date.parse(periodEnd)&&existing.cancel_at_period_end===subscription.cancel_at_period_end;
    if(!same)return await manualReview('subscription_timestamp_conflict');
    await client.query("UPDATE marketplace_polar_subscription_events SET processing_status='processed',processed_at=now() WHERE provider_event_id=$1",[providerEventId]);
    await client.query('COMMIT');
    return {processing:'processed',duplicate:!eventInsert.rowCount};
   }
  }
  if(['trialing','active','past_due','paused'].includes(subscription.status)){
   const conflict=(await client.query("SELECT polar_subscription_id FROM marketplace_polar_subscriptions WHERE customer_id=$1 AND catalog_key=$2 AND polar_subscription_id<>$3 AND status IN ('trialing','active','past_due','paused') FOR UPDATE",[externalBuyerId,catalog.catalog_key,subscription.id])).rows[0];
   if(conflict)return await manualReview('duplicate_active_subscription');
  }
  const values=[externalBuyerId,subscription.customer_id,subscription.id,catalog.catalog_key,catalog.version,catalog.polar_product_id,catalog.polar_price_id,'USD',String(subscription.amount),subscription.recurring_interval,subscription.recurring_interval_count,subscription.status,periodStart,periodEnd,subscription.cancel_at_period_end,subscription.canceled_at||null,subscription.ended_at||null,providerCreatedAt,providerModifiedAt,providerModifiedAt,providerEventId];
  if(existing){
   await client.query(
    "UPDATE marketplace_polar_subscriptions SET customer_id=$1,polar_customer_id=$2,polar_subscription_id=$3,catalog_key=$4,catalog_version=$5,polar_product_id=$6,polar_price_id=$7,currency=$8,price_amount_minor=$9,recurring_interval=$10,recurring_interval_count=$11,status=$12,current_period_start=$13,current_period_end=$14,cancel_at_period_end=$15,canceled_at=$16,ended_at=$17,provider_created_at=$18,provider_modified_at=$19,last_event_created_at=$20,last_event_id=$21,updated_at=now() WHERE polar_subscription_id=$3",
    values
   );
  }else{
   await client.query(
    "INSERT INTO marketplace_polar_subscriptions(customer_id,polar_customer_id,polar_subscription_id,catalog_key,catalog_version,polar_product_id,polar_price_id,currency,price_amount_minor,recurring_interval,recurring_interval_count,status,current_period_start,current_period_end,cancel_at_period_end,canceled_at,ended_at,provider_created_at,provider_modified_at,last_event_created_at,last_event_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)",
    values
   );
  }
  await client.query("UPDATE marketplace_polar_subscription_events SET processing_status='processed',processed_at=now() WHERE provider_event_id=$1",[providerEventId]);
  await client.query('COMMIT');
  return {processing:'processed',duplicate:!eventInsert.rowCount};
 }catch(error){
  try{await client.query('ROLLBACK');}catch{}
  throw error;
 }finally{client.release();}
}
