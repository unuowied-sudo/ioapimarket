const API_URL='https://api.lemonsqueezy.com/v1/checkouts';

function positiveId(value) {
 const text=String(value??'');
 return /^[1-9][0-9]{0,15}$/.test(text)&&Number.isSafeInteger(Number(text))?text:null;
}

export function buildLemonSqueezyCheckoutPayload({storeId,variantId,amountMinor,intentId,email,redirectUrl,testMode=false,expiresAt}) {
 const store=positiveId(storeId),variant=positiveId(variantId);
 if(!store||!variant)throw new Error('Lemon Squeezy store and variant IDs must be positive numeric IDs');
 if(!Number.isSafeInteger(amountMinor)||amountMinor<1000||amountMinor>1000000000)throw new Error('Lemon Squeezy checkout amount is outside the permitted range');
 if(typeof intentId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(intentId))throw new Error('A valid internal payment intent ID is required');
 const redirect=new URL(redirectUrl);
 const expires=new Date(expiresAt||Date.now()+30*60*1000);
 if(!Number.isFinite(expires.getTime())||expires.getTime()<=Date.now())throw new Error('Lemon Squeezy checkout expiry must be in the future');
 if(redirect.protocol!=='https:'||redirect.username||redirect.password||redirect.hash)throw new Error('Lemon Squeezy redirect URL must be a credential-free HTTPS URL');
 return {data:{
  type:'checkouts',
  attributes:{
   custom_price:amountMinor,
   product_options:{enabled_variants:[Number(variant)],redirect_url:redirect.toString(),receipt_button_text:'Return to IO API Market'},
   checkout_options:{embed:false,discount:false,locale:'en'},
   checkout_data:{email:String(email||'').slice(0,254),custom:{wallet_topup_intent_id:intentId}},
   expires_at:expires.toISOString(),
   test_mode:Boolean(testMode)
  },
  relationships:{store:{data:{type:'stores',id:store}},variant:{data:{type:'variants',id:variant}}}
 }};
}

export async function createLemonSqueezyCheckout({apiKey,storeId,variantId,amountMinor,intentId,email,redirectUrl,testMode=false,expiresAt,fetchImpl=fetch}) {
 if(typeof apiKey!=='string'||apiKey.length<20)throw new Error('Lemon Squeezy API key is not configured');
 const payload=buildLemonSqueezyCheckoutPayload({storeId,variantId,amountMinor,intentId,email,redirectUrl,testMode,expiresAt});
 const response=await fetchImpl(API_URL,{method:'POST',headers:{accept:'application/vnd.api+json','content-type':'application/vnd.api+json',authorization:'Bearer '+apiKey},body:JSON.stringify(payload),signal:AbortSignal.timeout(12000)});
 if(!response.ok)throw new Error('Lemon Squeezy checkout creation failed with HTTP '+response.status);
 const body=await response.json();
 const id=body?.data?.id,url=body?.data?.attributes?.url;
 if(body?.data?.type!=='checkouts'||typeof id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)||typeof url!=='string')throw new Error('Lemon Squeezy returned an invalid checkout response');
 let parsed;try{parsed=new URL(url);}catch{throw new Error('Lemon Squeezy returned an invalid checkout URL');}
 if(parsed.protocol!=='https:'||!parsed.hostname.endsWith('.lemonsqueezy.com')||!parsed.pathname.startsWith('/checkout/'))throw new Error('Lemon Squeezy returned an untrusted checkout URL');
 return {checkoutId:id,checkoutUrl:url};
}

export function validateLemonSqueezyWalletOrder(body,{storeId,variantId,amountMinor,intentId,testMode=false}) {
 const meta=body?.meta,resource=body?.data,attrs=resource?.attributes,custom=meta?.custom_data,item=attrs?.first_order_item;
 if(meta?.event_name!=='order_created'||resource?.type!=='orders'||!/^[0-9]{1,24}$/.test(String(resource.id||'')))return {ok:false,reason:'invalid_order_event'};
 if(String(custom?.wallet_topup_intent_id||'')!==String(intentId))return {ok:false,reason:'payment_intent_mismatch'};
 if(Number(attrs?.store_id)!==Number(storeId)||attrs?.currency!=='USD'||attrs?.status!=='paid'||attrs?.refunded===true||attrs?.refunded_at!=null)return {ok:false,reason:'order_status_or_store_mismatch'};
 const observedTestMode=typeof attrs?.test_mode==='boolean'?attrs.test_mode:item?.test_mode;
 if(typeof observedTestMode!=='boolean'||observedTestMode!==Boolean(testMode))return {ok:false,reason:'test_mode_mismatch'};
 if(!item||!Number.isSafeInteger(item.variant_id)||item.variant_id!==Number(variantId)||!Number.isSafeInteger(item.price)||item.price!==amountMinor)return {ok:false,reason:'order_amount_or_variant_mismatch'};
 if(Number(attrs?.discount_total||0)!==0)return {ok:false,reason:'discounted_order_not_supported'};
 if(typeof item.test_mode==='boolean'&&item.test_mode!==Boolean(testMode))return {ok:false,reason:'order_item_test_mode_mismatch'};
 return {ok:true,orderId:String(resource.id)};
}
