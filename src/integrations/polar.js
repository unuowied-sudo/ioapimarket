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

export function buildPolarCheckoutPayload({productId,amountMinor,intentId,customerId,email,successUrl,returnUrl,minimumAmountMinor=1000}) {
 if(typeof productId!=='string'||!UUID_ANY.test(productId))throw new Error('A valid Polar product UUID is required');
 if(!Number.isSafeInteger(minimumAmountMinor)||minimumAmountMinor<1||minimumAmountMinor>99999999||!Number.isSafeInteger(amountMinor)||amountMinor<minimumAmountMinor||amountMinor>99999999)throw new Error('Polar checkout amount is outside the permitted range');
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

export async function createPolarCheckout({accessToken,productId,amountMinor,intentId,customerId,email,successUrl,returnUrl,minimumAmountMinor=1000,apiBaseUrl='https://api.polar.sh',fetchImpl=fetch}) {
 if(typeof accessToken!=='string'||accessToken.length<20)throw new Error('Polar access token is not configured');
 const base=new URL(apiBaseUrl);
 if(base.protocol!=='https:'||base.hostname!=='api.polar.sh'||base.pathname!=='/'||base.search||base.hash)throw new Error('Polar API base URL must be the official production API origin');
 const payload=buildPolarCheckoutPayload({productId,amountMinor,intentId,customerId,email,successUrl,returnUrl,minimumAmountMinor});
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

export async function fetchPolarProduct({accessToken,productId,apiBaseUrl='https://api.polar.sh',fetchImpl=fetch}) {
 if(typeof accessToken!=='string'||accessToken.length<20)throw new Error('Polar access token is not configured');
 if(typeof productId!=='string'||!UUID_ANY.test(productId))throw new Error('A valid Polar product UUID is required');
 let base;try{base=new URL(apiBaseUrl);}catch{throw new Error('Polar API base URL is invalid');}
 if(base.protocol!=='https:'||base.hostname!=='api.polar.sh'||base.pathname!=='/'||base.search||base.hash)throw new Error('Polar API base URL must be the official production API origin');
 const response=await fetchImpl('https://api.polar.sh/v1/products/'+encodeURIComponent(productId),{
  method:'GET',
  headers:{authorization:'Bearer '+accessToken,accept:'application/json'},
  redirect:'error',
  signal:AbortSignal.timeout(12000)
 });
 if(!response.ok){const error=new Error('Polar product lookup failed with HTTP '+response.status);error.providerStatus=response.status;throw error;}
 const product=await response.json();
 if(!product||typeof product!=='object'||Array.isArray(product)||product.id!==productId)throw new Error('Polar product lookup returned a mismatched product');
 return product;
}

export function verifyPolarRecurringProduct(product,{productId,interval}) {
 if(!product||typeof product!=='object'||Array.isArray(product)||!UUID_ANY.test(String(productId||'')))return false;
 const customUsdPrice=Array.isArray(product.prices)&&product.prices.some(price=>
  price&&price.amount_type==='custom'&&price.is_archived!==true&&(!price.price_currency||String(price.price_currency).toLowerCase()==='usd')
 );
 return product.id===productId
  &&product.is_recurring===true
  &&product.is_archived!==true
  &&['public','private'].includes(product.visibility)
  &&product.recurring_interval===interval
  &&Number(product.recurring_interval_count||1)===1
  &&customUsdPrice;
}

export function verifyPolarPaidOrder(order,{orderId,intentId,customerId,productId,checkoutId,amountMinor,minimumAmountMinor=1000,expectedRecurringInterval=null}) {
 if(!order||typeof order!=='object'||Array.isArray(order))return false;
 if(!UUID_ANY.test(String(orderId||''))||!UUID.test(String(intentId||''))||!UUID_ANY.test(String(customerId||''))||!UUID_ANY.test(String(productId||''))||!UUID_ANY.test(String(checkoutId||'')))return false;
 if(!Number.isSafeInteger(minimumAmountMinor)||minimumAmountMinor<1||minimumAmountMinor>99999999||!Number.isSafeInteger(amountMinor)||amountMinor<minimumAmountMinor||amountMinor>99999999)return false;
 return order.id===orderId
  &&order.status==='paid'
  &&order.paid===true
  &&String(order.currency||'').toLowerCase()==='usd'
  &&order.subtotal_amount===amountMinor
  &&order.product_id===productId
  &&order.checkout_id===checkoutId
  &&order.metadata?.iom_payment_provider==='polar'
  &&order.metadata?.iom_payment_intent_id===intentId
  &&order.customer?.external_id===customerId
  &&(!expectedRecurringInterval||(order.subscription?.recurring_interval===expectedRecurringInterval&&Number(order.subscription?.recurring_interval_count||1)===1));
}
