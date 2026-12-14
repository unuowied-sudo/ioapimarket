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

export function buildPolarCheckoutPayload({productId,amountMinor,intentId,customerId,email,successUrl,returnUrl}) {
 if(typeof productId!=='string'||!UUID_ANY.test(productId))throw new Error('A valid Polar product UUID is required');
 if(!Number.isSafeInteger(amountMinor)||amountMinor<1000||amountMinor>99999999)throw new Error('Polar checkout amount is outside the permitted range');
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
  amount:amountMinor,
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

export async function createPolarCheckout({accessToken,productId,amountMinor,intentId,customerId,email,successUrl,returnUrl,apiBaseUrl='https://api.polar.sh',fetchImpl=fetch}) {
 if(typeof accessToken!=='string'||accessToken.length<20)throw new Error('Polar access token is not configured');
 const base=new URL(apiBaseUrl);
 if(base.protocol!=='https:'||base.hostname!=='api.polar.sh'||base.pathname!=='/'||base.search||base.hash)throw new Error('Polar API base URL must be the official production API origin');
 const payload=buildPolarCheckoutPayload({productId,amountMinor,intentId,customerId,email,successUrl,returnUrl});
 const response=await fetchImpl('https://api.polar.sh/v1/checkouts',{
  method:'POST',
  headers:{authorization:'Bearer '+accessToken,'content-type':'application/json',accept:'application/json'},
  body:JSON.stringify(payload),
  signal:AbortSignal.timeout(12000)
 });
 if(!response.ok){const error=new Error('Polar checkout creation failed with HTTP '+response.status);error.providerStatus=response.status;throw error;}
 const body=await response.json();
 if(typeof body?.id!=='string'||!UUID_ANY.test(body.id)||typeof body?.url!=='string')throw new Error('Polar returned an invalid checkout response');
 let checkoutUrl;try{checkoutUrl=new URL(body.url);}catch{throw new Error('Polar returned an invalid checkout URL');}
 if(checkoutUrl.protocol!=='https:'||!/(^|\.)polar\.sh$/i.test(checkoutUrl.hostname)||checkoutUrl.username||checkoutUrl.password)throw new Error('Polar returned an untrusted checkout URL');
 if(body.status!=='open'||body.currency!=='usd'||body.amount!==amountMinor||body.product_id!==productId)throw new Error('Polar checkout response does not match the requested payment intent');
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

export function verifyPolarPaidOrder(order,{orderId,intentId,customerId,productId,checkoutId,amountMinor}) {
 if(!order||typeof order!=='object'||Array.isArray(order))return false;
 if(!UUID_ANY.test(String(orderId||''))||!UUID.test(String(intentId||''))||!UUID_ANY.test(String(customerId||''))||!UUID_ANY.test(String(productId||''))||!UUID_ANY.test(String(checkoutId||'')))return false;
 if(!Number.isSafeInteger(amountMinor)||amountMinor<1000||amountMinor>99999999)return false;
 return order.id===orderId
  &&order.status==='paid'
  &&order.paid===true
  &&String(order.currency||'').toLowerCase()==='usd'
  &&order.subtotal_amount===amountMinor
  &&order.product_id===productId
  &&order.checkout_id===checkoutId
  &&order.metadata?.iom_payment_provider==='polar'
  &&order.metadata?.iom_payment_intent_id===intentId
  &&order.customer?.external_id===customerId;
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
 if(typeof email!=='string'||email.length>254||!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email))throw new Error('A valid verified Buyer email is required');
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
 if(portalUrl.protocol!=='https:'||!/(^|\\.)polar\\.sh$/i.test(portalUrl.hostname)||portalUrl.username||portalUrl.password)throw new Error('Polar returned an untrusted customer portal URL');
 if(body.customer_id!==customerId||typeof body.token!=='string'||!body.token||!Number.isFinite(Date.parse(body.expires_at)))throw new Error('Polar customer portal session does not match the requested customer');
 return {portalUrl:portalUrl.toString(),expiresAt:body.expires_at};
}
