import 'dotenv/config';
import { roleAccessDenial } from './authz.js';
import { getRuntimeConfig } from './config.js';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import rawBody from 'fastify-raw-body';
import { randomUUID, createHmac, createHash, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { pool, initDatabase } from './db.js';
import { McpRuntime } from './mcp/runtime.js';
import { encryptMcpCredential, decryptMcpCredential } from './mcp/credentials.js';
import { validateRemoteEndpoint, validateSecretEnvName } from './mcp/policy.js';
import { hashPassword, verifyPassword, hashToken, createSessionToken } from './auth.js';
import { bootstrapOwner } from './owner-bootstrap.js';
import { parseCookies, trustedRequestOrigin } from './http/cookies.js';
import { randomSecret, sha256, buildGoogleAuthorizationUrl, exchangeGoogleCode, verifyGoogleIdToken, safeEqualText } from './auth/google-oauth.js';
import { PERMISSIONS, canReadMcpRegistry, canRequestTool, requiresHumanApproval, validateToolRequest } from './mcp/permissions.js';
import { canEditCampaign, canReviewCampaign, canSubmitCampaign } from './campaigns/policy.js';
import { generateContentDraft } from './ai/content-studio.js';
import { scoreCommunityFit, validateResearchUrl } from './marketing/research.js';
import { calculatePerformance, validateMetricInput } from './analytics/performance.js';
import { verifyBridgeSignature, validateTelegramBridgeEvent, payloadHash } from './integrations/telegram-bridge.js';
import { validateClaimRequest, validatePublishResult, deriveClaimToken } from './integrations/telegram-dispatch.js';
import { openApiTools, callOpenApiTool, validateBuyerToolArgs } from './marketplace/buyer-mcp.js';
import { encryptBankAccount, decryptBankAccount, bankAccountFingerprint, encryptPayoutIdentifier, decryptPayoutIdentifier, payoutIdentifierFingerprint, ensureBillingAccount, postBalancedTransaction, getBillingBalance, buildUsageLedgerPostings, buildOwnerRevenueAllocationPostings, calculatePayoutRequestAvailability, lockBillingAccounts, providerClearingOwnerRef } from './marketplace/billing.js';
import { createPayPalOrder, capturePayPalOrder, verifyBep20Payment, verifySolanaPayment, verifyTrc20Payment, amountMinorToTokenUnits, tronAddressHex, uniqueStablecoinAmount } from './marketplace/alternative-payments.js';
import { verifyOwnerPayoutWalletSignature } from './marketplace/payout-ownership.js';
import { calculateRevenueSplit, subscriptionExpiry, decideUsageCharge } from './marketplace/purchases.js';
import { processDueMarketplaceRefunds } from './marketplace/refunds.js';
import { verifyLemonSqueezyWebhook, providerWebhookPayloadHash, settlementEventIdentity } from './integrations/settlement-webhooks.js';
import { createLemonSqueezyCheckout, validateLemonSqueezyWalletOrder } from './integrations/lemon-squeezy.js';
import { lockBuyerWalletForException, lockBuyerWalletForSpending } from './marketplace/wallet-holds.js';
import { normalizeExternalReference } from './marketplace/provider-references.js';
import { verifyPayPalPayoutBatch } from './marketplace/provider-payouts.js';
const OFFICIAL_USDT_BEP20_CONTRACT='0x55d398326f99059ff775485246999027b3197955';
const OFFICIAL_USDC_SOLANA_MINT='EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const SOLANA_ADDRESS_PATTERN=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const here = path.dirname(fileURLToPath(import.meta.url));
const runtimeConfig = getRuntimeConfig(process.env);
const app = Fastify({
 logger: {
  level: process.env.LOG_LEVEL || 'info',
  redact: {
   paths: ['req.headers.authorization','req.headers.cookie','req.headers.x-callback-token',
    'req.headers.x-platform-signature','req.body.password','req.body.token','req.body.apiKey',
    'req.body.secret','req.body.bearerToken','req.body.webhookSecret'],
   censor: '[REDACTED]'
  }
 },
 bodyLimit: 256 * 1024,
 trustProxy: runtimeConfig.trustProxyHops
});
const port = runtimeConfig.port;
const host = runtimeConfig.host;
const origins = runtimeConfig.origins;
const runtime = new McpRuntime({ logger: app.log });
let refundWorkerTimer = null;
const publicUrl = process.env.APP_PUBLIC_URL || '';
const googleClientId = process.env.GOOGLE_OAUTH_CLIENT_ID || '';
const googleClientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET || '';
const ownerEmail = String(process.env.OWNER_EMAIL || '').trim().toLowerCase();
const cookieSecure = publicUrl.startsWith('https://');
const cookie = (name,value,{httpOnly=true,maxAge=2592000,sameSite='Lax'}={}) => name+'='+encodeURIComponent(value)+'; Path=/; Max-Age='+maxAge+'; SameSite='+sameSite+(httpOnly?'; HttpOnly':'')+(cookieSecure?'; Secure':'');
const clearCookie = (name,{httpOnly=true,sameSite='Lax'}={}) => cookie(name,'',{httpOnly,maxAge:0,sameSite});
const oauthRedirectUri = type => publicUrl.replace(/\/$/,'')+'/api/v1/auth/google/'+type+'/callback';
const buyerCookieName='iom_buyer_session', sellerCookieName='iom_seller_session', csrfCookieName='iom_csrf';

await app.register(rawBody, { field:'rawBody', global:false, encoding:'utf8', runFirst:true });
await app.register(helmet, { hsts: runtimeConfig.production ? { maxAge: 31536000, includeSubDomains: false, preload: false } : false, contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"], imgSrc: ["'self'", 'data:', 'https:'], connectSrc: ["'self'"], objectSrc: ["'none'"], baseUri: ["'self'"], frameAncestors: ["'none'"] } } });
await app.register(cors, { origin(origin, cb) { if (!origin || origins.includes(origin)) return cb(null, true); cb(new Error('Origin not allowed'), false); }, methods: ['GET','POST','PUT','PATCH','DELETE'], allowedHeaders: ['Authorization','Content-Type','X-CSRF-Token','MCP-Protocol-Version','Last-Event-ID','Idempotency-Key','Accept'] });
await app.register(rateLimit, { max: 120, timeWindow: '1 minute' });
await app.register(fastifyStatic, { root: path.resolve(here, '../public'), prefix: '/' });

const publicApiPaths = new Set(['/api/v1/customers/me','/api/v1/auth/google/buyer/start','/api/v1/auth/google/buyer/callback','/api/v1/auth/google/seller/start','/api/v1/auth/google/seller/callback','/api/v1/auth/login','/api/v1/integrations/telegram/events','/api/v1/integrations/telegram/campaigns/claim','/api/v1/integrations/telegram/campaigns/result','/api/v1/storefront/categories','/api/v1/storefront/apis','/api/v1/storefront/apis/popular','/api/v1/customers/register','/api/v1/customers/login','/api/v1/customers/logout','/api/v1/customers/api-keys','/api/v1/customers/api-keys/revoke','/api/v1/customers/orders','/api/v1/customers/entitlements','/api/v1/customers/wallet','/api/v1/customers/wallet/topups','/api/v1/customers/wallet/payment-methods','/api/v1/customers/wallet/alternative-topups','/api/v1/customers/wallet/alternative-topups/tx','/api/v1/customers/wallet/paypal/capture','/api/v1/integrations/gateway/usage','/api/v1/integrations/settlements/lemon-squeezy/webhook','/api/v1/integrations/lemon-squeezy/buyer-webhook','/mcp/v1']);
app.decorateRequest('user', null);
app.addHook('onRequest', async (req,reply)=>{
 if(req.url==='/health'||!req.url.startsWith('/api/')||publicApiPaths.has(req.url.split('?')[0])||(req.method==='POST'&&/^\/api\/v1\/storefront\/apis\/[^/]+\/reviews$/.test(req.url.split('?')[0]))||(req.method==='GET'&&req.url.split('?')[0].startsWith('/api/v1/storefront/')))return;
 if(!pool)return reply.code(503).send({error:'Database-backed identity is required; configure DATABASE_URL'});
 const m=/^Bearer\s+([A-Za-z0-9_-]{32,})$/i.exec(req.headers.authorization||'');
 const cookies=parseCookies(req.headers.cookie);
 const sessionToken=m?.[1] || (req.url.startsWith('/api/v1/') ? cookies[sellerCookieName] : null);
 if(!sessionToken)return reply.code(401).send({error:'Authentication required'});
 const {rows}=await pool.query('SELECT u.id,u.email,u.role FROM admin_sessions s JOIN admin_users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now() AND u.is_active=true',[hashToken(sessionToken)]);
 if(!rows[0] || (rows[0].role==='owner' && (!ownerEmail || rows[0].email.toLowerCase()!==ownerEmail)) || (rows[0].role==='seller' && !cookies[sellerCookieName]) || (cookies[sellerCookieName] && rows[0].role!=='seller'))return reply.code(401).send({error:'Invalid or expired session'});
 req.user=rows[0];
});
app.addHook('preHandler',async(req,reply)=>{
 const path=req.url.split('?')[0];
 const cookies=parseCookies(req.headers.cookie),cookieSession=Boolean(cookies[buyerCookieName]||cookies[sellerCookieName]);
 if(req.method!=='GET' && cookieSession){
  const csrf=cookies[csrfCookieName],supplied=req.headers['x-csrf-token'];
  if(!csrf||!safeEqualText(csrf,String(supplied||''))||!trustedRequestOrigin(req.headers.origin,publicUrl))
   return reply.code(403).send({error:'CSRF validation failed'});
 }
 if(!path.startsWith('/api/')||publicApiPaths.has(path)||path==='/api/v1/auth/me'||path==='/api/v1/auth/logout')return;
 const denial=roleAccessDenial({role:req.user?.role,method:req.method,path,canReadRegistry:canReadMcpRegistry(req.user?.role)});
 if(denial)return reply.code(403).send({error:denial});
});

async function startGoogleOAuth(type,reply) {
 if(!pool)return reply.code(503).send({error:'Database is required'});
 if(!googleClientId||!googleClientSecret||!publicUrl.startsWith('https://'))return reply.code(503).send({error:'Google OAuth is not configured'});
 await pool.query('DELETE FROM marketplace_oauth_transactions WHERE expires_at<=now()');
 const state=randomSecret(),nonce=randomSecret(),codeVerifier=randomSecret(48);
 await pool.query("INSERT INTO marketplace_oauth_transactions(state_hash,account_type,nonce,code_verifier,expires_at) VALUES($1,$2,$3,$4,now()+interval '10 minutes')",[sha256(state),type,nonce,codeVerifier]);
 const stateCookie='iom_oauth_'+type+'_state';
 reply.header('Set-Cookie',cookie(stateCookie,state,{httpOnly:true,maxAge:600}));
 return reply.redirect(buildGoogleAuthorizationUrl({clientId:googleClientId,redirectUri:oauthRedirectUri(type),state,nonce,codeVerifier}));
}
async function finishGoogleOAuth(type,req,reply) {
 const fail=message=>reply.code(400).type('text/plain').send('Google sign-in failed: '+message);
 if(!pool||!googleClientId||!googleClientSecret)return fail('OAuth is not configured');
 const cookies=parseCookies(req.headers.cookie),state=String(req.query.state||''),code=String(req.query.code||''),stateCookie='iom_oauth_'+type+'_state';
 if(!state||!code||!safeEqualText(state,cookies[stateCookie]||''))return fail('Invalid OAuth state');
 const tx=(await pool.query("DELETE FROM marketplace_oauth_transactions WHERE state_hash=$1 AND account_type=$2 AND expires_at>now() RETURNING nonce,code_verifier",[sha256(state),type])).rows[0];
 if(!tx)return fail('Expired or already used OAuth state');
 try {
  const token=await exchangeGoogleCode({code,codeVerifier:tx.code_verifier,clientId:googleClientId,clientSecret:googleClientSecret,redirectUri:oauthRedirectUri(type)});
  const identity=await verifyGoogleIdToken(token.id_token,{clientId:googleClientId,expectedNonce:tx.nonce});
  const db=await pool.connect();let account,session=randomSecret(),csrf=randomSecret();
  try {
   await db.query('BEGIN');
   const prior=(await db.query("SELECT account_type,buyer_customer_id,seller_user_id FROM marketplace_auth_identities WHERE provider='google' AND subject=$1 AND account_type=$2 FOR UPDATE",[identity.subject,type])).rows[0];
   if(prior&&type==='buyer')account=(await db.query("SELECT id,email,display_name FROM marketplace_customers WHERE id=$1 AND is_active=true",[prior.buyer_customer_id])).rows[0];
   if(prior&&type==='seller')account=(await db.query("SELECT id,email,role FROM admin_users WHERE id=$1 AND is_active=true AND role='seller'",[prior.seller_user_id])).rows[0];
   if(prior&&!account)throw new Error('Linked account is inactive');
   if(!prior&&type==='buyer'){
    const existing=(await db.query("SELECT id,email,display_name,is_active FROM marketplace_customers WHERE lower(email)=lower($1) FOR UPDATE",[identity.email])).rows[0];
    if(existing){
     if(!existing.is_active)throw new Error('The existing Buyer account is inactive; contact support');
     const linked=(await db.query("SELECT id FROM marketplace_auth_identities WHERE buyer_customer_id=$1",[existing.id])).rows[0];
     if(linked)throw new Error('This Buyer account is already linked to a different Google identity; contact support');
     account=existing;
    }else{
     const display=(identity.name||identity.email.split('@')[0]).slice(0,80).padEnd(2,'_');
     account=(await db.query("INSERT INTO marketplace_customers(email,password_hash,display_name,email_verified_at) VALUES($1,$2,$3,now()) RETURNING id,email,display_name",[identity.email,await hashPassword(randomSecret(48)),display])).rows[0];
    }
    await db.query("INSERT INTO marketplace_auth_identities(provider,subject,account_type,buyer_customer_id,email) VALUES('google',$1,'buyer',$2,$3)",[identity.subject,account.id,identity.email]);
   }
   if(!prior&&type==='seller'){
    const exists=(await db.query("SELECT id FROM admin_users WHERE lower(email)=lower($1)",[identity.email])).rows[0];
    if(exists)throw new Error('An account with this email already exists; contact platform owner for secure linking');
    account=(await db.query("INSERT INTO admin_users(email,password_hash,role) VALUES($1,$2,'seller') RETURNING id,email,role",[identity.email,await hashPassword(randomSecret(48))])).rows[0];
    const display=(identity.name||identity.email.split('@')[0]).slice(0,120);
    await db.query("INSERT INTO developer_profiles(owner_user_id,legal_name,display_name,technical_email) VALUES($1,$2,$3,$4)",[account.id,display.slice(0,200).padEnd(2,'_'),display.padEnd(2,'_'),identity.email]);
    await db.query("INSERT INTO marketplace_auth_identities(provider,subject,account_type,seller_user_id,email) VALUES('google',$1,'seller',$2,$3)",[identity.subject,account.id,identity.email]);
   }
   if(type==='buyer')await db.query("INSERT INTO marketplace_customer_sessions(customer_id,token_hash,expires_at) VALUES($1,$2,now()+interval '30 days')",[account.id,hashToken(session)]);
   else await db.query("INSERT INTO admin_sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '12 hours')",[account.id,hashToken(session)]);
   await db.query("UPDATE marketplace_auth_identities SET last_authenticated_at=now(),email=$3 WHERE provider='google' AND subject=$1 AND account_type=$2",[identity.subject,type,identity.email]);
   await db.query('COMMIT');
  }catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}
  reply.header('Set-Cookie',[clearCookie(stateCookie),cookie(type==='buyer'?buyerCookieName:sellerCookieName,session,{httpOnly:true,maxAge:type==='buyer'?2592000:43200}),cookie(csrfCookieName,csrf,{httpOnly:false,maxAge:type==='buyer'?2592000:43200,sameSite:'Strict'})]);
  return reply.redirect(type==='buyer'?'/marketplace.html?login=success':'/seller.html?login=success');
 }catch(e){req.log.warn({err:e,accountType:type},'Google OAuth callback rejected');return fail(e.message.includes('already')?e.message:'Unable to complete Google sign-in');}
}
app.get('/api/v1/auth/google/buyer/start',{config:{rateLimit:{max:10,timeWindow:'15 minutes'}}},async(req,reply)=>startGoogleOAuth('buyer',reply));
app.get('/api/v1/auth/google/seller/start',{config:{rateLimit:{max:10,timeWindow:'15 minutes'}}},async(req,reply)=>startGoogleOAuth('seller',reply));
app.get('/api/v1/auth/google/buyer/callback',async(req,reply)=>finishGoogleOAuth('buyer',req,reply));
app.get('/api/v1/auth/google/seller/callback',async(req,reply)=>finishGoogleOAuth('seller',req,reply));

app.post('/api/v1/auth/login',{config:{rateLimit:{max:5,timeWindow:'15 minutes'}},schema:{body:{type:'object',additionalProperties:false,required:['email','password'],properties:{email:{type:'string',format:'email',maxLength:254},password:{type:'string',minLength:1,maxLength:256}}}}},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is not configured'});
 const {rows}=await pool.query('SELECT id,email,role,password_hash FROM admin_users WHERE lower(email)=lower($1) AND is_active=true',[req.body.email]);
 if(!rows[0]||rows[0].role==='seller'||(rows[0].role==='owner'&&(!ownerEmail||rows[0].email.toLowerCase()!==ownerEmail))||!(await verifyPassword(req.body.password,rows[0].password_hash)))return reply.code(401).send({error:'Invalid credentials'});
 const token=createSessionToken();
 await pool.query("INSERT INTO admin_sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '12 hours')",[rows[0].id,hashToken(token)]);
 return {token,tokenType:'Bearer',expiresIn:43200,user:{id:rows[0].id,email:rows[0].email,role:rows[0].role}};
});
app.post('/api/v1/admin/sellers',async(req,reply)=>reply.code(410).send({error:'Password-based seller creation is disabled. Sellers must onboard through Google OAuth.'}));
app.get('/api/v1/auth/me',async req=>({user:req.user}));
app.get('/api/v1/customers/me',async(req,reply)=>{const customer=await getMarketplaceCustomer(req);if(!customer)return reply.code(401).send({error:'Authentication required'});return{customer};});
app.post('/api/v1/auth/logout',async(req,reply)=>{const m=/^Bearer\s+([A-Za-z0-9_-]{32,})$/i.exec(req.headers.authorization||'');const token=m?.[1]||parseCookies(req.headers.cookie)[sellerCookieName];if(token)await pool.query('DELETE FROM admin_sessions WHERE token_hash=$1',[hashToken(token)]);reply.header('Set-Cookie',[clearCookie(sellerCookieName),clearCookie(csrfCookieName,{httpOnly:false,sameSite:'Strict'})]);return{success:true};});
app.get('/health', async () => ({ status:'ok', service:'ioapimarket-api', timestamp:new Date().toISOString() }));
app.get('/health/ready', async (req,reply) => {
 if (!pool) return reply.code(503).send({status:'not_ready',reason:'database_not_configured'});
 try {
  await pool.query('SELECT 1');
  return {status:'ready',database:'ok',service:'ioapimarket-api',timestamp:new Date().toISOString()};
 } catch (error) {
  req.log.error({err:error},'Readiness check failed');
  return reply.code(503).send({status:'not_ready',reason:'database_unavailable'});
 }
});
// Public API marketplace discovery. Only approved/published listings are visible.

async function getMarketplaceCustomer(req) {
 const token=parseCookies(req.headers.cookie)[buyerCookieName];
 if(!token)return null;
 return (await pool.query("SELECT c.id,c.email,c.display_name FROM marketplace_customer_sessions s JOIN marketplace_customers c ON c.id=s.customer_id WHERE s.token_hash=$1 AND s.expires_at>now() AND c.is_active=true",[hashToken(token)])).rows[0] || null;
}
async function getBuyerApiKey(req) {
 const match=/^Bearer\s+(iom_live_[A-Za-z0-9_-]{32,})$/.exec(req.headers.authorization||'');
 if(!match)return null;
 const key=(await pool.query("SELECT id,customer_id FROM marketplace_buyer_api_keys WHERE token_hash=$1 AND status='active' AND (expires_at IS NULL OR expires_at>now())",[hashToken(match[1])])).rows[0];
 if(key)await pool.query("UPDATE marketplace_buyer_api_keys SET last_used_at=now() WHERE id=$1",[key.id]);
 return key||null;
}
async function getBuyerEntitledListings(customerId) {
 const sql="SELECT l.id,l.slug,l.name,l.developer_id,l.description,l.base_url,l.openapi_document,l.upstream_auth_ref,l.timeout_ms,l.rate_limit_per_minute,l.seller_mcp_server_id,e.id AS entitlement_id,e.call_limit,e.calls_used,e.included_calls,e.max_calls,e.overage_enabled,e.overage_price_minor,e.per_call_price_minor,e.charge_model,e.currency,e.expires_at "+
 "FROM api_listings l JOIN LATERAL (SELECT e.id,e.order_item_id,e.call_limit,e.calls_used,CASE WHEN e.charge_model IS NULL THEN e.call_limit ELSE e.included_calls END AS included_calls,CASE WHEN e.charge_model IS NULL THEN e.call_limit ELSE e.max_calls END AS max_calls,e.overage_enabled,e.overage_price_minor,e.per_call_price_minor,COALESCE(e.charge_model,'per_skill') AS charge_model,COALESCE(e.currency,o.currency) AS currency,e.status,e.granted_at FROM api_purchase_entitlements e "+
 "JOIN marketplace_order_items oi ON oi.id=e.order_item_id JOIN marketplace_orders o ON o.id=oi.order_id "+
 "WHERE e.customer_id=$1 AND e.listing_id=l.id AND e.status='active' AND o.status='paid' AND (e.expires_at IS NULL OR e.expires_at>now()) ORDER BY e.granted_at DESC LIMIT 1) e ON true "+
 "JOIN developer_profiles d ON d.id=l.developer_id WHERE l.status='approved' AND d.verification_status='verified' ORDER BY l.name";
 return (await pool.query(sql,[customerId])).rows;
}
async function buyerTools(customerId,req) {
 const listings=await getBuyerEntitledListings(customerId),tools=[];
 for(const listing of listings) {
  if(listing.seller_mcp_server_id) {
   const server=(await pool.query("SELECT id,status,endpoint,secret_ref,auth_type,credential_ciphertext,credential_nonce,credential_tag,credential_version FROM seller_mcp_servers WHERE id=$1",[listing.seller_mcp_server_id])).rows[0];
   const connectionId='seller-mcp:'+listing.seller_mcp_server_id;
   if(!server||server.status!=='approved'){
    await runtime.deactivate(connectionId);
    continue;
   }
   let authToken=null;
   if(server.auth_type==='bearer'){
    try{
     authToken=decryptMcpCredential({ciphertext:server.credential_ciphertext,nonce:server.credential_nonce,tag:server.credential_tag,version:Number(server.credential_version)});
    }catch(error){
     await runtime.dispose(connectionId);
     req.log.error({err:error,serverId:server.id},'Seller MCP credential decryption failed');
     continue;
    }
   }
   await runtime.sync({id:connectionId,name:'Seller MCP '+server.id,transport:'streamable-http',endpoint:server.endpoint,authToken});
   if(!runtime.listConnections().find(item=>item.id===connectionId)?.enabled) {
    try { await runtime.connect(connectionId); } catch(error) { req.log.warn({err:error,serverId:server.id},'Seller MCP unavailable'); continue; }
   }
   for(const tool of runtime.getTools(connectionId)||[])tools.push({name:listing.slug+'__'+tool.name,description:tool.description,inputSchema:tool.inputSchema,listingId:listing.id,listingSlug:listing.slug,listing,remoteConnectionId:connectionId,remoteToolName:tool.name});
  } else for(const tool of openApiTools(listing))tools.push({...tool,listingId:listing.id,listingSlug:listing.slug,listing});
 }
 return tools;
}

app.get('/api/v1/customers/orders',async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const customer=await getMarketplaceCustomer(req);if(!customer)return reply.code(401).send({error:'Customer authentication required'});
 const {rows}=await pool.query("SELECT o.id,o.status,o.currency,o.total_minor,o.provider,o.provider_reference,o.paid_at,o.created_at,oi.listing_id,l.slug,l.name,oi.quantity,oi.pricing_model,oi.billing_interval,oi.platform_fee_minor,oi.developer_earning_minor FROM marketplace_orders o JOIN marketplace_order_items oi ON oi.order_id=o.id JOIN api_listings l ON l.id=oi.listing_id WHERE o.customer_id=$1 ORDER BY o.created_at DESC LIMIT 100",[customer.id]);
 return {items:rows};
});
app.get('/api/v1/customers/entitlements',async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const customer=await getMarketplaceCustomer(req);if(!customer)return reply.code(401).send({error:'Customer authentication required'});
 const {rows}=await pool.query("SELECT e.id,e.status,e.call_limit,e.calls_used,e.included_calls,e.max_calls,e.overage_enabled,e.overage_price_minor,e.per_call_price_minor,e.plan_id,e.plan_tier,e.charge_model,e.subscription_renews_at,e.granted_at,e.expires_at,l.id AS listing_id,l.slug,l.name,l.category,o.currency,oi.pricing_model,oi.billing_interval FROM api_purchase_entitlements e JOIN marketplace_order_items oi ON oi.id=e.order_item_id JOIN marketplace_orders o ON o.id=oi.order_id JOIN api_listings l ON l.id=e.listing_id WHERE e.customer_id=$1 AND o.status='paid' ORDER BY e.granted_at DESC",[customer.id]);
 return {items:rows};
});
app.post('/api/v1/customers/orders',{schema:{body:{type:'object',additionalProperties:false,required:['listingId','idempotencyKey'],properties:{listingId:{type:'string',format:'uuid'},planId:{type:'string',format:'uuid'},idempotencyKey:{type:'string',minLength:8,maxLength:160}}}}},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const customer=await getMarketplaceCustomer(req);if(!customer)return reply.code(401).send({error:'Customer authentication required'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))",[customer.id,req.body.listingId]);
  const listing=(await client.query("SELECT l.id,l.slug,l.name,l.developer_id FROM api_listings l JOIN developer_profiles d ON d.id=l.developer_id WHERE l.id=$1 AND l.status='approved' AND d.verification_status='verified' FOR SHARE OF l,d",[req.body.listingId])).rows[0];
  if(!listing){await client.query('ROLLBACK');return reply.code(404).send({error:'Approved API listing not found'});}
  const pricing=req.body.planId
   ? (await client.query("SELECT id AS plan_id,tier AS plan_tier,charge_model,currency,CASE WHEN charge_model='per_skill' THEN 'subscription' ELSE 'pay_as_you_go' END AS model,price_minor AS unit_amount_minor,billing_interval,included_calls,0::bigint AS free_calls,per_call_price_minor AS price_per_call_minor,max_calls,overage_enabled,overage_price_minor FROM api_listing_plans WHERE id=$1 AND listing_id=$2 AND is_active=true FOR SHARE",[req.body.planId,listing.id])).rows[0]
   : (await client.query("SELECT NULL::uuid AS plan_id,NULL::text AS plan_tier,NULL::text AS charge_model,model,currency,unit_amount_minor,billing_interval,included_calls,free_calls,price_per_call_minor,NULL::bigint AS max_calls,false AS overage_enabled,0::bigint AS overage_price_minor FROM api_listing_pricing WHERE listing_id=$1 AND is_active=true ORDER BY created_at DESC LIMIT 1 FOR SHARE",[listing.id])).rows[0];
  if(!pricing){await client.query('ROLLBACK');return reply.code(409).send({error:'API listing has no active pricing'});}
  if(pricing.model==='pay_as_you_go'&&!pricing.plan_id){await client.query('ROLLBACK');return reply.code(409).send({error:'Per-call pricing requires an active seller plan'});}
  if(pricing.model==='freemium'&&Math.max(pricing.included_calls||0,pricing.free_calls||0)<=0){await client.query('ROLLBACK');return reply.code(409).send({error:'Freemium plan has no usable call quota'});}
  if(pricing.model==='subscription'&&(!pricing.billing_interval||Number(pricing.included_calls||0)<=0||BigInt(pricing.unit_amount_minor)<=0n||!['IDR','USD'].includes(pricing.currency))){await client.query('ROLLBACK');return reply.code(409).send({error:'Per-skill subscription must include a positive price and call quota'});}
  if(pricing.plan_id&&(!pricing.billing_interval||!['month','year'].includes(pricing.billing_interval)||!['IDR','USD'].includes(pricing.currency))){await client.query('ROLLBACK');return reply.code(409).send({error:'Plan interval or currency is invalid'});}
  if(pricing.model==='pay_as_you_go'&&BigInt(pricing.price_per_call_minor||0)<=0n){await client.query('ROLLBACK');return reply.code(409).send({error:'Per-call price must be positive'});}
  const amount=(pricing.model==='freemium'||pricing.model==='pay_as_you_go')?0n:BigInt(pricing.unit_amount_minor);
  const bps=Number.parseInt(process.env.MARKETPLACE_COMMISSION_BPS||'1500',10);
  let split;try{split=calculateRevenueSplit(amount,bps);}catch{await client.query('ROLLBACK');return reply.code(503).send({error:'Marketplace commission configuration is invalid'});}
  const requestHash=createHash('sha256').update([customer.id,listing.id,pricing.plan_id||'',pricing.model,pricing.currency,String(amount),pricing.billing_interval||''].join('|')).digest('hex');
  await client.query("SELECT pg_advisory_xact_lock(hashtext('order-idempotency'),hashtext($1))",[req.body.idempotencyKey]);
  const duplicate=(await client.query("SELECT id,request_hash,status,currency,total_minor FROM marketplace_orders WHERE idempotency_key=$1 FOR UPDATE",[req.body.idempotencyKey])).rows[0];
  if(duplicate){
   if(duplicate.request_hash!==requestHash){await client.query('ROLLBACK');return reply.code(409).send({error:'Idempotency key was already used for a different purchase'});}
   const ent=(await client.query("SELECT e.id,e.call_limit,e.calls_used,e.expires_at FROM api_purchase_entitlements e JOIN marketplace_order_items oi ON oi.id=e.order_item_id WHERE oi.order_id=$1",[duplicate.id])).rows[0]||null;
   await client.query('COMMIT');return {orderId:duplicate.id,status:duplicate.status,currency:duplicate.currency,totalMinor:duplicate.total_minor,entitlement:ent,duplicate:true};
  }
  const existing=(await client.query("SELECT e.id,e.plan_tier,e.charge_model,e.expires_at,o.id AS order_id FROM api_purchase_entitlements e JOIN marketplace_orders o ON o.id=(SELECT oi.order_id FROM marketplace_order_items oi WHERE oi.id=e.order_item_id) WHERE e.customer_id=$1 AND e.listing_id=$2 AND e.status='active' AND o.status='paid' AND (e.expires_at IS NULL OR e.expires_at>now()) ORDER BY e.granted_at DESC LIMIT 1 FOR UPDATE OF e",[customer.id,listing.id])).rows[0];
  if(existing){await client.query('ROLLBACK');return reply.code(409).send({error:'An active package already exists for this API. Tier changes and renewals are available after the current term expires.',entitlementId:existing.id,activeTier:existing.plan_tier,chargeModel:existing.charge_model,expiresAt:existing.expires_at,orderId:existing.order_id});}
  if(amount>0){
   const walletHold=await lockBuyerWalletForSpending(client,customer.id,pricing.currency);
   if(walletHold){await client.query('ROLLBACK');return reply.code(423).send({error:'Wallet spending is temporarily locked pending payment-provider review'});}
   const balance=BigInt(await getBillingBalance(client,{type:'buyer_wallet',ownerRef:customer.id,currency:pricing.currency}));
   if(balance<BigInt(amount)){await client.query('ROLLBACK');return reply.code(409).send({error:'Insufficient wallet balance',requiredMinor:amount.toString(),availableMinor:balance.toString(),currency:pricing.currency});}
  }
  const orderId=randomUUID(),provider=pricing.model==='pay_as_you_go'?'metered':amount===0n?'freemium':'wallet',providerReference='order-'+orderId;
  await client.query("INSERT INTO marketplace_orders(id,customer_id,status,currency,total_minor,provider,provider_reference,idempotency_key,request_hash,paid_at) VALUES($1,$2,'paid',$3,$4,$5,$6,$7,$8,now())",[orderId,customer.id,pricing.currency,amount.toString(),provider,providerReference,req.body.idempotencyKey,requestHash]);
  const item=(await client.query("INSERT INTO marketplace_order_items(order_id,listing_id,quantity,pricing_model,billing_interval,unit_amount_minor,platform_fee_minor,developer_earning_minor,currency,plan_id,plan_tier,charge_model,included_calls,max_calls,overage_enabled,overage_price_minor,per_call_price_minor) VALUES($1,$2,1,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id",[orderId,listing.id,pricing.model,pricing.billing_interval||null,amount.toString(),split.platformFeeMinor,split.developerEarningMinor,pricing.currency,pricing.plan_id||null,pricing.plan_tier||null,pricing.charge_model||null,Number(pricing.included_calls||0),pricing.max_calls,Boolean(pricing.overage_enabled),String(pricing.overage_price_minor||0),String(pricing.price_per_call_minor||0)])).rows[0];
  if(amount>0){
   if(BigInt(split.platformFeeMinor)>0n)await client.query("SELECT pg_advisory_xact_lock(hashtext('owner-commission-allocation'),hashtext($1))",[pricing.currency]);
   const walletId=await ensureBillingAccount(client,{type:'buyer_wallet',ownerRef:customer.id,currency:pricing.currency,normalBalance:'credit'});
   const sellerId=await ensureBillingAccount(client,{type:'seller_payable',ownerRef:listing.developer_id,currency:pricing.currency,normalBalance:'credit'});
   const platformId=await ensureBillingAccount(client,{type:'platform_revenue',currency:pricing.currency,normalBalance:'credit'});
   const postings=[{accountId:walletId,debit:amount},{accountId:sellerId,credit:split.developerEarningMinor}];
   if(BigInt(split.platformFeeMinor)>0n)postings.push({accountId:platformId,credit:split.platformFeeMinor});
   await postBalancedTransaction(client,{idempotencyKey:'api-purchase:'+orderId,source:'marketplace_purchase',description:'API listing purchase '+listing.slug,metadata:{listingId:listing.id,developerId:listing.developer_id,commissionBps:bps},createdBy:null,postings});
   if(BigInt(split.platformFeeMinor)>0n){
    const ownerAccounts=(await client.query("SELECT id AS owner_user_id FROM admin_users WHERE role='owner' ORDER BY id LIMIT 2")).rows;
    if(ownerAccounts.length!==1)throw new Error('Exactly one owner account is required before marketplace commission can be recognized');
    const ownerId=ownerAccounts[0].owner_user_id;
    const ownerPayableId=await ensureBillingAccount(client,{type:'owner_payable',ownerRef:ownerId,currency:pricing.currency,normalBalance:'credit'});
    const revenueId=await ensureBillingAccount(client,{type:'platform_revenue',currency:pricing.currency,normalBalance:'credit'});
    await postBalancedTransaction(client,{idempotencyKey:'owner-revenue:'+orderId,source:'manual_adjustment',description:'Accrue marketplace commission to company owner payable',metadata:{orderId,ownerId,listingId:listing.id},createdBy:null,postings:[{accountId:revenueId,debit:split.platformFeeMinor},{accountId:ownerPayableId,credit:split.platformFeeMinor}]});
   }
   await client.query("INSERT INTO marketplace_ledger_entries(listing_id,developer_id,entry_type,currency,amount_minor,external_reference,idempotency_key,metadata) VALUES($1,$2,'buyer_charge',$3,$4,$5,$6,$7::jsonb),($1,$2,'developer_earning',$3,$8,$5,$9,$7::jsonb)",[listing.id,listing.developer_id,pricing.currency,amount.toString(),orderId,'purchase-buyer:'+orderId,JSON.stringify({orderId}),split.developerEarningMinor,'purchase-developer:'+orderId]);
   if(BigInt(split.platformFeeMinor)>0n)await client.query("INSERT INTO marketplace_ledger_entries(listing_id,developer_id,entry_type,currency,amount_minor,external_reference,idempotency_key,metadata) VALUES($1,$2,'platform_fee',$3,$4,$5,$6,$7::jsonb)",[listing.id,listing.developer_id,pricing.currency,split.platformFeeMinor,orderId,'purchase-platform:'+orderId,JSON.stringify({orderId})]);
  }
  let entitlement=(await client.query("INSERT INTO api_purchase_entitlements(customer_id,listing_id,order_item_id) VALUES($1,$2,$3) RETURNING id,call_limit,calls_used,granted_at,expires_at",[customer.id,listing.id,item.id])).rows[0];
  if(pricing.plan_id){
   const expiresAt=subscriptionExpiry(new Date(),pricing.billing_interval);
   entitlement=(await client.query("UPDATE api_purchase_entitlements SET plan_id=$1,plan_tier=$2,charge_model=$3,included_calls=$4,max_calls=$5,call_limit=COALESCE($5,$4),overage_enabled=$6,overage_price_minor=$7,per_call_price_minor=$8,currency=$9,billing_interval=$10,expires_at=$11,subscription_renews_at=$11 WHERE id=$12 RETURNING id,call_limit,calls_used,granted_at,expires_at,plan_id,plan_tier,charge_model,included_calls,max_calls,overage_enabled,overage_price_minor,per_call_price_minor,currency,billing_interval,subscription_renews_at",[pricing.plan_id,pricing.plan_tier,pricing.charge_model,Number(pricing.included_calls||0),pricing.max_calls,Boolean(pricing.overage_enabled),String(pricing.overage_price_minor||0),String(pricing.price_per_call_minor||0),pricing.currency,pricing.billing_interval,expiresAt,entitlement.id])).rows[0];
  }else if(pricing.model==='subscription'){
   const expiresAt=subscriptionExpiry(new Date(),pricing.billing_interval);
   const updated=(await client.query("UPDATE api_purchase_entitlements SET expires_at=$1 WHERE id=$2 RETURNING id,call_limit,calls_used,granted_at,expires_at",[expiresAt,entitlement.id])).rows[0];Object.assign(entitlement,updated);
  }
  if(!entitlement.call_limit||entitlement.call_limit<=0){if(pricing.model!=='pay_as_you_go'){await client.query('ROLLBACK');return reply.code(409).send({error:'Entitlement quota could not be initialized'});}}
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES(NULL,'marketplace.api_purchased','marketplace_order',$1::uuid,$2::jsonb)",[orderId,JSON.stringify({customerId:customer.id,listingId:listing.id,pricingModel:pricing.model,currency:pricing.currency,amountMinor:amount.toString(),platformFeeMinor:split.platformFeeMinor,developerEarningMinor:split.developerEarningMinor})]);
  await client.query('COMMIT');
  return reply.code(201).send({orderId,status:'paid',listing:{id:listing.id,slug:listing.slug,name:listing.name},currency:pricing.currency,totalMinor:amount.toString(),platformFeeMinor:split.platformFeeMinor,developerEarningMinor:split.developerEarningMinor,entitlement});
 }catch(error){await client.query('ROLLBACK');req.log.error({err:error},'API purchase failed');return reply.code(500).send({error:'Could not complete API purchase'});}finally{client.release();}
});
app.post('/api/v1/customers/api-keys',{schema:{body:{type:'object',additionalProperties:false,required:['name'],properties:{name:{type:'string',minLength:2,maxLength:80},expiresInDays:{type:'integer',minimum:1,maximum:365}}}}},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const customer=await getMarketplaceCustomer(req);if(!customer)return reply.code(401).send({error:'Customer authentication required'});
 const raw='iom_live_'+createSessionToken(),prefix=raw.slice(0,18);
 const expires=req.body.expiresInDays?new Date(Date.now()+req.body.expiresInDays*86400000):null;
 const saved=await pool.query("INSERT INTO marketplace_buyer_api_keys(customer_id,name,key_prefix,token_hash,expires_at) VALUES($1,$2,$3,$4,$5) RETURNING id,name,key_prefix,status,expires_at,created_at",[customer.id,req.body.name.trim(),prefix,hashToken(raw),expires]);
 return reply.code(201).send({...saved.rows[0],apiKey:raw,warning:'Copy this key now. It will not be shown again.'});
});
app.get('/api/v1/customers/api-keys',async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const customer=await getMarketplaceCustomer(req);if(!customer)return reply.code(401).send({error:'Customer authentication required'});
 const {rows}=await pool.query("SELECT id,name,key_prefix,status,expires_at,last_used_at,created_at,revoked_at FROM marketplace_buyer_api_keys WHERE customer_id=$1 ORDER BY created_at DESC",[customer.id]);
 return {items:rows};
});
app.post('/api/v1/customers/api-keys/revoke',{schema:{body:{type:'object',additionalProperties:false,required:['id'],properties:{id:{type:'string',format:'uuid'}}}}},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const customer=await getMarketplaceCustomer(req);if(!customer)return reply.code(401).send({error:'Customer authentication required'});
 const result=await pool.query("UPDATE marketplace_buyer_api_keys SET status='revoked',revoked_at=now() WHERE id=$1 AND customer_id=$2 AND status='active' RETURNING id",[req.body.id,customer.id]);
 if(!result.rowCount)return reply.code(404).send({error:'Active API key not found'});
 return {success:true};
});
app.get('/mcp/v1',async(req,reply)=>reply.code(405).header('Allow','POST').send({error:'Use Streamable HTTP POST for MCP requests'}));

app.get('/api/v1/customers/wallet',async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const customer=await getMarketplaceCustomer(req);if(!customer)return reply.code(401).send({error:'Customer authentication required'});
 const balance=await getBillingBalance(pool,{type:'buyer_wallet',ownerRef:customer.id,currency:'IDR'});
 const usdBalance=await getBillingBalance(pool,{type:'buyer_wallet',ownerRef:customer.id,currency:'USD'});
 const legacyTopups=(await pool.query("SELECT id,amount_minor,currency,status,provider_reference,checkout_url,expires_at,paid_at,created_at FROM marketplace_payment_intents WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 50",[customer.id])).rows;
 const alternativeTopups=(await pool.query("SELECT id,payment_method,amount_minor,wallet_currency AS currency,asset_code,asset_amount,deposit_address,network,transaction_reference,status,provider_reference,checkout_url,expires_at,paid_at,created_at FROM marketplace_alt_payment_intents WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 50",[customer.id])).rows;
 const topups=[...legacyTopups,...alternativeTopups].sort((a,b)=>new Date(b.created_at)-new Date(a.created_at)).slice(0,50);
 return {availableBalanceMinor:balance,currency:'IDR',balances:{IDR:balance,USD:usdBalance},topups};
});
app.get('/api/v1/customers/wallet/payment-methods',async(req,reply)=>{
 const customer=await getMarketplaceCustomer(req);if(!customer)return reply.code(401).send({error:'Customer authentication required'});
 return {items:[
  {id:'paypal',label:'PayPal',currency:'USD',enabled:Boolean(process.env.PAYPAL_CLIENT_ID&&process.env.PAYPAL_CLIENT_SECRET&&/^https:\/\//i.test(publicUrl)),settlement:'automatic'},
  {id:'lemon_squeezy',label:'Lemon Squeezy',currency:'USD',enabled:Boolean(process.env.LEMON_SQUEEZY_API_KEY&&process.env.LEMON_SQUEEZY_STORE_ID&&process.env.LEMON_SQUEEZY_VARIANT_ID&&String(process.env.LEMON_SQUEEZY_WEBHOOK_SECRET||'').length>=16&&/^https:\/\//i.test(process.env.LEMON_SQUEEZY_CHECKOUT_REDIRECT_URL||publicUrl)),settlement:'webhook_verified'},
  {id:'usdt_trc20',label:'USDT (TRC-20)',currency:'USD',network:'TRON',enabled:Boolean(tronAddressHex(process.env.USDT_TRC20_DEPOSIT_ADDRESS)&&/^https:\/\//i.test(process.env.TRON_SOLIDITY_API_URL||'')),settlement:'on_chain'},
  {id:'usdt_bep20',label:'USDT (BEP-20)',currency:'USD',network:'BSC',enabled:Boolean(/^0x[0-9a-f]{40}$/i.test(process.env.USDT_BEP20_DEPOSIT_ADDRESS||'')&&/^https:\/\//i.test(process.env.USDT_BEP20_RPC_URL||'')&&String(process.env.USDT_BEP20_CONTRACT_ADDRESS||'').toLowerCase()===OFFICIAL_USDT_BEP20_CONTRACT&&Number.parseInt(process.env.USDT_BEP20_DECIMALS||'18',10)===18),settlement:'on_chain'},
  {id:'usdc_solana',label:'USDC (Solana)',currency:'USD',network:'Solana',enabled:Boolean(SOLANA_ADDRESS_PATTERN.test(process.env.USDC_SOLANA_DEPOSIT_ADDRESS||'')&&/^https:\/\//i.test(process.env.USDC_SOLANA_RPC_URL||'')&&process.env.USDC_SOLANA_MINT_ADDRESS===OFFICIAL_USDC_SOLANA_MINT&&Number.parseInt(process.env.USDC_SOLANA_DECIMALS||'6',10)===6),settlement:'on_chain'},
  {id:'payoneer_transfer',label:'Payoneer (approved payers)',currency:'IDR',enabled:process.env.PAYONEER_RECEIVING_ACCOUNT_ENABLED==='true'&&Boolean(process.env.PAYONEER_RECEIVING_BANK_NAME&&process.env.PAYONEER_RECEIVING_BANK_CODE&&process.env.PAYONEER_RECEIVING_ACCOUNT_NAME&&process.env.PAYONEER_RECEIVING_ACCOUNT_NUMBER),settlement:'manual_bank_review'},
 ]};
});
app.post('/api/v1/customers/wallet/alternative-topups',{schema:{body:{type:'object',additionalProperties:false,required:['paymentMethod','amountMinor'],properties:{paymentMethod:{type:'string',enum:['paypal','lemon_squeezy','usdt_trc20','usdt_bep20','usdc_solana','payoneer_transfer']},amountMinor:{type:'integer',minimum:1000,maximum:1000000000}}}}},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const customer=await getMarketplaceCustomer(req);if(!customer)return reply.code(401).send({error:'Customer authentication required'});
 const method=req.body.paymentMethod,amount=req.body.amountMinor;
 const isPayoneer=method==='payoneer_transfer',walletCurrency=isPayoneer?'IDR':'USD',assetCode=(method==='usdt_trc20'||method==='usdt_bep20')?'USDT':method==='usdc_solana'?'USDC':isPayoneer?'IDR':'USD';
 if(isPayoneer&&amount<10000)return reply.code(400).send({error:'Payoneer transfer minimum is IDR 10,000'});
 if(!isPayoneer&&amount<1000)return reply.code(400).send({error:'Minimum PayPal or stablecoin top-up is USD 10.00'});
 const now=new Date(),expires=new Date(now.getTime()+(isPayoneer?24*60*60*1000:30*60*1000)),reference='alt-'+randomUUID();
 let config={};
 if(method==='paypal'&&(!process.env.PAYPAL_CLIENT_ID||!process.env.PAYPAL_CLIENT_SECRET))return reply.code(503).send({error:'PayPal is not configured'});
 if(method==='lemon_squeezy'&&(!process.env.LEMON_SQUEEZY_API_KEY||!process.env.LEMON_SQUEEZY_STORE_ID||!process.env.LEMON_SQUEEZY_VARIANT_ID||String(process.env.LEMON_SQUEEZY_WEBHOOK_SECRET||'').length<16))return reply.code(503).send({error:'Lemon Squeezy API, store, variant and webhook secrets must be configured'});
 if(method==='usdt_trc20'){
  if(!process.env.USDT_TRC20_DEPOSIT_ADDRESS||!process.env.TRON_SOLIDITY_API_URL||!/^https:\/\//i.test(process.env.TRON_SOLIDITY_API_URL)||!tronAddressHex(process.env.USDT_TRC20_DEPOSIT_ADDRESS))return reply.code(503).send({error:'USDT TRC-20 is not configured with a valid TRON address and HTTPS solidified API'});
  config={address:process.env.USDT_TRC20_DEPOSIT_ADDRESS,contract:'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',network:'TRON'};
 }
 if(method==='usdt_bep20'){
  if(!/^0x[0-9a-f]{40}$/i.test(process.env.USDT_BEP20_DEPOSIT_ADDRESS||'')||!/^https:\/\//i.test(process.env.USDT_BEP20_RPC_URL||'')||String(process.env.USDT_BEP20_CONTRACT_ADDRESS||'').toLowerCase()!==OFFICIAL_USDT_BEP20_CONTRACT||Number.parseInt(process.env.USDT_BEP20_DECIMALS||'18',10)!==18)return reply.code(503).send({error:'USDT BEP-20 requires a valid BSC address, HTTPS mainnet RPC, official Tether contract and 18 decimals'});
  config={address:process.env.USDT_BEP20_DEPOSIT_ADDRESS,contract:OFFICIAL_USDT_BEP20_CONTRACT,network:'BSC'};
 }
 if(method==='usdc_solana'){
  if(!SOLANA_ADDRESS_PATTERN.test(process.env.USDC_SOLANA_DEPOSIT_ADDRESS||'')||!/^https:\/\//i.test(process.env.USDC_SOLANA_RPC_URL||'')||process.env.USDC_SOLANA_MINT_ADDRESS!==OFFICIAL_USDC_SOLANA_MINT||Number.parseInt(process.env.USDC_SOLANA_DECIMALS||'6',10)!==6)return reply.code(503).send({error:'USDC Solana requires a valid mainnet wallet, HTTPS RPC, official Circle mint and 6 decimals'});
  config={address:process.env.USDC_SOLANA_DEPOSIT_ADDRESS,mint:OFFICIAL_USDC_SOLANA_MINT,network:'Solana'};
 }
 if(isPayoneer&&(process.env.PAYONEER_RECEIVING_ACCOUNT_ENABLED!=='true'||!process.env.PAYONEER_RECEIVING_BANK_NAME||!process.env.PAYONEER_RECEIVING_BANK_CODE||!process.env.PAYONEER_RECEIVING_ACCOUNT_NAME||!process.env.PAYONEER_RECEIVING_ACCOUNT_NUMBER))return reply.code(503).send({error:'Payoneer IDR receiving account is not approved and configured for this payer flow'});
 const {rows}=await pool.query("INSERT INTO marketplace_alt_payment_intents(customer_id,payment_method,wallet_currency,amount_minor,asset_code,asset_amount,provider_reference,status,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id,payment_method,wallet_currency,amount_minor,asset_code,asset_amount,status,expires_at",
 [customer.id,method,walletCurrency,amount,assetCode,isPayoneer?String(amount):(amount/100).toFixed(2),reference,method==='paypal'?'pending':'awaiting_payment',expires]);
 const intent=rows[0];
 if(method==='lemon_squeezy'){
  try{
   const redirectUrl=process.env.LEMON_SQUEEZY_CHECKOUT_REDIRECT_URL||publicUrl.replace(/\/$/,'')+'/marketplace?payment=complete';
   const testMode=process.env.LEMON_SQUEEZY_TEST_MODE==='true';
   const checkout=await createLemonSqueezyCheckout({apiKey:process.env.LEMON_SQUEEZY_API_KEY,storeId:process.env.LEMON_SQUEEZY_STORE_ID,variantId:process.env.LEMON_SQUEEZY_VARIANT_ID,amountMinor:amount,intentId:intent.id,email:customer.email,redirectUrl,testMode,expiresAt:intent.expires_at});
   await pool.query("UPDATE marketplace_alt_payment_intents SET provider_reference=$1,checkout_url=$2,updated_at=now() WHERE id=$3",[checkout.checkoutId,checkout.checkoutUrl,intent.id]);
   return reply.code(201).send({...intent,providerReference:checkout.checkoutId,checkoutUrl:checkout.checkoutUrl});
  }catch(error){await pool.query("UPDATE marketplace_alt_payment_intents SET status='failed',updated_at=now() WHERE id=$1",[intent.id]);req.log.warn({err:error},'Lemon Squeezy checkout creation failed');return reply.code(502).send({error:'Could not create Lemon Squeezy checkout'});}
 }
 if(method==='paypal'){
  try{
   const order=await createPayPalOrder({amountMinor:amount,currency:'USD',referenceId:intent.id});
   await pool.query("UPDATE marketplace_alt_payment_intents SET provider_reference=$1,checkout_url=$2,updated_at=now() WHERE id=$3",[order.orderId,order.approvalUrl,intent.id]);
   return reply.code(201).send({...intent,providerReference:order.orderId,checkoutUrl:order.approvalUrl});
  }catch(error){await pool.query("UPDATE marketplace_alt_payment_intents SET status='failed',updated_at=now() WHERE id=$1",[intent.id]);req.log.warn({err:error},'PayPal order creation failed');return reply.code(502).send({error:'Could not create PayPal checkout'});}
 }
 if(['usdt_trc20','usdt_bep20','usdc_solana'].includes(method)){
  const decimals=Number.parseInt(method==='usdt_bep20'?(process.env.USDT_BEP20_DECIMALS||'18'):(method==='usdc_solana'?(process.env.USDC_SOLANA_DECIMALS||'6'):'6'),10);
  let unique;try{unique=uniqueStablecoinAmount(amount,decimals);}catch{return reply.code(503).send({error:'Invalid stablecoin decimal configuration'});}
  await pool.query("UPDATE marketplace_alt_payment_intents SET asset_amount=$1,expected_asset_units=$2,deposit_address=$3,network=$4,token_contract_or_mint=$5,metadata=$6::jsonb,updated_at=now() WHERE id=$7",
   [unique.display,unique.units,config.address,config.network,method==='usdc_solana'?config.mint:config.contract,JSON.stringify({decimals}),intent.id]);
  return reply.code(201).send({...intent,assetAmount:unique.display,depositAddress:config.address,network:config.network,tokenContractOrMint:method==='usdc_solana'?config.mint:config.contract,instructions:'Send the exact token amount and network shown. Submit the transaction hash after sending. Do not send assets on another network. The fractional payment identifier is not credited; only the displayed USD amount is added to your wallet.'});
 }
 if(isPayoneer)return reply.code(201).send({...intent,reference,bankTransfer:{bankName:process.env.PAYONEER_RECEIVING_BANK_NAME,bankCode:process.env.PAYONEER_RECEIVING_BANK_CODE,accountName:process.env.PAYONEER_RECEIVING_ACCOUNT_NAME,accountNumber:process.env.PAYONEER_RECEIVING_ACCOUNT_NUMBER},instructions:'Only Payoneer-approved payers may send to this receiving account. Send the exact IDR amount and include the reference in the transfer note. Payment is credited only after an independent admin confirms payer eligibility and the exact bank-statement amount/reference.'});
 return reply.code(400).send({error:'Unsupported payment method'});
});
app.post('/api/v1/customers/wallet/alternative-topups/tx',{schema:{body:{type:'object',additionalProperties:false,required:['intentId','transactionReference'],properties:{intentId:{type:'string',format:'uuid'},transactionReference:{type:'string',minLength:32,maxLength:120}}}}},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const customer=await getMarketplaceCustomer(req);if(!customer)return reply.code(401).send({error:'Customer authentication required'});
 const intent=(await pool.query("SELECT * FROM marketplace_alt_payment_intents WHERE id=$1 AND customer_id=$2",[req.body.intentId,customer.id])).rows[0];
 if(!intent)return reply.code(404).send({error:'Payment intent not found'});
 if(!['usdt_trc20','usdt_bep20','usdc_solana'].includes(intent.payment_method)||intent.status!=='awaiting_payment')return reply.code(409).send({error:'Payment intent is not awaiting an on-chain transaction'});
 const submittedAt=Date.now();
 if(new Date(intent.expires_at).getTime()<=submittedAt)return reply.code(409).send({error:'Payment intent has expired'});
 const transactionReference=['usdt_trc20','usdt_bep20'].includes(intent.payment_method)?String(req.body.transactionReference).toLowerCase():String(req.body.transactionReference);
 let verified;
 try{
  if(intent.payment_method==='usdt_trc20')verified=await verifyTrc20Payment(transactionReference,{apiUrl:process.env.TRON_SOLIDITY_API_URL,contractAddress:intent.token_contract_or_mint,recipientAddress:intent.deposit_address,expectedUnits:intent.expected_asset_units});
  else if(intent.payment_method==='usdt_bep20')verified=await verifyBep20Payment(transactionReference,{rpcUrl:process.env.USDT_BEP20_RPC_URL,contractAddress:intent.token_contract_or_mint,recipientAddress:intent.deposit_address,expectedUnits:intent.expected_asset_units,minConfirmations:Number.parseInt(process.env.USDT_BEP20_MIN_CONFIRMATIONS||'15',10)});
  else verified=await verifySolanaPayment(transactionReference,{rpcUrl:process.env.USDC_SOLANA_RPC_URL,mintAddress:intent.token_contract_or_mint,recipientOwner:intent.deposit_address,expectedUnits:intent.expected_asset_units});
 }catch(error){req.log.warn({err:error},'On-chain payment verification unavailable');return reply.code(502).send({error:'Blockchain verification is temporarily unavailable'});}
 if(!verified.verified){
  if(verified.reason==='confirmations_pending')return reply.code(202).send({status:'confirmations_pending',confirmations:verified.confirmations});
  if(verified.reason==='not_found'||verified.reason==='not_finalized_or_not_found'||verified.reason==='not_solidified_or_not_found')return reply.code(202).send({status:'pending_chain_confirmation'});
  return reply.code(409).send({error:'Transaction does not match the exact payment intent',reason:verified.reason});
 }
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const locked=(await client.query("SELECT * FROM marketplace_alt_payment_intents WHERE id=$1 AND customer_id=$2 FOR UPDATE",[intent.id,customer.id])).rows[0];
  if(!locked||locked.status!=='awaiting_payment'){await client.query('ROLLBACK');return reply.code(409).send({error:'Payment intent has already been processed'});}
  if(new Date(locked.expires_at).getTime()<=submittedAt){await client.query('ROLLBACK');return reply.code(409).send({error:'Payment intent expired before transaction submission'});}
  const duplicate=(await client.query("SELECT id FROM marketplace_alt_payment_intents WHERE transaction_reference=$1",[transactionReference])).rows[0];
  if(duplicate){await client.query('ROLLBACK');return reply.code(409).send({error:'Transaction has already been claimed'});}
  const walletId=await ensureBillingAccount(client,{type:'buyer_wallet',ownerRef:customer.id,currency:'USD',normalBalance:'credit'});
  const clearingId=await ensureBillingAccount(client,{type:'psp_clearing',ownerRef:providerClearingOwnerRef(locked.payment_method),currency:'USD',normalBalance:'debit'});
  await postBalancedTransaction(client,{idempotencyKey:'alt-wallet-topup:'+locked.id,source:'wallet_topup',description:'Verified stablecoin wallet top-up',metadata:{method:locked.payment_method,transactionReference},postings:[{accountId:clearingId,debit:locked.amount_minor},{accountId:walletId,credit:locked.amount_minor}]});
  await client.query("UPDATE marketplace_alt_payment_intents SET status='paid',transaction_reference=$1,paid_at=now(),updated_at=now() WHERE id=$2",[transactionReference,locked.id]);
  await client.query("INSERT INTO marketplace_alt_payment_events(payment_intent_id,provider,external_event_id,payload_hash,verification_method,verification_status) VALUES($1,$2,$3,$4,$5,'verified') ON CONFLICT(provider,external_event_id) DO NOTHING",[locked.id,locked.payment_method,transactionReference,createHash('sha256').update(transactionReference).digest('hex'),locked.payment_method==='usdt_trc20'?'tron_rpc':locked.payment_method==='usdt_bep20'?'bsc_rpc':'solana_rpc']);
  await client.query('COMMIT');return {success:true,status:'paid',walletCurrency:'USD',amountMinor:locked.amount_minor};
 }catch(error){await client.query('ROLLBACK');if(error.code==='23505')return reply.code(409).send({error:'Transaction has already been claimed'});throw error;}finally{client.release();}
});
app.post('/api/v1/customers/wallet/paypal/capture',{schema:{body:{type:'object',additionalProperties:false,required:['intentId','orderId'],properties:{intentId:{type:'string',format:'uuid'},orderId:{type:'string',minLength:8,maxLength:64}}}}},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const customer=await getMarketplaceCustomer(req);if(!customer)return reply.code(401).send({error:'Customer authentication required'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const intent=(await client.query("SELECT * FROM marketplace_alt_payment_intents WHERE id=$1 AND customer_id=$2 FOR UPDATE",[req.body.intentId,customer.id])).rows[0];
  if(!intent||intent.payment_method!=='paypal'){await client.query('ROLLBACK');return reply.code(404).send({error:'PayPal payment intent not found'});}
  if(intent.status==='paid'){if(intent.provider_reference!==req.body.orderId){await client.query('ROLLBACK');return reply.code(409).send({error:'PayPal order does not match the paid intent'});}await client.query('COMMIT');return {success:true,duplicate:true,status:'paid'};}
  if(intent.status!=='pending'||intent.provider_reference!==req.body.orderId||new Date(intent.expires_at).getTime()<Date.now()){await client.query('ROLLBACK');return reply.code(409).send({error:'PayPal order does not match an active intent'});}
  let capture;try{capture=await capturePayPalOrder(intent.provider_reference);}catch(error){await client.query('ROLLBACK');req.log.warn({err:error},'PayPal capture failed');return reply.code(502).send({error:'PayPal capture could not be verified'});}
  if(capture.status!=='COMPLETED'||capture.amountMinor!==Number(intent.amount_minor)||capture.currency!=='USD'||capture.referenceId!==intent.id){await client.query('ROLLBACK');return reply.code(409).send({error:'PayPal capture amount, currency or reference mismatch'});}
  const duplicateCapture=(await client.query("SELECT id FROM marketplace_alt_payment_intents WHERE transaction_reference=$1",[capture.captureId])).rows[0];if(duplicateCapture){await client.query('ROLLBACK');return reply.code(409).send({error:'PayPal capture has already been claimed'});}
  const walletId=await ensureBillingAccount(client,{type:'buyer_wallet',ownerRef:customer.id,currency:'USD',normalBalance:'credit'});
  const clearingId=await ensureBillingAccount(client,{type:'psp_clearing',ownerRef:providerClearingOwnerRef('paypal'),currency:'USD',normalBalance:'debit'});
  await postBalancedTransaction(client,{idempotencyKey:'alt-wallet-topup:'+intent.id,source:'wallet_topup',description:'PayPal wallet top-up',metadata:{orderId:intent.provider_reference,captureId:capture.captureId},postings:[{accountId:clearingId,debit:intent.amount_minor},{accountId:walletId,credit:intent.amount_minor}]});
  await client.query("UPDATE marketplace_alt_payment_intents SET status='paid',transaction_reference=$1,paid_at=now(),updated_at=now() WHERE id=$2",[capture.captureId,intent.id]);
  await client.query("INSERT INTO marketplace_alt_payment_events(payment_intent_id,provider,external_event_id,payload_hash,verification_method,verification_status) VALUES($1,'paypal',$2,$3,'paypal_api_capture','verified') ON CONFLICT(provider,external_event_id) DO NOTHING",[intent.id,capture.captureId,createHash('sha256').update(capture.captureId).digest('hex')]);
  await client.query('COMMIT');return {success:true,status:'paid',walletCurrency:'USD',amountMinor:intent.amount_minor};
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
});
app.post('/mcp/v1',async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Marketplace database is unavailable'});
 if(!process.env.MARKETPLACE_METERING_SECRET)return reply.code(503).send({error:'Marketplace metering is not configured'});
 const key=await getBuyerApiKey(req);if(!key)return reply.code(401).send({error:'A valid marketplace buyer API key is required'});
 const message=req.body||{},id=message.id;
 if(message.jsonrpc!=='2.0'||typeof message.method!=='string')return reply.code(400).send({error:'Invalid JSON-RPC request'});
 if(message.method.startsWith('notifications/'))return reply.code(202).send();
 if(message.method==='initialize')return {jsonrpc:'2.0',id,result:{protocolVersion:message.params?.protocolVersion||'2025-03-26',capabilities:{tools:{listChanged:false}},serverInfo:{name:'ioapimarket-buyer',version:'1.0.0'}}};
 if(message.method==='ping')return {jsonrpc:'2.0',id,result:{}};
 if(message.method==='tools/list') {
  const tools=await buyerTools(key.customer_id,req);
  return {jsonrpc:'2.0',id,result:{tools:tools.map(tool=>({name:tool.name,description:tool.description,inputSchema:tool.inputSchema}))}};
 }
 if(message.method==='tools/call') {
  const name=message.params?.name,args=message.params?.arguments||{};
  if(typeof name!=='string'||!args||typeof args!=='object'||Array.isArray(args))return {jsonrpc:'2.0',id,error:{code:-32602,message:'Invalid tool call parameters'}};
  const idempotencyKey=String(req.headers['idempotency-key']||'').trim();
  if(!/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey))return reply.code(400).send({error:'A valid Idempotency-Key header (8-128 safe characters) is required for every MCP tool call'});

  const tools=await buyerTools(key.customer_id,req),tool=tools.find(item=>item.name===name);
  const safeArgs=validateToolRequest(name,args);
  if(!safeArgs.ok)return {jsonrpc:'2.0',id,error:{code:-32602,message:safeArgs.error}};
  if(tool){const valid=validateBuyerToolArgs(tool,args);if(!valid.ok)return {jsonrpc:'2.0',id,error:{code:-32602,message:valid.error}};}
  if(!tool)return {jsonrpc:'2.0',id,error:{code:-32602,message:'Tool is unavailable or not purchased'}};
  const listingForLimits=tool.listing|| (await getBuyerEntitledListings(key.customer_id)).find(item=>item.id===tool.listingId);
  const limit=Number(listingForLimits?.rate_limit_per_minute||60);
  const entitlementId=tool.listing?.entitlement_id || listingForLimits?.entitlement_id;
  const reservation=await pool.connect();let usageId,chargeContext=null,idempotencyRecordId=null;
  const idempotencyHash=createHash('sha256').update(idempotencyKey).digest('hex');
  const stableJson=value=>Array.isArray(value)?'['+value.map(stableJson).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+stableJson(value[key])).join(',')+'}':JSON.stringify(value);
  const requestHash=createHash('sha256').update(stableJson({customerId:key.customer_id,listingId:tool.listingId,toolName:name,args})).digest('hex');
  try {
   await reservation.query('BEGIN');
   await reservation.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))',[key.customer_id,'mcp-idem:'+idempotencyHash]);
   const prior=(await reservation.query("SELECT id,request_hash,status,response,updated_at FROM marketplace_mcp_call_idempotency WHERE customer_id=$1 AND key_hash=$2 FOR UPDATE",[key.customer_id,idempotencyHash])).rows[0];
   if(prior){
    if(prior.request_hash!==requestHash){await reservation.query('ROLLBACK');return {jsonrpc:'2.0',id,error:{code:-32600,message:'Idempotency-Key was already used with a different request'}};}
    if(prior.status==='completed'){await reservation.query('ROLLBACK');return {...prior.response,id};}
    if(prior.status==='processing'){
     const stale=await reservation.query("UPDATE marketplace_mcp_call_idempotency SET status='unknown',updated_at=now() WHERE id=$1 AND status='processing' AND updated_at<now()-interval '3 minutes'",[prior.id]);
     if(stale.rowCount)await reservation.query('COMMIT');
     else await reservation.query('ROLLBACK');
    }else{
     await reservation.query('ROLLBACK');
    }
    return {jsonrpc:'2.0',id,error:{code:-32006,message:'A request with this Idempotency-Key is already processing or has an unknown upstream outcome. Do not retry with a new key until reconciled.'}};
   }
   const idem=(await reservation.query("INSERT INTO marketplace_mcp_call_idempotency(customer_id,buyer_api_key_id,key_hash,request_hash,status) VALUES($1,$2,$3,$4,'processing') RETURNING id",[key.customer_id,key.id,idempotencyHash,requestHash])).rows[0];
   idempotencyRecordId=idem.id;
   await reservation.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))',[key.customer_id,tool.listingId]);
   const rate=(await reservation.query("SELECT count(*)::int AS n FROM marketplace_buyer_tool_usage WHERE customer_id=$1 AND listing_id=$2 AND occurred_at>now()-interval '1 minute'",[key.customer_id,tool.listingId])).rows[0].n;
   if(rate>=limit){await reservation.query('ROLLBACK');return {jsonrpc:'2.0',id,error:{code:-32005,message:'Marketplace rate limit exceeded for this Skill'}};}
   const ent=(await reservation.query("SELECT e.*,l.developer_id FROM api_purchase_entitlements e JOIN api_listings l ON l.id=e.listing_id WHERE e.id=$1 AND e.status='active' AND (e.expires_at IS NULL OR e.expires_at>now()) FOR UPDATE OF e",[entitlementId])).rows[0];
   if(!ent){await reservation.query('ROLLBACK');return {jsonrpc:'2.0',id,error:{code:-32003,message:'Skill entitlement is inactive or expired'}};}
   let usageDecision;
   try{usageDecision=decideUsageCharge({callsUsed:ent.calls_used,includedCalls:ent.included_calls??ent.call_limit,maxCalls:ent.max_calls,chargeModel:ent.charge_model,perCallPriceMinor:ent.per_call_price_minor,overageEnabled:ent.overage_enabled,overagePriceMinor:ent.overage_price_minor});}
   catch(error){req.log.error({err:error,entitlementId},'Invalid marketplace usage pricing configuration');await reservation.query('ROLLBACK');return {jsonrpc:'2.0',id,error:{code:-32003,message:'Skill usage pricing is invalid; contact the publisher'}};}
   if(!usageDecision.allowed){await reservation.query('ROLLBACK');return {jsonrpc:'2.0',id,error:{code:-32003,message:usageDecision.reason==='maximum_calls_reached'?'Your plan maximum call limit has been reached':'Included calls exhausted. Upgrade your plan or enable paid over-limit usage.'}};}
   const charge=BigInt(usageDecision.chargeMinor);
   usageId=randomUUID();
   if(charge>0n){
    const currency=ent.currency||'IDR';
    await reservation.query("SELECT pg_advisory_xact_lock(hashtext('owner-commission-allocation'),hashtext($1))",[currency]);
    const walletId=await ensureBillingAccount(reservation,{type:'buyer_wallet',ownerRef:key.customer_id,currency,normalBalance:'credit'});
    const sellerId=await ensureBillingAccount(reservation,{type:'seller_payable',ownerRef:ent.developer_id,currency,normalBalance:'credit'});
    const platformId=await ensureBillingAccount(reservation,{type:'platform_revenue',currency,normalBalance:'credit'});
    const walletHold=await lockBuyerWalletForSpending(reservation,key.customer_id,currency);
    if(walletHold){await reservation.query('ROLLBACK');return {jsonrpc:'2.0',id,error:{code:-32007,message:'Wallet spending is temporarily locked pending payment-provider review'}};}
    const balance=BigInt(await getBillingBalance(reservation,{type:'buyer_wallet',ownerRef:key.customer_id,currency}));
    if(balance<charge){await reservation.query('ROLLBACK');return {jsonrpc:'2.0',id,error:{code:-32004,message:'Insufficient wallet balance for this paid call',requiredMinor:charge.toString(),currency}};}
    const bps=Number.parseInt(process.env.MARKETPLACE_COMMISSION_BPS||'1500',10);
    const split=calculateRevenueSplit(charge,bps);
    const postings=buildUsageLedgerPostings({walletId,sellerId,platformId,amountMinor:charge.toString(),platformFeeMinor:split.platformFeeMinor,developerEarningMinor:split.developerEarningMinor,direction:'charge'});
    await postBalancedTransaction(reservation,{idempotencyKey:'marketplace-call:'+usageId,source:'marketplace_call_usage',description:'Marketplace paid Skill call '+tool.listingSlug,metadata:{listingId:tool.listingId,customerId:key.customer_id,toolName:name,chargeModel:ent.charge_model},postings});
    let ownerAccountId=null;
    if(BigInt(split.platformFeeMinor)>0n){
     const ownerAccounts=(await reservation.query("SELECT id AS owner_user_id FROM admin_users WHERE role='owner' ORDER BY id LIMIT 2")).rows;
     if(ownerAccounts.length!==1)throw new Error('Exactly one owner account is required before marketplace commission can be recognized');
     ownerAccountId=await ensureBillingAccount(reservation,{type:'owner_payable',ownerRef:ownerAccounts[0].owner_user_id,currency,normalBalance:'credit'});
     await postBalancedTransaction(reservation,{idempotencyKey:'owner-call-revenue:'+usageId,source:'manual_adjustment',description:'Accrue metered marketplace commission to company owner payable',metadata:{usageId,ownerId:ownerAccounts[0].owner_user_id,listingId:tool.listingId},postings:buildOwnerRevenueAllocationPostings({platformId,ownerPayableId:ownerAccountId,amountMinor:split.platformFeeMinor})});
    }
    chargeContext={amount:charge.toString(),walletId,sellerId,platformId,ownerAccountId,developerEarningMinor:split.developerEarningMinor,platformFeeMinor:split.platformFeeMinor,currency,usageId,entitlementId};
   }
   await reservation.query("UPDATE api_purchase_entitlements SET calls_used=calls_used+1 WHERE id=$1",[entitlementId]);
   await reservation.query("INSERT INTO marketplace_buyer_tool_usage(id,buyer_api_key_id,customer_id,listing_id,tool_name,outcome,duration_ms,entitlement_id) VALUES($1,$2,$3,$4,$5,'pending',0,$6)",[usageId,key.id,key.customer_id,tool.listingId,name,entitlementId]);
   await reservation.query("UPDATE marketplace_mcp_call_idempotency SET usage_id=$1,updated_at=now() WHERE id=$2",[usageId,idempotencyRecordId]);
   if(chargeContext)await reservation.query(
    "INSERT INTO marketplace_call_refund_jobs(usage_id,entitlement_id,wallet_account_id,seller_account_id,platform_account_id,owner_account_id,amount_minor,platform_fee_minor,developer_earning_minor,currency,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'awaiting_result')",
    [usageId,entitlementId,chargeContext.walletId,chargeContext.sellerId,chargeContext.platformId,chargeContext.ownerAccountId,chargeContext.amount,chargeContext.platformFeeMinor,chargeContext.developerEarningMinor,chargeContext.currency]
   );
   await reservation.query('COMMIT');
  } catch(error){await reservation.query('ROLLBACK');throw error;} finally {reservation.release();}
  const started=Date.now();let outcome='success',result,unknownReason='';
  try {
   result=tool.remoteConnectionId?await runtime.callTool(tool.remoteConnectionId,tool.remoteToolName,args,{timeoutMs:tool.listing?.timeout_ms}):await callOpenApiTool(tool.listing,tool,args);
   // A remote tool's isError response does not prove that no side effect occurred.
   // Keep the charge unresolved until an operator reconciles the upstream outcome.
   if(result?.isError){
    // HTTP/API error responses can follow a committed upstream side effect (for
    // example, a gateway timeout after the provider completed a POST). Never
    // auto-refund solely because an outbound provider returned a non-2xx result.
    outcome='unknown';
    unknownReason='Upstream API or MCP tool reported an error; side effects cannot be confirmed and require reconciliation.';
   }
  } catch(error) {
   // Transport failures and timeouts are ambiguous for both remote MCP and
   // OpenAPI calls: the upstream may have committed before the response was lost.
   outcome='unknown';
   const timeout=['REQUEST_TIMEOUT','RequestTimeout','UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT','TimeoutError'].includes(String(error?.code||error?.name||''));
   unknownReason=timeout
    ?'Upstream call timed out; outcome requires reconciliation.'
    :'Upstream request failed without a trustworthy execution result; side effects cannot be confirmed.';
   result={isError:true,content:[{type:'text',text:unknownReason+' '+String(error.message||'unknown error').slice(0,300)}]};
  }
  const duration=Math.max(0,Date.now()-started);
  const resultClient=await pool.connect();
  let replayResponse;
  try{
   await resultClient.query('BEGIN');
   const recorded=outcome==='unknown'?{rowCount:0}:await resultClient.query("UPDATE marketplace_buyer_tool_usage SET outcome=$1,duration_ms=$2 WHERE id=$3 AND outcome='pending' RETURNING id",[outcome,duration,usageId]);
   if(outcome==='unknown')await resultClient.query("UPDATE marketplace_mcp_call_idempotency SET status='unknown',updated_at=now() WHERE id=$1 AND status='processing'",[idempotencyRecordId]);
   if(recorded.rowCount&&chargeContext){
    await resultClient.query("UPDATE marketplace_call_refund_jobs SET status=$1,updated_at=now() WHERE usage_id=$2 AND status='awaiting_result'",[outcome==='failure'?'pending':'not_required',usageId]);
   }
   if(recorded.rowCount&&outcome==='failure')await resultClient.query("UPDATE api_purchase_entitlements SET calls_used=GREATEST(calls_used-1,0) WHERE id=$1",[entitlementId]);
   replayResponse=outcome==='unknown'?{jsonrpc:'2.0',id,error:{code:-32006,message:(unknownReason||'Upstream outcome could not be confirmed.')+' Do not retry with a new key; administrator reconciliation is required.'}}:{jsonrpc:'2.0',id,result:result||{content:[{type:'text',text:'No result returned'}]}};
   if(outcome!=='unknown')await resultClient.query("UPDATE marketplace_mcp_call_idempotency SET status='completed',response=$1::jsonb,updated_at=now() WHERE id=$2 AND status='processing'",[JSON.stringify(replayResponse),idempotencyRecordId]);
   await resultClient.query('COMMIT');
  }catch(error){await resultClient.query('ROLLBACK');throw error;}finally{resultClient.release();}
  if(outcome==='failure'&&chargeContext){
   try{await processDueMarketplaceRefunds(pool,req.log,{limit:1});}
   catch(error){req.log.error({err:error,usageId},'Immediate marketplace refund attempt failed; durable retry remains queued');}
  }
  const fingerprint='sha256:'+createHmac('sha256',process.env.MARKETPLACE_METERING_SECRET).update(key.customer_id).digest('hex');
  await pool.query("INSERT INTO api_usage_events(event_id,listing_id,outcome,buyer_fingerprint,occurred_at) VALUES($1,$2,$3,$4,now()) ON CONFLICT(event_id) DO NOTHING",[randomUUID(),tool.listingId,outcome,fingerprint]);
  await pool.query("INSERT INTO api_listing_usage_daily(listing_id,usage_date) VALUES($1,current_date) ON CONFLICT DO NOTHING",[tool.listingId]);
  const unique=outcome==='success'?await pool.query("INSERT INTO api_usage_daily_buyers(listing_id,usage_date,buyer_fingerprint) VALUES($1,current_date,$2) ON CONFLICT DO NOTHING RETURNING buyer_fingerprint",[tool.listingId,fingerprint]):{rowCount:0};
  await pool.query("UPDATE api_listing_usage_daily SET successful_calls=successful_calls+$2,failed_calls=failed_calls+$3,unique_buyers=unique_buyers+$4 WHERE listing_id=$1 AND usage_date=current_date",[tool.listingId,outcome==='success'?1:0,outcome==='failure'?1:0,unique.rowCount?1:0]);
  return replayResponse;
 }
 return {jsonrpc:'2.0',id,error:{code:-32601,message:'Method not found'}};
});
app.get('/api/v1/publisher/overview',async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const profile=(await pool.query("SELECT id,legal_name,display_name,technical_email,support_url,documentation_url,verification_status,created_at FROM developer_profiles WHERE owner_user_id=$1",[req.user.id])).rows[0]||null;
 if(!profile)return {profile:null,listings:[],mcpServers:[],summary:{totalListings:0,pendingListings:0,approvedListings:0,mcpServers:0}};
 const [listings,servers]=await Promise.all([
  pool.query("SELECT l.id,l.slug,l.name,l.category,l.status,l.created_at,l.published_at,COALESCE((SELECT json_agg(json_build_object('id',p.id,'tier',p.tier,'charge_model',p.charge_model,'currency',p.currency,'billing_interval',p.billing_interval,'price_minor',p.price_minor,'included_calls',p.included_calls,'max_calls',p.max_calls,'per_call_price_minor',p.per_call_price_minor,'overage_enabled',p.overage_enabled,'overage_price_minor',p.overage_price_minor) ORDER BY CASE p.tier WHEN 'basic' THEN 1 WHEN 'plus' THEN 2 ELSE 3 END,p.billing_interval) FROM api_listing_plans p WHERE p.listing_id=l.id AND p.is_active=true),'[]'::json) AS plans FROM api_listings l WHERE l.developer_id=$1 ORDER BY l.created_at DESC LIMIT 100",[profile.id]),
  pool.query("SELECT id,name,endpoint,status,discovered_tools,last_connected_at,last_error_code,created_at FROM seller_mcp_servers WHERE developer_id=$1 ORDER BY created_at DESC LIMIT 100",[profile.id])
 ]);
 const items=listings.rows;
 return {profile,listings:items,mcpServers:servers.rows,summary:{totalListings:items.length,pendingListings:items.filter(x=>x.status==='pending_review').length,approvedListings:items.filter(x=>x.status==='approved').length,mcpServers:servers.rowCount}};
});
app.post('/api/v1/publisher/profile',{schema:{body:{type:'object',additionalProperties:false,required:['legalName','displayName','technicalEmail'],properties:{legalName:{type:'string',minLength:2,maxLength:200},displayName:{type:'string',minLength:2,maxLength:120},technicalEmail:{type:'string',format:'email',maxLength:254},supportUrl:{type:'string',format:'uri',maxLength:2048},documentationUrl:{type:'string',format:'uri',maxLength:2048}}}}},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const {rows}=await pool.query("INSERT INTO developer_profiles(owner_user_id,legal_name,display_name,technical_email,support_url,documentation_url) VALUES($1,$2,$3,lower($4),$5,$6) ON CONFLICT(owner_user_id) DO UPDATE SET legal_name=EXCLUDED.legal_name,display_name=EXCLUDED.display_name,technical_email=EXCLUDED.technical_email,support_url=EXCLUDED.support_url,documentation_url=EXCLUDED.documentation_url,updated_at=now() RETURNING id,legal_name,display_name,technical_email,verification_status",[req.user.id,req.body.legalName.trim(),req.body.displayName.trim(),req.body.technicalEmail,req.body.supportUrl||null,req.body.documentationUrl||null]);
 return reply.code(201).send(rows[0]);
});

app.post('/api/v1/publisher/apis',{schema:{body:{type:'object',additionalProperties:false,required:['slug','name','category','description','baseUrl','healthCheckUrl','openApiDocument','upstreamAuthRef','rateLimitPerMinute','timeoutMs','privacyDeclaration'],properties:{
slug:{type:'string',pattern:'^[a-z0-9]+(-[a-z0-9]+)*$',maxLength:100},name:{type:'string',minLength:2,maxLength:160},category:{type:'string',minLength:2,maxLength:80},description:{type:'string',minLength:20,maxLength:4000},baseUrl:{type:'string',format:'uri',maxLength:2048},healthCheckUrl:{type:'string',format:'uri',maxLength:2048},openApiDocument:{type:'object'},upstreamAuthRef:{type:'string',pattern:'^MCP_SECRET_[A-Z0-9_]{1,64}$'},rateLimitPerMinute:{type:'integer',minimum:1,maximum:100000},timeoutMs:{type:'integer',minimum:1000,maximum:120000},privacyDeclaration:{type:'object'},sellerMcpServerId:{type:'string',format:'uuid'},useCases:{type:'array',maxItems:20,items:{type:'string',maxLength:300}}
}}}},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const profile=(await pool.query("SELECT id FROM developer_profiles WHERE owner_user_id=$1",[req.user.id])).rows[0];
 if(!profile)return reply.code(409).send({error:'Create a seller profile first'});
 const base=validateRemoteEndpoint(req.body.baseUrl,process.env.MARKETPLACE_UPSTREAM_ALLOWED_HOSTS||'');
 const health=validateRemoteEndpoint(req.body.healthCheckUrl,process.env.MARKETPLACE_UPSTREAM_ALLOWED_HOSTS||'');
 if(!base.ok||!health.ok)return reply.code(400).send({error:base.error||health.error});
 if(base.url.origin!==health.url.origin)return reply.code(400).send({error:'Health check must use the same upstream origin'});
 if(!validateSecretEnvName(req.body.upstreamAuthRef))return reply.code(400).send({error:'Invalid upstream secret reference'});
 if(!req.body.openApiDocument.openapi&&!String(req.body.openApiDocument.swagger||'').startsWith('2.'))return reply.code(400).send({error:'OpenAPI 3.x or Swagger 2.x document is required'});
 let serverId=null;
 if(req.body.sellerMcpServerId){
  const server=(await pool.query("SELECT id FROM seller_mcp_servers WHERE id=$1 AND developer_id=$2",[req.body.sellerMcpServerId,profile.id])).rows[0];
  if(!server)return reply.code(400).send({error:'Seller MCP server does not belong to this developer'});
  serverId=server.id;
 }
 const {rows}=await pool.query("INSERT INTO api_listings(developer_id,slug,name,category,description,use_cases,base_url,health_check_url,openapi_document,upstream_auth_ref,rate_limit_per_minute,timeout_ms,privacy_declaration,seller_mcp_server_id) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9::jsonb,$10,$11,$12,$13::jsonb,$14) RETURNING id,slug,name,status,created_at",
 [profile.id,req.body.slug,req.body.name.trim(),req.body.category,req.body.description.trim(),JSON.stringify(req.body.useCases||[]),req.body.baseUrl,req.body.healthCheckUrl,JSON.stringify(req.body.openApiDocument),req.body.upstreamAuthRef,req.body.rateLimitPerMinute,req.body.timeoutMs,JSON.stringify(req.body.privacyDeclaration),serverId]);
 return reply.code(201).send(rows[0]);
});

app.post('/api/v1/publisher/apis/:id/plans',{schema:{body:{type:'object',additionalProperties:false,required:['plans'],properties:{plans:{type:'array',minItems:6,maxItems:6,items:{type:'object',additionalProperties:false,required:['tier','chargeModel','currency','billingInterval','priceMinor','includedCalls','maxCalls','perCallPriceMinor','overageEnabled','overagePriceMinor'],properties:{tier:{type:'string',enum:['basic','plus','pro']},chargeModel:{type:'string',enum:['per_skill','per_call']},currency:{type:'string',enum:['IDR','USD']},billingInterval:{type:'string',enum:['month','year']},priceMinor:{type:'integer',minimum:0,maximum:100000000000},includedCalls:{type:'integer',minimum:0,maximum:1000000000},maxCalls:{anyOf:[{type:'integer',minimum:1,maximum:1000000000},{type:'null'}]},perCallPriceMinor:{type:'integer',minimum:0,maximum:100000000000},overageEnabled:{type:'boolean'},overagePriceMinor:{type:'integer',minimum:0,maximum:100000000000}}}}}}}},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const profile=(await pool.query("SELECT id FROM developer_profiles WHERE owner_user_id=$1",[req.user.id])).rows[0];
 if(!profile)return reply.code(409).send({error:'Create a seller profile first'});
 const listing=(await pool.query("SELECT id FROM api_listings WHERE id=$1 AND developer_id=$2",[req.params.id,profile.id])).rows[0];
 if(!listing)return reply.code(404).send({error:'API listing not found for this seller'});
 const plans=req.body.plans;
 const seen=new Set();
 if(plans.length!==6)return reply.code(400).send({error:'Configure exactly six plans: Basic, Plus and Pro with monthly and yearly billing.'});
 const tierModels=new Map();
 for(const p of plans){
  const key=[p.tier,p.billingInterval,p.chargeModel].join(':');
  if(seen.has(key))return reply.code(400).send({error:'Duplicate plan tier, interval and charge model'});seen.add(key);
  const prior=tierModels.get(p.tier);
  if(prior&&(prior.model!==p.chargeModel||prior.currency!==p.currency))return reply.code(400).send({error:'Monthly and yearly plans in each tier must use the same charge model and currency.'});
  tierModels.set(p.tier,{model:p.chargeModel,currency:p.currency});
  if(p.chargeModel==='per_skill'&&(p.priceMinor<=0||p.includedCalls<=0))return reply.code(400).send({error:'Per-skill plans require a positive subscription price and included call quota'});
  if(p.chargeModel==='per_call'&&p.perCallPriceMinor<=0)return reply.code(400).send({error:'Per-call plans require a positive per-call price'});
  if(p.maxCalls!==null&&p.maxCalls<p.includedCalls)return reply.code(400).send({error:'Maximum calls cannot be lower than included calls'});
  if(p.overageEnabled&&(p.chargeModel!=='per_skill'||p.overagePriceMinor<=0))return reply.code(400).send({error:'Paid over-limit is available only for per-skill plans and requires a positive price'});
 }
 if(!['basic','plus','pro'].every(t=>tierModels.has(t))||!['basic','plus','pro'].every(t=>['month','year'].every(interval=>plans.some(p=>p.tier===t&&p.billingInterval===interval))))return reply.code(400).send({error:'Each Basic, Plus and Pro tier must include monthly and yearly plans.'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  await client.query("UPDATE api_listing_plans SET is_active=false,updated_at=now() WHERE listing_id=$1",[listing.id]);
  const saved=[];
  for(const p of plans){
   const row=(await client.query("INSERT INTO api_listing_plans(listing_id,tier,charge_model,currency,billing_interval,price_minor,included_calls,max_calls,per_call_price_minor,overage_enabled,overage_price_minor,is_active) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,true) ON CONFLICT(listing_id,tier,billing_interval,charge_model) DO UPDATE SET currency=EXCLUDED.currency,price_minor=EXCLUDED.price_minor,included_calls=EXCLUDED.included_calls,max_calls=EXCLUDED.max_calls,per_call_price_minor=EXCLUDED.per_call_price_minor,overage_enabled=EXCLUDED.overage_enabled,overage_price_minor=EXCLUDED.overage_price_minor,is_active=true,updated_at=now() RETURNING id,tier,charge_model,currency,billing_interval,price_minor,included_calls,max_calls,per_call_price_minor,overage_enabled,overage_price_minor,is_active",[listing.id,p.tier,p.chargeModel,p.currency,p.billingInterval,p.priceMinor,p.includedCalls,p.maxCalls,p.perCallPriceMinor,p.overageEnabled,p.overagePriceMinor])).rows[0];
   saved.push(row);
  }
  await client.query('COMMIT');return reply.code(200).send({items:saved});
 }catch(error){await client.query('ROLLBACK');req.log.error({err:error},'Seller plan configuration failed');return reply.code(500).send({error:'Could not save plan configuration'});}finally{client.release();}
});
app.post('/api/v1/publisher/mcp-servers/:id/listing',{schema:{body:{type:'object',additionalProperties:false,required:['slug','name','category','description','privacyDeclaration'],properties:{slug:{type:'string',pattern:'^[a-z0-9]+(-[a-z0-9]+)*$',maxLength:100},name:{type:'string',minLength:2,maxLength:160},category:{type:'string',minLength:2,maxLength:80},description:{type:'string',minLength:20,maxLength:4000},privacyDeclaration:{type:'object'},useCases:{type:'array',maxItems:20,items:{type:'string',maxLength:300}}}}}},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const server=(await pool.query("SELECT s.id,s.endpoint,s.secret_ref,s.developer_id FROM seller_mcp_servers s JOIN developer_profiles d ON d.id=s.developer_id WHERE s.id=$1 AND d.owner_user_id=$2",[req.params.id,req.user.id])).rows[0];
 if(!server)return reply.code(404).send({error:'Seller MCP server not found'});
 const emptyOpenApi={openapi:'3.1.0',info:{title:req.body.name,version:'1.0.0'},paths:{}};
 const {rows}=await pool.query("INSERT INTO api_listings(developer_id,slug,name,category,description,use_cases,base_url,health_check_url,openapi_document,upstream_auth_ref,rate_limit_per_minute,timeout_ms,privacy_declaration,seller_mcp_server_id) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$7,$8::jsonb,$9,60,30000,$10::jsonb,$11) RETURNING id,slug,name,status,created_at",
 [server.developer_id,req.body.slug,req.body.name.trim(),req.body.category,req.body.description.trim(),JSON.stringify(req.body.useCases||[]),server.endpoint,JSON.stringify(emptyOpenApi),server.secret_ref||'MCP_SECRET_NOT_USED',JSON.stringify(req.body.privacyDeclaration),server.id]);
 return reply.code(201).send(rows[0]);
});
app.post('/api/v1/admin/apis/:id/review',{schema:{body:{type:'object',additionalProperties:false,required:['decision','checklist'],properties:{decision:{type:'string',enum:['pass','conditional','fail']},checklist:{type:'object',additionalProperties:false,required:['ssrfEgress','tlsVerification','upstreamAuthentication','healthCheck'],properties:{ssrfEgress:{type:'boolean'},tlsVerification:{type:'boolean'},upstreamAuthentication:{type:'boolean'},healthCheck:{type:'boolean'}}},findings:{type:'array',maxItems:30,items:{type:'string',maxLength:500}},evidenceUrl:{type:'string',format:'uri',maxLength:2048}}}}},async(req,reply)=>{
 if(!['owner','admin'].includes(req.user.role))return reply.code(403).send({error:'Owner/admin review required'});
 const allEvidence=['ssrfEgress','tlsVerification','upstreamAuthentication','healthCheck'].every(key=>req.body.checklist[key]===true);
 if(req.body.decision==='pass'&&!allEvidence)return reply.code(400).send({error:'PASS requires all four verified reviewer checks'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const listing=(await client.query("SELECT id,seller_mcp_server_id FROM api_listings WHERE id=$1 FOR UPDATE",[req.params.id])).rows[0];
  if(!listing){await client.query('ROLLBACK');return reply.code(404).send({error:'API listing not found'});}
  if(req.body.decision==='pass'){
   const configured=await client.query("SELECT (EXISTS(SELECT 1 FROM api_listing_plans WHERE listing_id=$1 AND is_active=true) OR EXISTS(SELECT 1 FROM api_listing_pricing WHERE listing_id=$1 AND is_active=true)) AS ok",[listing.id]);
   if(!configured.rows[0].ok){await client.query('ROLLBACK');return reply.code(409).send({error:'A listing must have at least one active pricing plan before approval'});}
  }
  const status=req.body.decision==='pass'?'approved':req.body.decision==='conditional'?'reviewing':'rejected';
  await client.query("INSERT INTO api_listing_reviews(listing_id,reviewer_id,decision,checklist,findings,evidence_url) VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6)",
   [listing.id,req.user.id,req.body.decision,JSON.stringify(req.body.checklist),JSON.stringify(req.body.findings||[]),req.body.evidenceUrl||null]);
  await client.query("UPDATE api_listings SET status=$1,published_at=CASE WHEN $1='approved' THEN now() ELSE NULL END,updated_at=now() WHERE id=$2",[status,listing.id]);
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'marketplace.api_reviewed','api_listing',$2,$3::jsonb)",[req.user.id,listing.id,JSON.stringify({decision:req.body.decision,checklist:req.body.checklist})]);
  await client.query('COMMIT');
  return {id:listing.id,status,decision:req.body.decision};
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
});
app.post('/api/v1/admin/publisher-profiles/:id/review',{schema:{body:{type:'object',additionalProperties:false,required:['decision'],properties:{decision:{type:'string',enum:['verified','rejected','suspended']},notes:{type:'string',maxLength:1000}}}}},async(req,reply)=>{
 if(!['owner','admin'].includes(req.user.role))return reply.code(403).send({error:'Owner/admin review required'});
 const result=await pool.query("UPDATE developer_profiles SET verification_status=$1,verification_notes=$2,updated_at=now() WHERE id=$3 RETURNING id,verification_status",[req.body.decision,req.body.notes||null,req.params.id]);
 if(!result.rowCount)return reply.code(404).send({error:'Developer profile not found'});
 await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'publisher.profile_reviewed','developer_profile',$2,$3::jsonb)",[req.user.id,req.params.id,JSON.stringify({decision:req.body.decision,notes:req.body.notes||null})]);
 return result.rows[0];
});
app.post('/api/v1/admin/seller-mcp-servers/:id/review',{schema:{body:{type:'object',additionalProperties:false,required:['decision'],properties:{decision:{type:'string',enum:['approved','rejected','suspended']},notes:{type:'string',maxLength:1000}}}}},async(req,reply)=>{
 if(!['owner','admin'].includes(req.user.role))return reply.code(403).send({error:'Owner/admin review required'});
 const result=await pool.query("UPDATE seller_mcp_servers SET status=$1,updated_at=now() WHERE id=$2 RETURNING id,status",[req.body.decision,req.params.id]);
 if(!result.rowCount)return reply.code(404).send({error:'Seller MCP server not found'});
 if(req.body.decision!=='approved')await runtime.deactivate('seller-mcp:'+req.params.id);
 await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'seller_mcp.reviewed','seller_mcp_server',$2,$3::jsonb)",[req.user.id,req.params.id,JSON.stringify({decision:req.body.decision,notes:req.body.notes||null})]);
 return result.rows[0];
});
app.post('/api/v1/publisher/mcp-servers',{
 schema:{body:{type:'object',additionalProperties:false,required:['name','endpoint'],properties:{
  name:{type:'string',minLength:2,maxLength:120},
  endpoint:{type:'string',format:'uri',maxLength:2048},
  authType:{type:'string',enum:['none','bearer']},
  bearerToken:{type:'string',minLength:1,maxLength:8192},
 }}}
},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const profile=(await pool.query("SELECT id FROM developer_profiles WHERE owner_user_id=$1",[req.user.id])).rows[0];
 if(!profile)return reply.code(409).send({error:'Create a seller profile first'});
 const endpoint=validateRemoteEndpoint(req.body.endpoint,process.env.MCP_ALLOWED_HOSTS||'');
 if(!endpoint.ok)return reply.code(400).send({error:endpoint.error});
 const authType=req.body.authType||'none';
 if(!['none','bearer'].includes(authType))return reply.code(400).send({error:'Unsupported MCP authentication type'});
 if(authType==='bearer'&&!req.body.bearerToken)return reply.code(400).send({error:'Bearer token is required for bearer authentication'});
 if(authType==='none'&&req.body.bearerToken)return reply.code(400).send({error:'Credentials are not accepted when authentication is disabled'});
 let encrypted=null;
 if(req.body.bearerToken){
  try{encrypted=encryptMcpCredential(req.body.bearerToken);}
  catch(error){req.log.error({err:error},'MCP credential encryption is unavailable');return reply.code(503).send({error:'Secure credential storage is not configured on this environment'});}
 }
 const {rows}=await pool.query(`INSERT INTO seller_mcp_servers(developer_id,name,endpoint,secret_ref,auth_type,credential_ciphertext,credential_nonce,credential_tag,credential_version)
  VALUES($1,$2,$3,NULL,$4,$5,$6,$7,$8)
  ON CONFLICT(developer_id,endpoint) DO UPDATE SET name=EXCLUDED.name,secret_ref=NULL,auth_type=EXCLUDED.auth_type,
  credential_ciphertext=EXCLUDED.credential_ciphertext,credential_nonce=EXCLUDED.credential_nonce,credential_tag=EXCLUDED.credential_tag,
  credential_version=EXCLUDED.credential_version,updated_at=now()
  RETURNING id,name,endpoint,status,auth_type,discovered_tools,created_at`,
  [profile.id,req.body.name.trim(),req.body.endpoint,authType,encrypted?.ciphertext||null,encrypted?.nonce||null,encrypted?.tag||null,encrypted?.version||null]);
 return reply.code(201).send({...rows[0],hasCredential:Boolean(encrypted),note:'Credentials are encrypted at rest. Connections remain private until platform security review approves them.'});
});
app.get('/api/v1/publisher/mcp-servers',async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const {rows}=await pool.query("SELECT s.id,s.name,s.endpoint,s.status,s.auth_type,(s.credential_ciphertext IS NOT NULL) AS has_credential,s.discovered_tools,s.last_connected_at,s.last_error_code,s.created_at FROM seller_mcp_servers s JOIN developer_profiles d ON d.id=s.developer_id WHERE d.owner_user_id=$1 ORDER BY s.created_at DESC",[req.user.id]);
 return {items:rows};
});
app.post('/api/v1/publisher/mcp-servers/:id/test',async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const server=(await pool.query("SELECT s.* FROM seller_mcp_servers s JOIN developer_profiles d ON d.id=s.developer_id WHERE s.id=$1 AND d.owner_user_id=$2",[req.params.id,req.user.id])).rows[0];
 if(!server)return reply.code(404).send({error:'Seller MCP server not found'});
 // Keep seller diagnostics isolated from the live Buyer execution session.
 const connectionId='seller-mcp-test:'+server.id+':'+randomUUID();
 try {
  let authToken=null;
  if(server.credential_ciphertext){
   try{authToken=decryptMcpCredential({ciphertext:server.credential_ciphertext,nonce:server.credential_nonce,tag:server.credential_tag,version:server.credential_version});}
   catch(error){req.log.error({err:error,serverId:server.id},'MCP credential decryption failed');return reply.code(503).send({error:'MCP credential vault cannot decrypt this connection'});}
  }
  await runtime.sync({id:connectionId,name:server.name,transport:'streamable-http',endpoint:server.endpoint,authToken});
  const connected=await runtime.connect(connectionId);
  await pool.query("UPDATE seller_mcp_servers SET discovered_tools=$1::jsonb,last_connected_at=now(),last_error_code=NULL,updated_at=now() WHERE id=$2",[JSON.stringify(connected.tools),server.id]);
  await runtime.dispose(connectionId);
  return {status:'connected',toolCount:connected.tools.length,tools:connected.tools};
 } catch(error) {
  await runtime.dispose(connectionId);
  await pool.query("UPDATE seller_mcp_servers SET last_error_code='MCP_CONNECTION_FAILED',updated_at=now() WHERE id=$1",[server.id]);
  req.log.warn({err:error,serverId:server.id},'Seller MCP connection test failed');
  return reply.code(502).send({error:'Could not connect to seller MCP server'});
 }
});
app.get('/api/v1/storefront/categories', async (req, reply) => {
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const {rows}=await pool.query(`SELECT category,count(*)::int AS listing_count
  FROM api_listings WHERE status='approved' GROUP BY category ORDER BY lower(category)`);
 return {items:rows};
});
app.get('/api/v1/storefront/apis', async (req, reply) => {
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const q=String(req.query.q||'').trim().slice(0,120);
 const category=String(req.query.category||'').trim().slice(0,80);
 const sort=String(req.query.sort||'popular');
 const orderBy={popular:'usage_count DESC,average_rating DESC',rating:'average_rating DESC,review_count DESC',newest:'published_at DESC',name:'lower(name) ASC'}[sort];
 if(!orderBy)return reply.code(400).send({error:'Invalid sort option'});
 const limit=Math.min(Math.max(Number.parseInt(req.query.limit||'24',10)||24,1),100);
 const offset=Math.max(Number.parseInt(req.query.offset||'0',10)||0,0);
 const {rows}=await pool.query(`SELECT l.id,l.slug,l.name,l.category,l.description,l.use_cases,l.icon_url,
  COALESCE(CASE WHEN pl.charge_model='per_skill' THEN 'subscription' WHEN pl.charge_model='per_call' THEN 'pay_as_you_go' END,p.model) AS pricing_model,
  COALESCE(pl.currency,p.currency) AS currency,COALESCE(pl.price_minor,p.unit_amount_minor) AS unit_amount_minor,
  COALESCE(pl.billing_interval,p.billing_interval) AS billing_interval,COALESCE(pl.included_calls,p.included_calls) AS included_calls,
  COALESCE(pl.per_call_price_minor,p.price_per_call_minor) AS price_per_call_minor,p.free_calls,
  pl.tier AS plan_tier,pl.charge_model,
  COALESCE(u.usage_count,0)::bigint AS usage_count,COALESCE(r.average_rating,0)::numeric(3,2) AS average_rating,
  COALESCE(r.review_count,0)::int AS review_count,l.published_at
  FROM api_listings l
  LEFT JOIN LATERAL (SELECT model,currency,unit_amount_minor,billing_interval,included_calls,price_per_call_minor,free_calls
   FROM api_listing_pricing WHERE listing_id=l.id AND is_active=true ORDER BY created_at DESC LIMIT 1) p ON true
  LEFT JOIN LATERAL (SELECT tier,charge_model,currency,billing_interval,price_minor,included_calls,per_call_price_minor
   FROM api_listing_plans WHERE listing_id=l.id AND is_active=true
   ORDER BY CASE tier WHEN 'basic' THEN 1 WHEN 'plus' THEN 2 ELSE 3 END,billing_interval='month' DESC LIMIT 1) pl ON true
  LEFT JOIN (SELECT listing_id,sum(successful_calls)::bigint AS usage_count FROM api_listing_usage_daily
   WHERE usage_date >= current_date-30 GROUP BY listing_id) u ON u.listing_id=l.id
  LEFT JOIN (SELECT listing_id,avg(rating)::numeric(3,2) AS average_rating,count(*)::int AS review_count
   FROM api_customer_reviews WHERE status='published' GROUP BY listing_id) r ON r.listing_id=l.id
  WHERE l.status='approved' AND ($1='' OR l.category ILIKE $1) AND
   ($2='' OR l.name ILIKE '%'||$2||'%' OR l.description ILIKE '%'||$2||'%')
  ORDER BY ${orderBy} LIMIT $3 OFFSET $4`,[category,q,limit,offset]);
 const total=(await pool.query(`SELECT count(*)::int AS total FROM api_listings WHERE status='approved'
  AND ($1='' OR category ILIKE $1) AND ($2='' OR name ILIKE '%'||$2||'%' OR description ILIKE '%'||$2||'%')`,[category,q])).rows[0].total;
 return {items:rows,total,limit,offset,sort};
});
app.get('/api/v1/storefront/apis/popular', async (req, reply) => {
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const limit=Math.min(Math.max(Number.parseInt(req.query.limit||'10',10)||10,1),50);
 const {rows}=await pool.query(`SELECT l.id,l.slug,l.name,l.category,l.description,l.icon_url,
  CASE WHEN pl.charge_model='per_skill' THEN 'subscription' WHEN pl.charge_model='per_call' THEN 'pay_as_you_go' END AS pricing_model,
  pl.currency,pl.price_minor AS unit_amount_minor,pl.billing_interval,pl.included_calls,pl.per_call_price_minor AS price_per_call_minor,
  pl.tier AS plan_tier,pl.charge_model,
  COALESCE(u.usage_count,0)::bigint AS usage_count,COALESCE(r.average_rating,0)::numeric(3,2) AS average_rating,
  COALESCE(r.review_count,0)::int AS review_count
  FROM api_listings l
  LEFT JOIN LATERAL (SELECT tier,charge_model,currency,billing_interval,price_minor,included_calls,per_call_price_minor FROM api_listing_plans
   WHERE listing_id=l.id AND is_active=true ORDER BY CASE tier WHEN 'basic' THEN 1 WHEN 'plus' THEN 2 ELSE 3 END,billing_interval='month' DESC LIMIT 1) pl ON true
  LEFT JOIN (SELECT listing_id,sum(successful_calls)::bigint AS usage_count FROM api_listing_usage_daily
   WHERE usage_date >= current_date-30 GROUP BY listing_id) u ON u.listing_id=l.id
  LEFT JOIN (SELECT listing_id,avg(rating)::numeric(3,2) AS average_rating,count(*)::int AS review_count
   FROM api_customer_reviews WHERE status='published' GROUP BY listing_id) r ON r.listing_id=l.id
  WHERE l.status='approved' ORDER BY usage_count DESC,average_rating DESC,review_count DESC LIMIT $1`,[limit]);
 return {items:rows,periodDays:30,ranking:'successful_api_calls_then_rating'};
});
app.get('/api/v1/storefront/apis/:slug', async (req, reply) => {
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const {rows}=await pool.query(`SELECT l.id,l.slug,l.name,l.category,l.description,l.use_cases,l.icon_url,
  p.model AS pricing_model,p.currency,p.unit_amount_minor,p.billing_interval,p.included_calls,p.price_per_call_minor,p.free_calls,
  COALESCE(r.average_rating,0)::numeric(3,2) AS average_rating,COALESCE(r.review_count,0)::int AS review_count,l.published_at
  FROM api_listings l LEFT JOIN LATERAL (SELECT model,currency,unit_amount_minor,billing_interval,included_calls,price_per_call_minor,free_calls
   FROM api_listing_pricing WHERE listing_id=l.id AND is_active=true ORDER BY created_at DESC LIMIT 1) p ON true
  LEFT JOIN (SELECT listing_id,avg(rating)::numeric(3,2) AS average_rating,count(*)::int AS review_count
   FROM api_customer_reviews WHERE status='published' GROUP BY listing_id) r ON r.listing_id=l.id
  WHERE l.slug=$1 AND l.status='approved'`,[req.params.slug]);
 if(!rows[0])return reply.code(404).send({error:'API listing not found'});
 const plans=(await pool.query("SELECT id,tier,charge_model,currency,billing_interval,price_minor,included_calls,max_calls,per_call_price_minor,overage_enabled,overage_price_minor FROM api_listing_plans WHERE listing_id=$1 AND is_active=true ORDER BY CASE tier WHEN 'basic' THEN 1 WHEN 'plus' THEN 2 ELSE 3 END,billing_interval",[rows[0].id])).rows;
 return {...rows[0],plans};
});
app.get('/api/v1/storefront/apis/:slug/reviews', async (req, reply) => {
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const listing=(await pool.query("SELECT id FROM api_listings WHERE slug=$1 AND status='approved'",[req.params.slug])).rows[0];
 if(!listing)return reply.code(404).send({error:'API listing not found'});
 const limit=Math.min(Math.max(Number.parseInt(req.query.limit||'20',10)||20,1),100);
 const offset=Math.max(Number.parseInt(req.query.offset||'0',10)||0,0);
 const {rows}=await pool.query(`SELECT r.id,r.rating,r.title,r.body,r.created_at,c.display_name AS reviewer
  FROM api_customer_reviews r JOIN marketplace_customers c ON c.id=r.customer_id
  WHERE r.listing_id=$1 AND r.status='published' ORDER BY r.created_at DESC LIMIT $2 OFFSET $3`,[listing.id,limit,offset]);
 return {items:rows,limit,offset};
});
app.post('/api/v1/customers/register',async(req,reply)=>reply.code(410).send({error:'Password-based buyer registration is disabled. Continue with Google.'}));
app.post('/api/v1/customers/login',async(req,reply)=>reply.code(410).send({error:'Password-based buyer login is disabled. Continue with Google.'}));
app.post('/api/v1/storefront/apis/:slug/reviews',{schema:{body:{type:'object',additionalProperties:false,required:['rating','title','body'],properties:{
 rating:{type:'integer',minimum:1,maximum:5},title:{type:'string',minLength:3,maxLength:120},body:{type:'string',minLength:10,maxLength:3000}
}}}},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const token=parseCookies(req.headers.cookie)[buyerCookieName];
 if(!token)return reply.code(401).send({error:'Customer authentication required'});
 const customer=(await pool.query("SELECT c.id FROM marketplace_customer_sessions s JOIN marketplace_customers c ON c.id=s.customer_id WHERE s.token_hash=$1 AND s.expires_at>now() AND c.is_active=true",[hashToken(token)])).rows[0];
 if(!customer)return reply.code(401).send({error:'Invalid or expired customer session'});
 const listing=(await pool.query("SELECT id FROM api_listings WHERE slug=$1 AND status='approved'",[req.params.slug])).rows[0];
 if(!listing)return reply.code(404).send({error:'API listing not found'});
 const entitlement=(await pool.query(`SELECT e.id FROM api_purchase_entitlements e
  JOIN marketplace_order_items oi ON oi.id=e.order_item_id
  JOIN marketplace_orders o ON o.id=oi.order_id
  WHERE e.customer_id=$1 AND e.listing_id=$2 AND e.status='active' AND o.status='paid' AND o.total_minor>0
  ORDER BY e.granted_at DESC LIMIT 1`,[customer.id,listing.id])).rows[0];
 if(!entitlement)return reply.code(403).send({error:'A verified paid purchase is required to review this API'});
 const {rows}=await pool.query(`INSERT INTO api_customer_reviews(listing_id,customer_id,entitlement_id,rating,title,body)
  VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(listing_id,customer_id) DO UPDATE SET
  entitlement_id=EXCLUDED.entitlement_id,rating=EXCLUDED.rating,title=EXCLUDED.title,body=EXCLUDED.body,status='published',updated_at=now()
  RETURNING id,rating,title,body,status,created_at`,[listing.id,customer.id,entitlement.id,req.body.rating,req.body.title.trim(),req.body.body.trim()]);
 await pool.query("INSERT INTO audit_events(action,resource_type,resource_id,metadata) VALUES('storefront.verified_review.upserted','api_customer_review',$1,$2::jsonb)",
 [rows[0].id,JSON.stringify({listingId:listing.id,rating:req.body.rating})]);
 return reply.code(201).send(rows[0]);
});
app.post('/api/v1/customers/logout',async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const token=parseCookies(req.headers.cookie)[buyerCookieName];
 if(!token)return reply.code(401).send({error:'Customer authentication required'});
 await pool.query("DELETE FROM marketplace_customer_sessions WHERE token_hash=$1",[hashToken(token)]);
 reply.header('Set-Cookie',[clearCookie(buyerCookieName),clearCookie(csrfCookieName,{httpOnly:false,sameSite:'Strict'})]);
 return {success:true};
});
app.post('/api/v1/integrations/gateway/usage',async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const secret=process.env.MARKETPLACE_METERING_SECRET;
 if(!secret)return reply.code(503).send({error:'Metering integration is not configured'});
 const ts=String(req.headers['x-marketplace-timestamp']||''),sig=String(req.headers['x-marketplace-signature']||''),seconds=Number(ts);
 if(!/^\d{10}$/.test(ts)||!Number.isSafeInteger(seconds)||Math.abs(Date.now()/1000-seconds)>300)return reply.code(401).send({error:'Invalid or expired event timestamp'});
 const expected=createHmac('sha256',secret).update(ts+'.'+JSON.stringify(req.body)).digest('hex');
 const supplied=Buffer.from(sig,'hex'),wanted=Buffer.from(expected,'hex');
 if(supplied.length!==wanted.length||!timingSafeEqual(supplied,wanted))return reply.code(401).send({error:'Invalid event signature'});
 const body=req.body||{};
 if(typeof body.eventId!=='string'||body.eventId.length<8||body.eventId.length>128||typeof body.listingSlug!=='string'||
  !['success','failure'].includes(body.outcome)||typeof body.buyerFingerprint!=='string'||!/^sha256:[a-f0-9]{64}$/.test(body.buyerFingerprint))
  return reply.code(400).send({error:'Invalid usage event payload'});
 const occurredAt=new Date(body.occurredAt||Date.now());
 if(!Number.isFinite(occurredAt.getTime())||Math.abs(Date.now()-occurredAt.getTime())>86400000)return reply.code(400).send({error:'Invalid event time'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const listing=(await client.query("SELECT id FROM api_listings WHERE slug=$1 AND status='approved'",[body.listingSlug])).rows[0];
  if(!listing){await client.query('ROLLBACK');return reply.code(404).send({error:'Approved listing not found'});}
  const inserted=(await client.query(`INSERT INTO api_usage_events(event_id,listing_id,outcome,buyer_fingerprint,occurred_at)
   VALUES($1,$2,$3,$4,$5) ON CONFLICT(event_id) DO NOTHING RETURNING id`,
   [body.eventId,listing.id,body.outcome,body.buyerFingerprint,occurredAt])).rows[0];
  if(!inserted){
   const prior=(await client.query("SELECT listing_id,outcome,buyer_fingerprint,occurred_at FROM api_usage_events WHERE event_id=$1",[body.eventId])).rows[0];
   const same=prior&&prior.listing_id===listing.id&&prior.outcome===body.outcome&&prior.buyer_fingerprint===body.buyerFingerprint&&new Date(prior.occurred_at).getTime()===occurredAt.getTime();
   await client.query('COMMIT');
   if(!same)return reply.code(409).send({error:'Event ID was already used with a different payload'});
   return {accepted:true,duplicate:true};
  }
  const day=occurredAt.toISOString().slice(0,10);
  await client.query(`INSERT INTO api_listing_usage_daily(listing_id,usage_date,successful_calls,failed_calls)
   VALUES($1,$2,$3,$4) ON CONFLICT(listing_id,usage_date) DO UPDATE SET
   successful_calls=api_listing_usage_daily.successful_calls+EXCLUDED.successful_calls,
   failed_calls=api_listing_usage_daily.failed_calls+EXCLUDED.failed_calls`,
   [listing.id,day,body.outcome==='success'?1:0,body.outcome==='failure'?1:0]);
  if(body.outcome==='success'){
   const unique=(await client.query(`INSERT INTO api_usage_daily_buyers(listing_id,usage_date,buyer_fingerprint)
    VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING buyer_fingerprint`,[listing.id,day,body.buyerFingerprint])).rows.length>0;
   if(unique)await client.query("UPDATE api_listing_usage_daily SET unique_buyers=unique_buyers+1 WHERE listing_id=$1 AND usage_date=$2",[listing.id,day]);
  }
  await client.query('COMMIT');return {accepted:true,duplicate:false};
 }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
});


app.get('/api/v1/overview', async () => {
  const mcpConnections = Number((await pool.query('SELECT count(*)::int AS n FROM mcp_connections')).rows[0].n);
  const counts = (await pool.query("SELECT count(*) FILTER (WHERE status='draft')::int AS drafts, count(*) FILTER (WHERE status='pending_approval')::int AS \"pendingApproval\", count(*) FILTER (WHERE status='published')::int AS published FROM campaigns")).rows[0];
  return { service: 'IO API Market', environment: process.env.NODE_ENV || 'development', persistence: 'postgresql', mcpConnections, campaigns: counts };
});


app.post('/api/v1/content/generate', { config:{rateLimit:{max:10,timeWindow:'10 minutes',keyGenerator:req=>req.user?.id||req.ip}}, schema: { body: { type:'object',additionalProperties:false,required:['productName','objective','platform','audience','language','format'],properties:{campaignId:{type:'string',format:'uuid'},productName:{type:'string',minLength:2,maxLength:120},productDescription:{type:'string',maxLength:2000},objective:{type:'string',minLength:5,maxLength:1000},platform:{type:'string',enum:['telegram','discord','x','reddit','other']},audience:{type:'string',minLength:2,maxLength:300},tone:{type:'string',maxLength:100},language:{type:'string',enum:['English','Indonesian','Bilingual']},format:{type:'string',enum:['educational_post','product_intro','community_announcement','short_thread','partner_pitch']},facts:{type:'array',maxItems:20,items:{type:'string',maxLength:500}}} } } }, async(req,reply)=>{
  if(req.body.campaignId){const found=await pool.query('SELECT id,status,created_by FROM campaigns WHERE id=$1',[req.body.campaignId]);const campaign=found.rows[0];if(!campaign)return reply.code(404).send({error:'Campaign not found'});if(!canEditCampaign(req.user.role,campaign.created_by,req.user.id,campaign.status))return reply.code(403).send({error:'You cannot attach content to this campaign'});}
  try{
    const output=await generateContentDraft(req.body);
    const saved=await pool.query('INSERT INTO content_studio_drafts(campaign_id,created_by,platform,input,output,model) VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6) RETURNING id,campaign_id,platform,output,model,status,created_at',[req.body.campaignId||null,req.user.id,req.body.platform,JSON.stringify(req.body),JSON.stringify(output),output.model]);
    await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'content.draft.generated','content_draft',$2,$3::jsonb)",[req.user.id,saved.rows[0].id,JSON.stringify({platform:req.body.platform,model:output.model})]);return reply.code(201).send(saved.rows[0]);
  }catch(error){if(error.code==='AI_PROVIDER_NOT_CONFIGURED')return reply.code(503).send({error:error.message,code:error.code});if(error.code==='AI_RATE_LIMITED')return reply.code(429).send({error:'AI provider rate limit reached',code:error.code});if(error.code?.startsWith('AI_'))return reply.code(502).send({error:error.message,code:error.code});throw error;}
});
app.get('/api/v1/content/drafts',async req=>{const {rows}=await pool.query("SELECT d.id,d.campaign_id,d.platform,d.output,d.model,d.status,d.created_at,u.email AS created_by_email FROM content_studio_drafts d JOIN admin_users u ON u.id=d.created_by WHERE d.created_by=$1 OR $2 IN ('owner','admin') ORDER BY d.created_at DESC LIMIT 100",[req.user.id,req.user.role]);return{items:rows};});
app.post('/api/v1/content/drafts/:id/apply',async(req,reply)=>{
 const client=await pool.connect();try{await client.query('BEGIN');
 const found=await client.query('SELECT d.id,d.campaign_id,d.output,d.created_by,d.status AS draft_status,c.status AS campaign_status,c.created_by AS campaign_creator FROM content_studio_drafts d LEFT JOIN campaigns c ON c.id=d.campaign_id WHERE d.id=$1 FOR UPDATE OF d',[req.params.id]);const draft=found.rows[0];
 if(!draft){await client.query('ROLLBACK');return reply.code(404).send({error:'Content draft not found'});}
 if(draft.created_by!==req.user.id&&!['owner','admin'].includes(req.user.role)){await client.query('ROLLBACK');return reply.code(403).send({error:'Only the creator or an admin may apply this content'});}
 if(draft.draft_status!=='draft'){await client.query('ROLLBACK');return reply.code(409).send({error:'Only an unapplied draft can be applied'});}
 if(!draft.campaign_id||!canEditCampaign(req.user.role,draft.campaign_creator,req.user.id,draft.campaign_status)){await client.query('ROLLBACK');return reply.code(409).send({error:'Attach this draft to an editable campaign before applying'});}
 const o=draft.output,content=[o.headline,o.body,o.callToAction,(o.hashtags||[]).join(' '),o.disclaimer].filter(Boolean).join('\n\n');
 await client.query('UPDATE campaigns SET content=$1,updated_at=now() WHERE id=$2',[content,draft.campaign_id]);await client.query("UPDATE content_studio_drafts SET status='applied',applied_at=now() WHERE id=$1",[req.params.id]);
 await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'content.draft.applied','campaign',$2,$3::jsonb)",[req.user.id,draft.campaign_id,JSON.stringify({contentDraftId:req.params.id})]);await client.query('COMMIT');return{success:true,campaignId:draft.campaign_id};
 }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}finally{client.release();}
});
app.get('/api/v1/research/communities',async req=>{const {rows}=await pool.query("SELECT id,platform,community_name,source_url,audience_size,topics,language,region,engagement_rate,notes,fit_score,fit_tier,status,created_at FROM research_communities WHERE created_by=$1 OR $2 IN ('owner','admin') ORDER BY fit_score DESC,created_at DESC LIMIT 200",[req.user.id,req.user.role]);return{items:rows};});
app.post('/api/v1/research/communities',{schema:{body:{type:'object',additionalProperties:false,required:['platform','communityName','sourceUrl','topics','language'],properties:{platform:{type:'string',enum:['telegram','discord','x','reddit','other']},communityName:{type:'string',minLength:2,maxLength:160},sourceUrl:{type:'string',minLength:10,maxLength:500},audienceSize:{type:'integer',minimum:0,maximum:100000000},topics:{type:'array',maxItems:30,items:{type:'string',minLength:1,maxLength:80}},language:{type:'string',minLength:2,maxLength:20},region:{type:'string',maxLength:80},engagementRate:{type:'number',minimum:0,maximum:100},notes:{type:'string',maxLength:2000}}}}},async(req,reply)=>{
 if(!validateResearchUrl(req.body.sourceUrl))return reply.code(400).send({error:'Community URL must be HTTPS without embedded credentials'});
 const score=scoreCommunityFit({topics:req.body.topics,audienceSize:req.body.audienceSize,engagementRate:req.body.engagementRate,language:req.body.language});
 const saved=await pool.query("INSERT INTO research_communities(created_by,platform,community_name,source_url,audience_size,topics,language,region,engagement_rate,notes,fit_score,fit_tier) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id,platform,community_name,source_url,audience_size,topics,language,region,engagement_rate,notes,fit_score,fit_tier,status,created_at",[req.user.id,req.body.platform,req.body.communityName,req.body.sourceUrl,req.body.audienceSize??null,req.body.topics,req.body.language,req.body.region||null,req.body.engagementRate??null,req.body.notes||null,score.score,score.tier]);
 await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'research.community.created','research_community',$2,$3::jsonb)",[req.user.id,saved.rows[0].id,JSON.stringify({fitScore:score.score,fitTier:score.tier})]);return reply.code(201).send({...saved.rows[0],score});
});
app.patch('/api/v1/research/communities/:id/status',{schema:{body:{type:'object',additionalProperties:false,required:['status'],properties:{status:{type:'string',enum:['candidate','contacted','partner','rejected']}}}}},async(req,reply)=>{
 const {rows}=await pool.query("UPDATE research_communities SET status=$1,updated_at=now() WHERE id=$2 AND (created_by=$3 OR $4 IN ('owner','admin')) RETURNING id,status",[req.body.status,req.params.id,req.user.id,req.user.role]);if(!rows[0])return reply.code(404).send({error:'Research candidate not found or not accessible'});
 await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'research.community.status_updated','research_community',$2,$3::jsonb)",[req.user.id,req.params.id,JSON.stringify({status:req.body.status})]);return rows[0];
});



app.post('/api/v1/integrations/telegram/events',{schema:{body:{type:'object',additionalProperties:false,required:['eventId','type','campaignId','metricDate','metrics'],properties:{
 eventId:{type:'string',minLength:8,maxLength:128},
 type:{type:'string',enum:['campaign_metric']},campaignId:{type:'string',format:'uuid'},metricDate:{type:'string',minLength:10,maxLength:10},
 metrics:{type:'object',additionalProperties:false,properties:{
  impressions:{type:'integer',minimum:0,maximum:1000000000},clicks:{type:'integer',minimum:0,maximum:1000000000},
  reactions:{type:'integer',minimum:0,maximum:1000000000},comments:{type:'integer',minimum:0,maximum:1000000000},
  leads:{type:'integer',minimum:0,maximum:1000000000},conversions:{type:'integer',minimum:0,maximum:1000000000},
  spend:{type:'number',minimum:0,maximum:1000000000000},revenue:{type:'number',minimum:0,maximum:1000000000000},
  currency:{type:'string',minLength:3,maxLength:3},notes:{type:'string',maxLength:2000}
 }}
}}}},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const secret=process.env.TELEGRAM_BRIDGE_SECRET;
 if(!secret||secret.length<32)return reply.code(503).send({error:'Telegram bridge is not configured'});
 const timestamp=req.headers['x-ioapimarket-timestamp'],signature=req.headers['x-ioapimarket-signature'];
 if(!verifyBridgeSignature({secret,timestamp,signature,payload:req.body}))return reply.code(401).send({error:'Invalid or expired webhook signature'});
 const valid=validateTelegramBridgeEvent(req.body);
 if(!valid.valid)return reply.code(400).send({error:'Invalid Telegram bridge event',field:valid.field});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const inserted=await client.query("INSERT INTO integration_webhook_events(source,event_id,event_type,payload_hash) VALUES('telegram',$1,$2,$3) ON CONFLICT(source,event_id) DO NOTHING RETURNING id",[req.body.eventId,req.body.type,payloadHash(req.body)]);
  if(!inserted.rows[0]){
   const existing=(await client.query("SELECT payload_hash FROM integration_webhook_events WHERE source='telegram' AND event_id=$1",[req.body.eventId])).rows[0];
   await client.query('COMMIT');
   if(existing?.payload_hash!==payloadHash(req.body))return reply.code(409).send({error:'Event ID was already used with a different payload'});
   return {accepted:true,duplicate:true,eventId:req.body.eventId};
  }
  const campaign=(await client.query('SELECT id,created_by FROM campaigns WHERE id=$1',[req.body.campaignId])).rows[0];
  if(!campaign){await client.query('ROLLBACK');return reply.code(404).send({error:'Campaign not found'});}
  const m=req.body.metrics;
  const values=[campaign.id,req.body.metricDate,m.impressions||0,m.clicks||0,m.reactions||0,m.comments||0,m.leads||0,m.conversions||0,m.spend||0,m.revenue||0,m.currency||'USD',m.notes||null,campaign.created_by];
  await client.query("INSERT INTO campaign_metrics(campaign_id,metric_date,source,impressions,clicks,reactions,comments,leads,conversions,spend,revenue,currency,notes,created_by) VALUES($1,$2,'telegram',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT(campaign_id,metric_date,source) DO UPDATE SET impressions=EXCLUDED.impressions,clicks=EXCLUDED.clicks,reactions=EXCLUDED.reactions,comments=EXCLUDED.comments,leads=EXCLUDED.leads,conversions=EXCLUDED.conversions,spend=EXCLUDED.spend,revenue=EXCLUDED.revenue,currency=EXCLUDED.currency,notes=EXCLUDED.notes,updated_at=now()",values);
  await client.query('UPDATE integration_webhook_events SET processed_at=now() WHERE id=$1',[inserted.rows[0].id]);
  await client.query('COMMIT');
  return {accepted:true,duplicate:false,eventId:req.body.eventId};
 }catch(error){await client.query('ROLLBACK').catch(()=>{});req.log.error({err:error},'Telegram bridge event failed');return reply.code(500).send({error:'Webhook processing failed'});}
 finally{client.release();}
});
app.post('/api/v1/integrations/telegram/campaigns/claim',{schema:{body:{type:'object',additionalProperties:false,required:['requestId','workerId'],properties:{requestId:{type:'string',minLength:8,maxLength:120},workerId:{type:'string',minLength:2,maxLength:100},limit:{type:'integer',minimum:1,maximum:20}}}}},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const secret=process.env.TELEGRAM_BRIDGE_SECRET;
 if(!secret||secret.length<32)return reply.code(503).send({error:'Telegram bridge is not configured'});
 const timestamp=req.headers['x-ioapimarket-timestamp'],signature=req.headers['x-ioapimarket-signature'];
 if(!verifyBridgeSignature({secret,timestamp,signature,payload:req.body}))return reply.code(401).send({error:'Invalid or expired webhook signature'});
 const valid=validateClaimRequest(req.body);if(!valid.valid)return reply.code(400).send({error:'Invalid claim request',field:valid.field});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const requestHash=payloadHash(req.body);
  const inserted=await client.query("INSERT INTO integration_webhook_events(source,event_id,event_type,payload_hash) VALUES('telegram',$1,'campaign_claim_request',$2) ON CONFLICT(source,event_id) DO NOTHING RETURNING id",[req.body.requestId,requestHash]);
  if(!inserted.rows[0]){
   const existing=(await client.query("SELECT payload_hash,response FROM integration_webhook_events WHERE source='telegram' AND event_id=$1",[req.body.requestId])).rows[0];
   await client.query('COMMIT');
   if(existing?.payload_hash!==requestHash)return reply.code(409).send({error:'Request ID was already used with a different payload'});
   if(!existing?.response)return reply.code(409).send({error:'Claim request is already being processed; retry with a new request ID'});
   return {...existing.response,items:(existing.response.items||[]).map(item=>({...item,claimToken:deriveClaimToken(secret,req.body.requestId,item.id)})),duplicate:true};
  }
  const selected=await client.query("SELECT c.id,c.title,c.objective,c.content,c.external_channel_id,c.approved_at,p.display_name AS channel_name FROM campaigns c JOIN channel_permissions p ON p.platform='telegram' AND p.external_channel_id=c.external_channel_id WHERE c.status='approved' AND c.platform='telegram' AND c.approved_by IS NOT NULL AND p.permission_status IN ('bot_admin','partner_authorized') AND p.verified_at IS NOT NULL AND (c.dispatch_status='pending' OR (c.dispatch_status='claimed' AND c.dispatch_claimed_at<now()-interval '5 minutes')) ORDER BY c.approved_at,c.created_at LIMIT $1 FOR UPDATE OF c SKIP LOCKED",[req.body.limit||5]);
  const items=[];
  for(const campaign of selected.rows){
   const token=createSessionToken();
   await client.query("UPDATE campaigns SET dispatch_status='claimed',dispatch_claimed_at=now(),dispatch_claimed_by=$2,dispatch_token_hash=$3,updated_at=now() WHERE id=$1",[campaign.id,req.body.workerId,hashToken(token)]);
   items.push({id:campaign.id,title:campaign.title,objective:campaign.objective,content:campaign.content,channelId:campaign.external_channel_id,channelName:campaign.channel_name,leaseSeconds:300});
  }
  const response={items};
  await client.query('UPDATE integration_webhook_events SET response=$1::jsonb,processed_at=now() WHERE id=$2',[JSON.stringify(response),inserted.rows[0].id]);
  await client.query('COMMIT');
  return {...response,items:items.map(item=>({...item,claimToken:deriveClaimToken(secret,req.body.requestId,item.id)}))};
 }catch(error){await client.query('ROLLBACK').catch(()=>{});req.log.error({err:error},'Telegram campaign claim failed');return reply.code(500).send({error:'Campaign claim failed'});}
 finally{client.release();}
});

app.post('/api/v1/integrations/telegram/campaigns/result',{schema:{body:{type:'object',additionalProperties:false,required:['eventId','campaignId','claimToken','outcome'],properties:{
 eventId:{type:'string',minLength:8,maxLength:128},campaignId:{type:'string',format:'uuid'},claimToken:{type:'string',minLength:32,maxLength:256},
 outcome:{type:'string',enum:['published','failed']},externalMessageId:{type:'string',maxLength:128},externalMessageUrl:{type:'string',maxLength:500},error:{type:'string',maxLength:1000}
}}}},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const secret=process.env.TELEGRAM_BRIDGE_SECRET;
 if(!secret||secret.length<32)return reply.code(503).send({error:'Telegram bridge is not configured'});
 const timestamp=req.headers['x-ioapimarket-timestamp'],signature=req.headers['x-ioapimarket-signature'];
 if(!verifyBridgeSignature({secret,timestamp,signature,payload:req.body}))return reply.code(401).send({error:'Invalid or expired webhook signature'});
 const valid=validatePublishResult(req.body);if(!valid.valid)return reply.code(400).send({error:'Invalid publish result',field:valid.field});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const requestHash=payloadHash(req.body);
  const inserted=await client.query("INSERT INTO integration_webhook_events(source,event_id,event_type,payload_hash) VALUES('telegram',$1,'campaign_publish_result',$2) ON CONFLICT(source,event_id) DO NOTHING RETURNING id",[req.body.eventId,requestHash]);
  if(!inserted.rows[0]){
   const existing=(await client.query("SELECT payload_hash FROM integration_webhook_events WHERE source='telegram' AND event_id=$1",[req.body.eventId])).rows[0];
   await client.query('COMMIT');
   if(existing?.payload_hash!==requestHash)return reply.code(409).send({error:'Event ID was already used with a different payload'});
   return {accepted:true,duplicate:true,eventId:req.body.eventId};
  }
  const campaign=(await client.query('SELECT id,created_by FROM campaigns WHERE id=$1 AND dispatch_status=\'claimed\' AND dispatch_token_hash=$2 FOR UPDATE',[req.body.campaignId,valid.claimTokenHash])).rows[0];
  if(!campaign){await client.query('ROLLBACK');return reply.code(409).send({error:'Campaign claim is invalid, expired or already completed'});}
  if(req.body.outcome==='published'){
   await client.query("UPDATE campaigns SET status='published',dispatch_status='published',published_at=now(),external_message_id=$1,external_message_url=$2,publication_error=NULL,dispatch_token_hash=NULL,updated_at=now() WHERE id=$3",[req.body.externalMessageId,req.body.externalMessageUrl||null,campaign.id]);
   await client.query("INSERT INTO approval_events(campaign_id,actor_id,action,note) VALUES($1,NULL,'published','Confirmed by Telegram bot bridge')",[campaign.id]);
  }else{
   await client.query("UPDATE campaigns SET status='failed',dispatch_status='failed',publication_error=$1,dispatch_token_hash=NULL,updated_at=now() WHERE id=$2",[(req.body.error||'Telegram publishing failed').slice(0,1000),campaign.id]);
  }
  await client.query('UPDATE integration_webhook_events SET processed_at=now() WHERE id=$1',[inserted.rows[0].id]);
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES(NULL,$1,'campaign',$2,$3::jsonb)",[req.body.outcome==='published'?'telegram.campaign.published':'telegram.campaign.publish_failed',campaign.id,JSON.stringify({eventId:req.body.eventId,externalMessageId:req.body.externalMessageId||null})]);
  await client.query('COMMIT');
  return {accepted:true,duplicate:false,campaignId:campaign.id,status:req.body.outcome};
 }catch(error){await client.query('ROLLBACK').catch(()=>{});req.log.error({err:error},'Telegram publish result failed');return reply.code(500).send({error:'Publish result processing failed'});}
 finally{client.release();}
});

app.post('/api/v1/campaigns/:id/requeue',async(req,reply)=>{
 if(!['owner','admin'].includes(req.user.role))return reply.code(403).send({error:'Admin role required'});
 const result=await pool.query("UPDATE campaigns c SET status='approved',dispatch_status='pending',dispatch_claimed_at=NULL,dispatch_claimed_by=NULL,dispatch_token_hash=NULL,publication_error=NULL,updated_at=now() WHERE c.id=$1 AND c.status='failed' AND c.platform='telegram' AND c.approved_by IS NOT NULL AND EXISTS(SELECT 1 FROM channel_permissions p WHERE p.platform='telegram' AND p.external_channel_id=c.external_channel_id AND p.permission_status IN ('bot_admin','partner_authorized') AND p.verified_at IS NOT NULL) RETURNING c.id,c.status,c.dispatch_status",[req.params.id]);
 if(!result.rows[0])return reply.code(409).send({error:'Campaign is not eligible for requeue or its channel is no longer authorized'});
 await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'telegram.campaign.requeued','campaign',$2,'{}'::jsonb)",[req.user.id,req.params.id]);
 return result.rows[0];
});
app.get('/api/v1/analytics/summary',async()=>{
 const {rows}=await pool.query("SELECT currency,count(DISTINCT campaign_id)::int AS campaigns,coalesce(sum(impressions),0)::text AS impressions,coalesce(sum(clicks),0)::text AS clicks,coalesce(sum(reactions),0)::text AS reactions,coalesce(sum(comments),0)::text AS comments,coalesce(sum(leads),0)::text AS leads,coalesce(sum(conversions),0)::text AS conversions,coalesce(sum(spend),0)::text AS spend,coalesce(sum(revenue),0)::text AS revenue FROM campaign_metrics WHERE metric_date>=CURRENT_DATE-29 GROUP BY currency ORDER BY currency");
 return {periodDays:30,byCurrency:rows.map(row=>({...row,...calculatePerformance(row)}))};
});
app.get('/api/v1/campaigns/:id/metrics',async(req,reply)=>{
 const found=await pool.query('SELECT id FROM campaigns WHERE id=$1',[req.params.id]);
 if(!found.rows[0])return reply.code(404).send({error:'Campaign not found'});
 const {rows}=await pool.query('SELECT id,campaign_id,metric_date,source,impressions,clicks,reactions,comments,leads,conversions,spend,revenue,currency,notes,created_at,updated_at FROM campaign_metrics WHERE campaign_id=$1 ORDER BY metric_date DESC LIMIT 180',[req.params.id]);
 return {items:rows.map(row=>({...row,...calculatePerformance(row)}))};
});

app.post('/api/v1/campaigns/:id/metrics',{schema:{body:{type:'object',additionalProperties:false,required:['metricDate'],properties:{
 metricDate:{type:'string',pattern:'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'},source:{type:'string',enum:['manual','telegram','discord','x','mcp']},
 impressions:{type:'integer',minimum:0,maximum:1000000000},clicks:{type:'integer',minimum:0,maximum:1000000000},
 reactions:{type:'integer',minimum:0,maximum:1000000000},comments:{type:'integer',minimum:0,maximum:1000000000},
 leads:{type:'integer',minimum:0,maximum:1000000000},conversions:{type:'integer',minimum:0,maximum:1000000000},
 spend:{type:'number',minimum:0,maximum:1000000000000},revenue:{type:'number',minimum:0,maximum:1000000000000},
 currency:{type:'string',pattern:'^[A-Z][A-Z][A-Z]$'},notes:{type:'string',maxLength:2000}
}}}},async(req,reply)=>{
 const campaign=(await pool.query('SELECT id,created_by FROM campaigns WHERE id=$1',[req.params.id])).rows[0];
 if(!campaign)return reply.code(404).send({error:'Campaign not found'});
 if(campaign.created_by!==req.user.id&&!['owner','admin'].includes(req.user.role))return reply.code(403).send({error:'Only the campaign creator or an admin can record metrics'});
 const input={...req.body},check=validateMetricInput(input);
 if(!check.valid)return reply.code(400).send({error:'Invalid metric values',field:check.field});
 const values=[req.params.id,input.metricDate,input.source||'manual',input.impressions||0,input.clicks||0,input.reactions||0,input.comments||0,input.leads||0,input.conversions||0,input.spend||0,input.revenue||0,input.currency||'USD',input.notes||null,req.user.id];
 const sql="INSERT INTO campaign_metrics(campaign_id,metric_date,source,impressions,clicks,reactions,comments,leads,conversions,spend,revenue,currency,notes,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT(campaign_id,metric_date,source) DO UPDATE SET impressions=EXCLUDED.impressions,clicks=EXCLUDED.clicks,reactions=EXCLUDED.reactions,comments=EXCLUDED.comments,leads=EXCLUDED.leads,conversions=EXCLUDED.conversions,spend=EXCLUDED.spend,revenue=EXCLUDED.revenue,currency=EXCLUDED.currency,notes=EXCLUDED.notes,updated_at=now() RETURNING id,campaign_id,metric_date,source,impressions,clicks,reactions,comments,leads,conversions,spend,revenue,currency,notes,created_at,updated_at";
 const saved=await pool.query(sql,values);
 await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'campaign.metrics.upserted','campaign_metric',$2,$3::jsonb)",[req.user.id,saved.rows[0].id,JSON.stringify({campaignId:req.params.id,date:input.metricDate,source:input.source||'manual'})]);
 return reply.code(201).send({...saved.rows[0],...calculatePerformance(saved.rows[0])});
});
app.get('/api/v1/campaigns', async (req, reply) => {
  const status = req.query.status;
  const allowed = ['draft','pending_approval','approved','scheduled','published','rejected','failed'];
  if (status && !allowed.includes(status)) return reply.code(400).send({ error: 'Invalid campaign status' });
  const values = [];
  let sql = 'SELECT c.id,c.title,c.objective,c.platform,c.external_channel_id,c.channel,c.status,c.content,c.created_by,c.approved_by,c.approved_at,c.created_at,c.updated_at,u.email AS created_by_email FROM campaigns c LEFT JOIN admin_users u ON u.id=c.created_by';
  if (status) { values.push(status); sql += ' WHERE c.status=$1'; }
  sql += ' ORDER BY c.created_at DESC LIMIT 100';
  const { rows } = await pool.query(sql, values);
  return { items: rows };
});

app.get('/api/v1/campaigns/:id', async (req, reply) => {
  const { rows } = await pool.query('SELECT c.*,u.email AS created_by_email FROM campaigns c LEFT JOIN admin_users u ON u.id=c.created_by WHERE c.id=$1', [req.params.id]);
  if (!rows[0]) return reply.code(404).send({ error: 'Campaign not found' });
  return rows[0];
});

app.post('/api/v1/campaigns', { schema: { body: {
  type: 'object', additionalProperties: false, required: ['title','platform','externalChannelId','content'],
  properties: {
    title: { type: 'string', minLength: 3, maxLength: 160 },
    objective: { type: 'string', maxLength: 1000 },
    platform: { type: 'string', enum: ['telegram','discord','x','reddit','other'] },
    externalChannelId: { type: 'string', minLength: 1, maxLength: 180 },
    content: { type: 'string', minLength: 1, maxLength: 12000 }
  }
}}}, async (req, reply) => {
  const { title, objective, platform, externalChannelId, content } = req.body;
  const { rows } = await pool.query(
    "INSERT INTO campaigns(title,objective,platform,external_channel_id,channel,content,created_by,status) VALUES($1,$2,$3,$4,$4,$5,$6,'draft') RETURNING id,title,objective,platform,external_channel_id,channel,content,status,created_by,created_at",
    [title, objective || null, platform, externalChannelId, content, req.user.id]
  );
  await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'campaign.created','campaign',$2,$3::jsonb)",
    [req.user.id, rows[0].id, JSON.stringify({ platform, externalChannelId })]);
  return reply.code(201).send(rows[0]);
});

app.patch('/api/v1/campaigns/:id', { schema: { body: {
  type: 'object', additionalProperties: false,
  properties: {
    title: { type: 'string', minLength: 3, maxLength: 160 },
    objective: { type: 'string', maxLength: 1000 },
    platform: { type: 'string', enum: ['telegram','discord','x','reddit','other'] },
    externalChannelId: { type: 'string', minLength: 1, maxLength: 180 },
    content: { type: 'string', minLength: 1, maxLength: 12000 }
  }
}}}, async (req, reply) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query('SELECT id,status,created_by FROM campaigns WHERE id=$1 FOR UPDATE', [req.params.id]);
    const campaign = found.rows[0];
    if (!campaign) { await client.query('ROLLBACK'); return reply.code(404).send({ error: 'Campaign not found' }); }
    if (!canEditCampaign(req.user.role, campaign.created_by, req.user.id, campaign.status)) {
      await client.query('ROLLBACK');
      return reply.code(403).send({ error: 'Only the creator or an admin may edit a draft or rejected campaign' });
    }
    const body = req.body;
    const updated = await client.query(
      'UPDATE campaigns SET title=COALESCE($2,title),objective=COALESCE($3,objective),platform=COALESCE($4,platform),external_channel_id=COALESCE($5,external_channel_id),channel=COALESCE($5,channel),content=COALESCE($6,content),updated_at=now() WHERE id=$1 RETURNING id,title,objective,platform,external_channel_id,content,status,updated_at',
      [req.params.id, body.title ?? null, body.objective ?? null, body.platform ?? null, body.externalChannelId ?? null, body.content ?? null]
    );
    await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'campaign.updated','campaign',$2,'{}'::jsonb)", [req.user.id, req.params.id]);
    await client.query('COMMIT');
    return updated.rows[0];
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
});

app.post('/api/v1/campaigns/:id/submit', async (req, reply) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query(
      'SELECT c.id,c.status,c.platform,c.external_channel_id,c.created_by,cp.permission_status,cp.verified_at FROM campaigns c LEFT JOIN channel_permissions cp ON cp.platform=c.platform AND cp.external_channel_id=c.external_channel_id WHERE c.id=$1 FOR UPDATE OF c',
      [req.params.id]
    );
    const campaign = found.rows[0];
    if (!campaign) { await client.query('ROLLBACK'); return reply.code(404).send({ error: 'Campaign not found' }); }
    if (campaign.created_by !== req.user.id && !['owner','admin'].includes(req.user.role)) { await client.query('ROLLBACK'); return reply.code(403).send({ error: 'Only the campaign creator or an admin may submit it' }); }
    if (!canSubmitCampaign(campaign.status, campaign.permission_status, campaign.verified_at)) {
      await client.query('ROLLBACK');
      return reply.code(409).send({ error: 'Campaign must be a draft and its channel must be admin-confirmed as authorized before review' });
    }
    const updated = await client.query("UPDATE campaigns SET status='pending_approval',updated_at=now() WHERE id=$1 RETURNING id,status,updated_at", [req.params.id]);
    await client.query("INSERT INTO approval_events(campaign_id,actor_id,action) VALUES($1,$2,'submitted')", [req.params.id, req.user.id]);
    await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'campaign.submitted','campaign',$2,'{}'::jsonb)", [req.user.id, req.params.id]);
    await client.query('COMMIT');
    return updated.rows[0];
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
});

app.post('/api/v1/campaigns/:id/review', { schema: { body: {
  type: 'object', additionalProperties: false, required: ['decision'],
  properties: { decision: { type: 'string', enum: ['approved','rejected'] }, note: { type: 'string', maxLength: 1000 } }
}}}, async (req, reply) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query('SELECT id,status,created_by FROM campaigns WHERE id=$1 FOR UPDATE', [req.params.id]);
    const campaign = found.rows[0];
    if (!campaign) { await client.query('ROLLBACK'); return reply.code(404).send({ error: 'Campaign not found' }); }
    if (!canReviewCampaign(req.user.role, campaign.created_by, req.user.id, campaign.status)) {
      await client.query('ROLLBACK');
      return reply.code(409).send({ error: 'Campaign cannot be reviewed by this user in its current state' });
    }
    const nextStatus = req.body.decision;
    const updated = await client.query("UPDATE campaigns SET status=$1,approved_by=$2,approved_at=CASE WHEN $4 THEN now() ELSE NULL END,updated_at=now() WHERE id=$3 RETURNING id,status,approved_by,approved_at,updated_at",
      [nextStatus, req.user.id, req.params.id, nextStatus === 'approved']);
    await client.query('INSERT INTO approval_events(campaign_id,actor_id,action,note) VALUES($1,$2,$3,$4)',
      [req.params.id, req.user.id, nextStatus, req.body.note || null]);
    await client.query('INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,$2,$3,$4,$5::jsonb)',
      [req.user.id, 'campaign.' + nextStatus, 'campaign', req.params.id, JSON.stringify({ note: req.body.note || null })]);
    await client.query('COMMIT');
    return updated.rows[0];
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
});

app.get('/api/v1/marketing/channels', async () => {
  const { rows } = await pool.query('SELECT id,platform,external_channel_id,display_name,permission_status,verified_at,verification_method,updated_at FROM channel_permissions ORDER BY platform,display_name');
  return { items: rows };
});

app.post('/api/v1/marketing/channels', { schema: { body: {
  type: 'object', additionalProperties: false, required: ['platform','externalChannelId','displayName','permissionStatus','confirmed'],
  properties: {
    platform: { type: 'string', enum: ['telegram','discord','x','reddit','other'] },
    externalChannelId: { type: 'string', minLength: 1, maxLength: 180 },
    displayName: { type: 'string', minLength: 1, maxLength: 160 },
    permissionStatus: { type: 'string', enum: ['unknown','bot_admin','partner_authorized','not_authorized'] },
    confirmed: { type: 'boolean' }
  }
}}}, async (req, reply) => {
  const authorized = ['bot_admin','partner_authorized'].includes(req.body.permissionStatus);
  if (authorized && req.body.confirmed !== true) return reply.code(400).send({ error: 'Explicit admin confirmation is required for an authorized channel' });
  const verifiedAt = authorized && req.body.confirmed ? new Date().toISOString() : null;
  const method = verifiedAt ? 'admin_attestation' : null;
  const { rows } = await pool.query(
    'INSERT INTO channel_permissions(platform,external_channel_id,display_name,permission_status,verified_at,verification_method) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(platform,external_channel_id) DO UPDATE SET display_name=EXCLUDED.display_name,permission_status=EXCLUDED.permission_status,verified_at=EXCLUDED.verified_at,verification_method=EXCLUDED.verification_method,updated_at=now() RETURNING id,platform,external_channel_id,display_name,permission_status,verified_at,verification_method',
    [req.body.platform, req.body.externalChannelId, req.body.displayName, req.body.permissionStatus, verifiedAt, method]
  );
  await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'marketing.channel.permission_updated','channel',$2,$3::jsonb)",
    [req.user.id, rows[0].id, JSON.stringify({ platform: req.body.platform, permissionStatus: req.body.permissionStatus, verificationMethod: method })]);
  return reply.code(200).send(rows[0]);
});

app.get('/api/v1/mcp/connections', async () => ({ items: runtime.listConnections() }));

app.post('/api/v1/mcp/connections', { schema: { body: {
  type:'object', additionalProperties:false, required:['name','transport','endpoint'],
  properties:{ name:{type:'string',minLength:2,maxLength:80}, transport:{type:'string',enum:['streamable-http']}, endpoint:{type:'string',minLength:8,maxLength:500}, secretEnv:{type:'string',pattern:'^MCP_SECRET_[A-Z0-9_]{1,64}$'} }
}}}, async (req, reply) => {
  const { name, transport, endpoint, secretEnv } = req.body;
  const policy = validateRemoteEndpoint(endpoint, process.env.MCP_ALLOWED_HOSTS || '');
  if (!policy.ok) return reply.code(400).send({ error: policy.error });
  if (secretEnv && (!validateSecretEnvName(secretEnv) || !process.env[secretEnv])) return reply.code(400).send({ error: 'Secret reference must name a configured MCP_SECRET_* environment variable' });
  const id = randomUUID(), createdAt = new Date().toISOString();
  if (pool) {
    await pool.query('INSERT INTO mcp_connections (id,name,transport,endpoint,secret_ref,enabled,status) VALUES ($1,$2,$3,$4,$5,false,$6)', [id,name,transport,endpoint,secretEnv || null,'registered']);
  }
  const item = runtime.register({ id,name,transport,endpoint,secretEnv:secretEnv || null,createdAt,status:'registered',enabled:false });
  return reply.code(201).send(item);
});
app.post('/api/v1/mcp/connections/:id/connect', async (req, reply) => {
  try {
    const result = await runtime.connect(req.params.id);
    if (pool) await pool.query('UPDATE mcp_connections SET status=$1, enabled=true, updated_at=now() WHERE id=$2', ['connected',req.params.id]);
    return result;
  } catch (error) {
    req.log.warn({ err:error }, 'MCP connect failed');
    if (pool) await pool.query('UPDATE mcp_connections SET status=$1, enabled=false, updated_at=now() WHERE id=$2', ['error',req.params.id]).catch(()=>{});
    return reply.code(502).send({ error:'MCP connection failed', detail:'Remote MCP server unavailable or rejected initialization' });
  }
});
app.post('/api/v1/mcp/connections/:id/disconnect', async (req, reply) => {
  const ok = await runtime.disconnect(req.params.id);
  if (!ok) return reply.code(404).send({ error:'MCP connection not found' });
  if (pool) await pool.query('UPDATE mcp_connections SET status=$1, enabled=false, updated_at=now() WHERE id=$2', ['disconnected',req.params.id]);
  return { success:true };
});
app.get('/api/v1/mcp/connections/:id/tools', async (req, reply) => {
  const tools = runtime.getTools(req.params.id);
  if (!tools) return reply.code(404).send({ error:'MCP connection not found' });
  return { items:tools };
});

app.get('/api/v1/mcp/connections/:id/permissions', async (req, reply) => {
  if (!pool) return reply.code(503).send({ error: 'Database is required for tool permissions' });
  const { rows } = await pool.query('SELECT tool_name,permission,requires_approval FROM mcp_tool_permissions WHERE connection_id=$1 ORDER BY tool_name', [req.params.id]);
  return { items: rows };
});
app.put('/api/v1/mcp/connections/:id/permissions/:toolName', { schema: { body: {
  type:'object', additionalProperties:false, required:['permission'],
  properties:{ permission:{type:'string',enum:PERMISSIONS}, requiresApproval:{type:'boolean'} }
}}}, async (req, reply) => {
  if (!pool) return reply.code(503).send({ error: 'Database is required for tool permissions' });
  const known = runtime.getTools(req.params.id);
  if (!known) return reply.code(404).send({ error: 'MCP connection not found' });
  if (!known.some(t => t.name === req.params.toolName)) return reply.code(404).send({ error: 'Tool not discovered on this connection' });
  const permission = req.body.permission;
  const requires = permission === 'publish' || permission === 'admin' ? true : (req.body.requiresApproval ?? true);
  const { rows } = await pool.query(`INSERT INTO mcp_tool_permissions(connection_id,tool_name,permission,requires_approval)
    VALUES($1,$2,$3,$4) ON CONFLICT(connection_id,tool_name) DO UPDATE SET permission=EXCLUDED.permission,requires_approval=EXCLUDED.requires_approval
    RETURNING tool_name,permission,requires_approval`, [req.params.id,req.params.toolName,permission,requires]);
  await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'mcp.permission.updated','mcp_tool',$2,$3::jsonb)", [req.user.id,req.params.toolName,JSON.stringify({connectionId:req.params.id,permission,requiresApproval:requires})]);
  return rows[0];
});
app.post('/api/v1/mcp/connections/:id/tools/:toolName/call', { schema:{ body:{type:'object',additionalProperties:false,properties:{arguments:{type:'object',default:{}}}} } }, async (req, reply) => {
  if (!pool) return reply.code(503).send({error:'Database is required for controlled tool execution'});
  const args = req.body?.arguments ?? {};
  const valid = validateToolRequest(req.params.toolName,args);
  if (!valid.ok) return reply.code(400).send({error:valid.error});
  const discovered = runtime.getTools(req.params.id);
  if (!discovered) return reply.code(404).send({error:'MCP connection not found'});
  if (!discovered.some(t=>t.name===req.params.toolName)) return reply.code(404).send({error:'Tool not discovered'});
  const {rows} = await pool.query('SELECT permission,requires_approval FROM mcp_tool_permissions WHERE connection_id=$1 AND tool_name=$2',[req.params.id,req.params.toolName]);
  if (!rows[0]) return reply.code(403).send({error:'Tool denied: no permission configured'});
  const {permission,requires_approval:configuredApproval}=rows[0];
  if (!canRequestTool(req.user.role,permission)) return reply.code(403).send({error:'Insufficient role for this tool permission'});
  if (requiresHumanApproval(permission,configuredApproval)) {
    const created=await pool.query(`INSERT INTO mcp_tool_approvals(connection_id,tool_name,arguments,permission,requested_by)
      VALUES($1,$2,$3::jsonb,$4,$5) RETURNING id,status,created_at`,[req.params.id,req.params.toolName,JSON.stringify(args),permission,req.user.id]);
    await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'mcp.tool.approval_requested','mcp_tool_approval',$2,$3::jsonb)",[req.user.id,created.rows[0].id,JSON.stringify({connectionId:req.params.id,toolName:req.params.toolName,permission})]);
    return reply.code(202).send({approval:created.rows[0],message:'Execution is blocked until an admin approves it'});
  }
  try {
    const result=await runtime.callTool(req.params.id,req.params.toolName,args);
    await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'mcp.tool.executed','mcp_tool',$2,$3::jsonb)",[req.user.id,req.params.toolName,JSON.stringify({connectionId:req.params.id,permission})]);
    return {result};
  } catch (error) {
    req.log.warn({err:error},'MCP tool call failed');
    return reply.code(502).send({error:'MCP tool execution failed'});
  }
});
app.get('/api/v1/mcp/approvals', async (req,reply) => {
  if (!pool) return reply.code(503).send({error:'Database is required'});
  const status=req.query.status || 'pending';
  if (!['pending','approved','rejected','executing','executed','failed'].includes(status)) return reply.code(400).send({error:'Invalid status'});
  const {rows}=await pool.query(`SELECT a.id,a.connection_id,a.tool_name,a.arguments,a.permission,a.status,a.requested_by,u.email AS requester_email,a.created_at,a.reviewed_by,a.reviewed_at,a.review_note
    FROM mcp_tool_approvals a JOIN admin_users u ON u.id=a.requested_by WHERE a.status=$1 ORDER BY a.created_at DESC LIMIT 100`,[status]);
  return {items:rows};
});
app.post('/api/v1/mcp/approvals/:id/review', {schema:{body:{type:'object',additionalProperties:false,required:['decision'],properties:{decision:{type:'string',enum:['approved','rejected']},note:{type:'string',maxLength:1000}}}}}, async(req,reply)=>{
  if(!pool)return reply.code(503).send({error:'Database is required'});
  if(req.user.id=== (await pool.query('SELECT requested_by FROM mcp_tool_approvals WHERE id=$1',[req.params.id])).rows[0]?.requested_by) return reply.code(403).send({error:'Requester cannot review their own tool request'});
  const {rows}=await pool.query(`UPDATE mcp_tool_approvals SET status=$1,reviewed_by=$2,review_note=$3,reviewed_at=now()
    WHERE id=$4 AND status='pending' RETURNING id,status,reviewed_at`,[req.body.decision,req.user.id,req.body.note||null,req.params.id]);
  if(!rows[0])return reply.code(409).send({error:'Approval not found or already reviewed'});
  await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,$2,'mcp_tool_approval',$3,$4::jsonb)",[req.user.id,'mcp.tool.'+req.body.decision,req.params.id,JSON.stringify({note:req.body.note||null})]);
  return rows[0];
});
app.post('/api/v1/mcp/approvals/:id/execute', async(req,reply)=>{
  if(!pool)return reply.code(503).send({error:'Database is required'});
  const claimed=await pool.query(`UPDATE mcp_tool_approvals SET status='executing'
    WHERE id=$1 AND status='approved' AND reviewed_by IS NOT NULL AND reviewed_by<>$2 AND EXISTS (SELECT 1 FROM mcp_tool_permissions p WHERE p.connection_id=mcp_tool_approvals.connection_id AND p.tool_name=mcp_tool_approvals.tool_name AND p.permission=mcp_tool_approvals.permission) RETURNING connection_id,tool_name,arguments,permission,requested_by`,[req.params.id,req.user.id]);
  if(!claimed.rows[0])return reply.code(409).send({error:'Only an approved, unexecuted request can run'});
  const job=claimed.rows[0];
  try {
    const result=await runtime.callTool(job.connection_id,job.tool_name,job.arguments);
    const serializedResult=JSON.stringify(result ?? null); const safeResult=serializedResult.length<=32000?serializedResult:JSON.stringify({truncated:true,preview:serializedResult.slice(0,30000)});
    await pool.query("UPDATE mcp_tool_approvals SET status='executed',result=$1::jsonb,executed_at=now() WHERE id=$2",[safeResult,req.params.id]);
    await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'mcp.tool.approval_executed','mcp_tool_approval',$2,$3::jsonb)",[req.user.id,req.params.id,JSON.stringify({connectionId:job.connection_id,toolName:job.tool_name})]);
    return {id:req.params.id,status:'executed',result};
  } catch(error) {
    await pool.query("UPDATE mcp_tool_approvals SET status='failed',error_code='TOOL_EXECUTION_FAILED',executed_at=now() WHERE id=$1",[req.params.id]);
    req.log.warn({err:error},'Approved MCP tool execution failed');
    return reply.code(502).send({id:req.params.id,status:'failed',error:'Approved tool execution failed'});
  }
});

app.delete('/api/v1/mcp/connections/:id', async (req, reply) => {
  const exists = runtime.listConnections().some(x=>x.id===req.params.id);
  if (!exists) return reply.code(404).send({ error:'MCP connection not found' });
  await runtime.disconnect(req.params.id);
  if (pool) await pool.query('DELETE FROM mcp_connections WHERE id=$1',[req.params.id]);
  return { success:true };
});

app.put('/api/v1/owner/profile',{schema:{body:{type:'object',additionalProperties:false,required:['legalName','email','companyName','nib','npwpCompany','ahuRegistrationNumber','registeredAddress'],properties:{legalName:{type:'string',minLength:2,maxLength:200},email:{type:'string',format:'email',maxLength:254},companyName:{type:'string',minLength:3,maxLength:200},nib:{type:'string',minLength:5,maxLength:40},npwpCompany:{type:'string',minLength:8,maxLength:40},ahuRegistrationNumber:{type:'string',minLength:3,maxLength:100},registeredAddress:{type:'string',minLength:10,maxLength:500}}}}},async(req,reply)=>{
 if(req.user.role!=='owner')return reply.code(403).send({error:'Owner role required'});
 const {rows}=await pool.query("INSERT INTO marketplace_owner_profiles(owner_user_id,legal_name,email,entity_type,company_name,nib,npwp_company,ahu_registration_number,registered_address) VALUES($1,$2,lower($3),'perseroan_perorangan',$4,$5,$6,$7,$8) ON CONFLICT(owner_user_id) DO UPDATE SET legal_name=EXCLUDED.legal_name,email=EXCLUDED.email,entity_type='perseroan_perorangan',company_name=EXCLUDED.company_name,nib=EXCLUDED.nib,npwp_company=EXCLUDED.npwp_company,ahu_registration_number=EXCLUDED.ahu_registration_number,registered_address=EXCLUDED.registered_address,merchant_verification_status='pending',payout_kyc_status='pending',updated_at=now() RETURNING owner_user_id,legal_name,email,entity_type,company_name,nib,npwp_company,ahu_registration_number,registered_address,payout_kyc_status,merchant_verification_status,created_at,updated_at",[req.user.id,req.body.legalName.trim(),req.body.email,req.body.companyName.trim(),req.body.nib.trim(),req.body.npwpCompany.trim(),req.body.ahuRegistrationNumber.trim(),req.body.registeredAddress.trim()]);
 return rows[0];
});
app.post('/api/v1/owner/payout-destinations',{schema:{body:{type:'object',additionalProperties:false,required:['provider'],properties:{provider:{type:'string',enum:['bank_transfer','payoneer_business','paypal_business','usdt_trc20','usdt_bep20','usdc_solana']},bankCode:{type:'string',pattern:'^[A-Z0-9_-]{2,32}$'},accountName:{type:'string',minLength:2,maxLength:160},accountNumber:{type:'string',pattern:'^[0-9]{6,30}$'},payoutIdentifier:{type:'string',minLength:3,maxLength:254}}}}},async(req,reply)=>{
 if(req.user.role!=='owner')return reply.code(403).send({error:'Owner role required'});
 if(req.body.provider==='payoneer_business'&&process.env.PAYONEER_OUTGOING_PAYOUT_ENABLED!=='true')return reply.code(503).send({error:'Payoneer payout destination is disabled until Mass Payout program access is confirmed'});
 const profile=(await pool.query("SELECT legal_name,company_name,payout_kyc_status,merchant_verification_status FROM marketplace_owner_profiles WHERE owner_user_id=$1",[req.user.id])).rows[0];
 if(!profile)return reply.code(409).send({error:'Complete owner payout profile first'});
 if(profile.payout_kyc_status!=='verified'||profile.merchant_verification_status!=='verified')return reply.code(409).send({error:'PT Perorangan merchant identity must be verified before adding a payout destination'});
 const provider=req.body.provider;
 let destinationKind='bank',currency='IDR',asset=null,network=null,bankCode=null,accountName=null,last4=null,encryptedBank=null,encryptedIdentifier=null,identifierFingerprint=null,identifierMasked=null,accountFingerprint=null;
 if(provider==='bank_transfer'){
  if(!req.body.bankCode||!req.body.accountName||!req.body.accountNumber)return reply.code(400).send({error:'Bank code, account name and account number are required for bank payout rails'});
  if(profile.company_name.trim().toLowerCase()!==req.body.accountName.trim().toLowerCase())return reply.code(400).send({error:'Bank account holder name must match verified owner legal name'});
  try{encryptedBank=encryptBankAccount(req.body.accountNumber);}catch(error){return reply.code(400).send({error:'Invalid bank payout destination'});}
  accountFingerprint=bankAccountFingerprint(req.body.accountNumber);
  bankCode=req.body.bankCode;accountName=req.body.accountName.trim();last4=req.body.accountNumber.slice(-4);
 }else{
  const value=req.body.payoutIdentifier;
  if(typeof value!=='string'||value.trim()!==value)return reply.code(400).send({error:'A valid payout identifier is required'});
  destinationKind=provider==='paypal_business'?'paypal':provider==='payoneer_business'?'payoneer':'crypto';
  currency='USD';
  if(provider==='paypal_business'){
   if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))return reply.code(400).send({error:'PayPal Business payout identifier must be a valid email address'});
   identifierMasked=value.replace(/^([^@]{1,2})[^@]*(@.*)$/,'$1***$2');
  }else if(provider==='payoneer_business'){
   if(!/^[A-Za-z0-9_-]{3,80}$/.test(value))return reply.code(400).send({error:'Payoneer requires a registered Mass Payout payee ID'});
   identifierMasked=value.slice(0,3)+'…'+value.slice(-3);
  }else if(provider==='usdt_trc20'){
   if(!/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(value))return reply.code(400).send({error:'USDT TRC-20 requires a valid TRON mainnet address'});
   asset='USDT';network='TRC20';identifierMasked=value.slice(0,6)+'…'+value.slice(-4);
  }else if(provider==='usdt_bep20'){
   if(!/^0x[0-9a-fA-F]{40}$/.test(value))return reply.code(400).send({error:'USDT BEP-20 requires a valid EVM address'});
   asset='USDT';network='BEP20';identifierMasked=value.slice(0,6)+'…'+value.slice(-4);
  }else if(provider==='usdc_solana'){
   if(!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value))return reply.code(400).send({error:'USDC Solana requires a valid Solana address'});
   asset='USDC';network='SOLANA';identifierMasked=value.slice(0,6)+'…'+value.slice(-4);
  }
  try{encryptedIdentifier=encryptPayoutIdentifier(value);identifierFingerprint=payoutIdentifierFingerprint(value,{caseSensitive:provider==='usdt_trc20'||provider==='usdc_solana'||provider==='payoneer_business'});}catch(error){return reply.code(400).send({error:'Invalid payout identifier'});}
  accountFingerprint=identifierFingerprint;
 }
 const {rows}=await pool.query("INSERT INTO marketplace_payout_destinations(beneficiary_type,beneficiary_id,provider,bank_code,account_name,account_last4,account_number_ciphertext,account_fingerprint,destination_kind,payout_currency,payout_asset,payout_network,payout_identifier_ciphertext,payout_identifier_fingerprint,payout_identifier_masked,status) VALUES('owner',$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'pending') ON CONFLICT DO NOTHING RETURNING id,provider,destination_kind,payout_currency,payout_asset,payout_network,payout_identifier_masked,bank_code,account_name,account_last4,status,created_at",[req.user.id,provider,bankCode,accountName,last4,encryptedBank,accountFingerprint,destinationKind,currency,asset,network,encryptedIdentifier,identifierFingerprint,identifierMasked]);
 if(!rows[0])return reply.code(409).send({error:'Payout destination already exists or could not be registered'});
 return reply.code(201).send(rows[0]);
});
app.post('/api/v1/owner/payout-destinations/:id/ownership-challenge',{config:{rateLimit:{max:10,timeWindow:'15 minutes'}}},async(req,reply)=>{
 if(req.user.role!=='owner')return reply.code(403).send({error:'Owner role required'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const destination=(await client.query("SELECT id,provider,payout_network,payout_identifier_ciphertext,status,destination_kind FROM marketplace_payout_destinations WHERE id=$1 AND beneficiary_type='owner' AND beneficiary_id=$2 FOR UPDATE",[req.params.id,req.user.id])).rows[0];
  if(!destination||destination.destination_kind!=='crypto'||destination.status!=='pending'){await client.query('ROLLBACK');return reply.code(404).send({error:'Pending crypto payout destination not found'});}
  const address=decryptPayoutIdentifier(destination.payout_identifier_ciphertext);
  const nonce=randomSecret(32),expiresAt=new Date(Date.now()+10*60*1000).toISOString();
  const message=['IO API Market payout address ownership verification','Owner: '+req.user.id,'Destination: '+destination.id,'Provider: '+destination.provider,'Network: '+destination.payout_network,'Address: '+address,'Challenge: '+nonce,'Expires: '+expiresAt].join('\n');
  await client.query("UPDATE marketplace_payout_destinations SET ownership_challenge_hash=$1,ownership_challenge_expires_at=$2 WHERE id=$3",[sha256(message),expiresAt,destination.id]);
  await client.query('COMMIT');
  reply.header('Cache-Control','no-store, private');
  return {message,expiresAt,network:destination.payout_network,provider:destination.provider};
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
});
app.post('/api/v1/owner/payout-destinations/:id/verify-signature',{config:{rateLimit:{max:10,timeWindow:'15 minutes'}},schema:{body:{type:'object',additionalProperties:false,required:['message','signature'],properties:{message:{type:'string',minLength:40,maxLength:1200},signature:{type:'string',minLength:80,maxLength:300}}}}},async(req,reply)=>{
 if(req.user.role!=='owner')return reply.code(403).send({error:'Owner role required'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const destination=(await client.query("SELECT id,provider,payout_identifier_ciphertext,ownership_challenge_hash,ownership_challenge_expires_at,status,destination_kind FROM marketplace_payout_destinations WHERE id=$1 AND beneficiary_type='owner' AND beneficiary_id=$2 FOR UPDATE",[req.params.id,req.user.id])).rows[0];
  if(!destination||destination.destination_kind!=='crypto'||destination.status!=='pending'||!destination.ownership_challenge_hash||!destination.ownership_challenge_expires_at||new Date(destination.ownership_challenge_expires_at).getTime()<=Date.now()){
   await client.query('ROLLBACK');return reply.code(409).send({error:'Ownership challenge is missing or expired; generate a new challenge'});
  }
  if(!safeEqualText(sha256(req.body.message),destination.ownership_challenge_hash)){
   await client.query('ROLLBACK');return reply.code(400).send({error:'Signed message does not match the active ownership challenge'});
  }
  const address=decryptPayoutIdentifier(destination.payout_identifier_ciphertext);
  if(!verifyOwnerPayoutWalletSignature({provider:destination.provider,address,message:req.body.message,signature:req.body.signature})){
   await client.query('ROLLBACK');return reply.code(400).send({error:'Wallet signature does not prove control of this exact payout address'});
  }
  await client.query("UPDATE marketplace_payout_destinations SET ownership_proof_method='wallet_signature',ownership_proof_verified_at=now(),ownership_verified_by=$1,ownership_challenge_hash=NULL,ownership_challenge_expires_at=NULL WHERE id=$2",[req.user.id,destination.id]);
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.payout_wallet_ownership_proved','payout_destination',$2,$3::jsonb)",[req.user.id,destination.id,JSON.stringify({provider:destination.provider,method:'wallet_signature'})]);
  await client.query('COMMIT');
  return {id:destination.id,ownershipProof:'verified',destinationStatus:'pending',nextStep:'Independent admin review'};
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
});
app.get('/api/v1/owner/finance',async(req,reply)=>{
 if(req.user.role!=='owner')return reply.code(403).send({error:'Owner role required'});
 const profile=(await pool.query("SELECT legal_name,email,entity_type,company_name,nib,npwp_company,ahu_registration_number,registered_address,payout_kyc_status,merchant_verification_status FROM marketplace_owner_profiles WHERE owner_user_id=$1",[req.user.id])).rows[0]||null;
 const balance=await getBillingBalance(pool,{type:'owner_payable',ownerRef:req.user.id,currency:'IDR'});
 const currencyRows=(await pool.query("SELECT DISTINCT currency FROM marketplace_billing_accounts WHERE account_type='owner_payable' AND owner_ref=$1 ORDER BY currency",[req.user.id])).rows;
 const balances={};for(const item of currencyRows)balances[item.currency]=await getBillingBalance(pool,{type:'owner_payable',ownerRef:req.user.id,currency:item.currency});
 if(!Object.hasOwn(balances,'IDR'))balances.IDR=balance;
 const destinations=(await pool.query("SELECT id,provider,destination_kind,payout_currency,payout_asset,payout_network,payout_identifier_masked,ownership_proof_method,ownership_proof_verified_at,bank_code,account_name,account_last4,status,is_default,created_at FROM marketplace_payout_destinations WHERE beneficiary_type='owner' AND beneficiary_id=$1 ORDER BY created_at DESC",[req.user.id])).rows;
 const payouts=(await pool.query("SELECT p.id,p.amount_minor,p.currency,p.payout_asset,p.payout_network,p.payout_amount_units,p.payout_transaction_hash,p.status,p.provider_reference,p.requested_at,p.processed_at,p.failure_code,d.provider AS payout_provider FROM marketplace_payout_requests p JOIN marketplace_payout_destinations d ON d.id=p.destination_id WHERE p.beneficiary_type='owner' AND p.beneficiary_id=$1 ORDER BY p.requested_at DESC LIMIT 50",[req.user.id])).rows;
 const settlementAccounts=(await pool.query("SELECT id,provider,payout_method,account_label,settlement_currency,eligibility_status,verification_status,verified_at FROM marketplace_owner_settlement_accounts WHERE owner_user_id=$1 ORDER BY created_at DESC",[req.user.id])).rows;
 const settlements=(await pool.query("SELECT id,provider,external_payout_reference,gross_amount_minor,fee_amount_minor,net_amount_minor,currency,status,settled_at,bank_statement_reference FROM marketplace_owner_settlement_records WHERE owner_user_id=$1 ORDER BY created_at DESC LIMIT 50",[req.user.id])).rows;
 return {profile,availableBalanceMinor:balance,currency:'IDR',balances,destinations,payouts,settlementAccounts,settlements,payoneerReceivingAccountEnabled:process.env.PAYONEER_RECEIVING_ACCOUNT_ENABLED==='true',payoneerOutgoingPayoutEnabled:process.env.PAYONEER_OUTGOING_PAYOUT_ENABLED==='true'};
});
app.post('/api/v1/owner/payouts',{schema:{body:{type:'object',additionalProperties:false,required:['destinationId','amountIdr'],properties:{destinationId:{type:'string',format:'uuid'},amountIdr:{type:'integer',minimum:10000,maximum:1000000000}}}}},async(req,reply)=>{
 if(req.user.role!=='owner')return reply.code(403).send({error:'Owner role required'});
 const idempotencyKey=String(req.headers['idempotency-key']||'');
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey))return reply.code(400).send({error:'A valid UUID Idempotency-Key header is required'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const profile=(await client.query("SELECT entity_type,payout_kyc_status,merchant_verification_status FROM marketplace_owner_profiles WHERE owner_user_id=$1 FOR UPDATE",[req.user.id])).rows[0];
  if(!profile){await client.query('ROLLBACK');return reply.code(409).send({error:'PT Perorangan owner profile is required'});}
  const prior=(await client.query("SELECT id,beneficiary_type,beneficiary_id,destination_id,amount_minor,currency,status,requested_at FROM marketplace_payout_requests WHERE idempotency_key=$1",[idempotencyKey])).rows[0];
  if(prior){
   if(prior.beneficiary_type!=='owner'||prior.beneficiary_id!==req.user.id||prior.destination_id!==req.body.destinationId||Number(prior.amount_minor)!==req.body.amountIdr||prior.currency!=='IDR'){await client.query('ROLLBACK');return reply.code(409).send({error:'Idempotency-Key was already used for a different payout request'});}
   await client.query('COMMIT');return reply.code(200).send({...prior,replayed:true});
  }
  if(profile.entity_type!=='perseroan_perorangan'||profile.payout_kyc_status!=='verified'||profile.merchant_verification_status!=='verified'){await client.query('ROLLBACK');return reply.code(409).send({error:'PT Perorangan merchant KYC is not verified'});}
  const destination=(await client.query("SELECT id FROM marketplace_payout_destinations WHERE id=$1 AND beneficiary_type='owner' AND beneficiary_id=$2 AND destination_kind='bank' AND payout_currency='IDR' AND provider IN ('bank_transfer') AND status='verified' FOR UPDATE",[req.body.destinationId,req.user.id])).rows[0];
  if(!destination){await client.query('ROLLBACK');return reply.code(400).send({error:'Verified owner bank destination required'});}
  const balance=BigInt(await getBillingBalance(client,{type:'owner_payable',ownerRef:req.user.id,currency:'IDR'}));
  const pending=(await client.query("SELECT COALESCE(sum(amount_minor),0)::text AS amount FROM marketplace_payout_requests WHERE beneficiary_type='owner' AND beneficiary_id=$1 AND currency='IDR' AND status='requested'",[req.user.id])).rows[0];
  const pendingAmount=BigInt(pending?.amount||'0');
  const available=calculatePayoutRequestAvailability(balance,pendingAmount);
  if(available<BigInt(req.body.amountIdr)){await client.query('ROLLBACK');return reply.code(409).send({error:'Insufficient unreserved owner earnings balance',availableMinor:available.toString(),pendingPayoutMinor:pendingAmount.toString()});}
  const {rows}=await client.query("INSERT INTO marketplace_payout_requests(beneficiary_type,beneficiary_id,destination_id,amount_minor,currency,payout_provider,idempotency_key) VALUES('owner',$1,$2,$3,'IDR',$5,$4) RETURNING id,beneficiary_type,beneficiary_id,destination_id,amount_minor,currency,payout_provider,status,requested_at",[req.user.id,destination.id,req.body.amountIdr,idempotencyKey,destination.provider]);
  await client.query('COMMIT');return reply.code(201).send(rows[0]);
 }catch(error){await client.query('ROLLBACK');if(error.code==='23505')return reply.code(409).send({error:'Payout request key conflict; retry with the same Idempotency-Key'});throw error;}finally{client.release();}
});
function cryptoPayoutRailConfigReady(provider){
 if(provider==='usdt_bep20')return /^https:\/\//i.test(process.env.BEP20_RPC_URL||process.env.USDT_BEP20_RPC_URL||'')&&/^0x[0-9a-f]{40}$/i.test(process.env.BEP20_PAYOUT_TREASURY_ADDRESS||'');
 if(provider==='usdt_trc20')return /^https:\/\//i.test(process.env.TRON_SOLIDITY_API_URL||'')&&Boolean(tronAddressHex(process.env.TRON_PAYOUT_TREASURY_ADDRESS));
 if(provider==='usdc_solana')return /^https:\/\//i.test(process.env.SOLANA_RPC_URL||process.env.USDC_SOLANA_RPC_URL||'')&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(process.env.SOLANA_PAYOUT_TREASURY_OWNER||'');
 return false;
}
app.post('/api/v1/owner/payouts/alternative',{schema:{body:{type:'object',additionalProperties:false,required:['destinationId','amountMinor'],properties:{destinationId:{type:'string',format:'uuid'},amountMinor:{type:'integer',minimum:1,maximum:1000000000}}}}},async(req,reply)=>{
 if(req.user.role!=='owner')return reply.code(403).send({error:'Owner role required'});
 const idempotencyKey=String(req.headers['idempotency-key']||'');
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey))return reply.code(400).send({error:'A valid UUID Idempotency-Key header is required'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const profile=(await client.query("SELECT entity_type,payout_kyc_status,merchant_verification_status FROM marketplace_owner_profiles WHERE owner_user_id=$1 FOR UPDATE",[req.user.id])).rows[0];
  if(!profile){await client.query('ROLLBACK');return reply.code(409).send({error:'PT Perorangan owner profile is required'});}
  const prior=(await client.query("SELECT id,beneficiary_type,beneficiary_id,destination_id,amount_minor,currency,payout_asset,payout_network,payout_amount_units,status,requested_at FROM marketplace_payout_requests WHERE idempotency_key=$1",[idempotencyKey])).rows[0];
  if(prior){
   if(prior.beneficiary_type!=='owner'||prior.beneficiary_id!==req.user.id||prior.destination_id!==req.body.destinationId||Number(prior.amount_minor)!==req.body.amountMinor||prior.currency!=='USD'){await client.query('ROLLBACK');return reply.code(409).send({error:'Idempotency-Key was already used for a different payout request'});}
   await client.query('COMMIT');return reply.code(200).send({...prior,replayed:true});
  }
  if(profile.entity_type!=='perseroan_perorangan'||profile.payout_kyc_status!=='verified'||profile.merchant_verification_status!=='verified'){await client.query('ROLLBACK');return reply.code(409).send({error:'Verified PT Perorangan owner KYC is required'});}
  const destination=(await client.query("SELECT id,provider,destination_kind,payout_currency,payout_asset,payout_network,status,ownership_proof_verified_at,ownership_proof_method FROM marketplace_payout_destinations WHERE id=$1 AND beneficiary_type='owner' AND beneficiary_id=$2 FOR UPDATE",[req.body.destinationId,req.user.id])).rows[0];
  if(!destination||destination.status!=='verified'||destination.payout_currency!=='USD'||!['paypal','crypto','payoneer'].includes(destination.destination_kind)||!destination.ownership_proof_verified_at){await client.query('ROLLBACK');return reply.code(400).send({error:'Verified PayPal or crypto destination with completed ownership proof required'});}
  const cryptoRails={usdt_trc20:{asset:'USDT',network:'TRC20',decimals:6},usdt_bep20:{asset:'USDT',network:'BEP20',decimals:18},usdc_solana:{asset:'USDC',network:'SOLANA',decimals:6}};
  let asset=null,network=null,units=null;
  if(destination.destination_kind==='payoneer'){
   if(process.env.PAYONEER_OUTGOING_PAYOUT_ENABLED!=='true'||destination.provider!=='payoneer_business'||destination.payout_asset||destination.payout_network||destination.ownership_proof_method!=='manual_payoneer_payee_review'){await client.query('ROLLBACK');return reply.code(409).send({error:'Payoneer Mass Payout access or independently verified payee proof is not active'});}
  }else if(destination.destination_kind==='paypal'){
   if(destination.provider!=='paypal_business'||destination.payout_asset||destination.payout_network||destination.ownership_proof_method!=='manual_paypal_review'){await client.query('ROLLBACK');return reply.code(409).send({error:'PayPal destination proof is not independently verified'});}
  }else{
   const rail=cryptoRails[destination.provider];
   if(rail&&!cryptoPayoutRailConfigReady(destination.provider)){await client.query('ROLLBACK');return reply.code(503).send({error:'This crypto payout rail is not configured with a mainnet RPC and treasury wallet yet'});}
   if(!rail||destination.payout_asset!==rail.asset||destination.payout_network!==rail.network||destination.ownership_proof_method!=='wallet_signature'){await client.query('ROLLBACK');return reply.code(409).send({error:'Crypto destination network or wallet ownership proof is invalid'});}
   asset=rail.asset;network=rail.network;units=amountMinorToTokenUnits(req.body.amountMinor,rail.decimals);
  }
  await client.query("SELECT pg_advisory_xact_lock(hashtext('owner-alternative-payout'),hashtext($1))",[req.user.id]);
  const balance=BigInt(await getBillingBalance(client,{type:'owner_payable',ownerRef:req.user.id,currency:'USD'}));
  const pending=(await client.query("SELECT COALESCE(sum(amount_minor),0)::text AS amount FROM marketplace_payout_requests WHERE beneficiary_type='owner' AND beneficiary_id=$1 AND currency='USD' AND status='requested'",[req.user.id])).rows[0];
  const pendingAmount=BigInt(pending?.amount||'0'),available=calculatePayoutRequestAvailability(balance,pendingAmount);
  if(available<BigInt(req.body.amountMinor)){await client.query('ROLLBACK');return reply.code(409).send({error:'Insufficient unreserved USD owner earnings balance',availableMinor:available.toString(),pendingPayoutMinor:pendingAmount.toString()});}
  const {rows}=await client.query("INSERT INTO marketplace_payout_requests(beneficiary_type,beneficiary_id,destination_id,amount_minor,currency,payout_provider,idempotency_key,payout_asset,payout_network,payout_amount_units) VALUES('owner',$1,$2,$3,'USD',$8,$4,$5,$6,$7) RETURNING id,beneficiary_type,beneficiary_id,destination_id,amount_minor,currency,payout_provider,payout_asset,payout_network,payout_amount_units,status,requested_at",[req.user.id,destination.id,req.body.amountMinor,idempotencyKey,asset,network,units,destination.provider]);
  await client.query('COMMIT');return reply.code(201).send(rows[0]);
 }catch(error){await client.query('ROLLBACK');if(error.code==='23505')return reply.code(409).send({error:'Payout request key conflict; retry with the same Idempotency-Key'});throw error;}finally{client.release();}
});
app.get('/api/v1/publisher/finance',async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const profile=(await pool.query("SELECT id,legal_name,verification_status FROM developer_profiles WHERE owner_user_id=$1",[req.user.id])).rows[0]||null;
 if(!profile)return {profile:null,availableBalanceMinor:'0',currency:'IDR',balances:{IDR:'0'},destinations:[],payouts:[]};
 const balance=await getBillingBalance(pool,{type:'seller_payable',ownerRef:profile.id,currency:'IDR'});
 const currencyRows=(await pool.query("SELECT DISTINCT currency FROM marketplace_billing_accounts WHERE account_type='seller_payable' AND owner_ref=$1 ORDER BY currency",[profile.id])).rows;
 const balances={};for(const item of currencyRows)balances[item.currency]=await getBillingBalance(pool,{type:'seller_payable',ownerRef:profile.id,currency:item.currency});
 if(!Object.hasOwn(balances,'IDR'))balances.IDR=balance;
 const destinations=(await pool.query("SELECT id,bank_code,account_name,account_last4,status,is_default,created_at FROM marketplace_payout_destinations WHERE beneficiary_type='developer' AND beneficiary_id=$1 ORDER BY created_at DESC",[profile.id])).rows;
 const payouts=(await pool.query("SELECT id,amount_minor,currency,status,provider_reference,requested_at,processed_at,failure_code FROM marketplace_payout_requests WHERE beneficiary_type='developer' AND beneficiary_id=$1 ORDER BY requested_at DESC LIMIT 50",[profile.id])).rows;
 return {profile,availableBalanceMinor:balance,currency:'IDR',balances,destinations,payouts};
});
app.post('/api/v1/publisher/payout-destinations',{schema:{body:{type:'object',additionalProperties:false,required:['bankCode','accountName','accountNumber'],properties:{bankCode:{type:'string',pattern:'^[A-Z0-9_-]{2,32}$'},accountName:{type:'string',minLength:2,maxLength:160},accountNumber:{type:'string',pattern:'^[0-9]{6,30}$'}}}}},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const profile=(await pool.query("SELECT id,legal_name,verification_status FROM developer_profiles WHERE owner_user_id=$1",[req.user.id])).rows[0];
 if(!profile)return reply.code(409).send({error:'Create a developer profile first'});
 if(profile.verification_status!=='verified')return reply.code(409).send({error:'Seller identity must be verified before adding a payout destination'});
 if(profile.legal_name.trim().toLowerCase()!==req.body.accountName.trim().toLowerCase())return reply.code(400).send({error:'Bank account holder name must match verified seller legal name'});
 let encrypted;try{encrypted=encryptBankAccount(req.body.accountNumber);}catch(error){return reply.code(503).send({error:error.message});}
 const fingerprint=bankAccountFingerprint(req.body.accountNumber);
 const {rows}=await pool.query("INSERT INTO marketplace_payout_destinations(beneficiary_type,beneficiary_id,provider,bank_code,account_name,account_last4,account_number_ciphertext,account_fingerprint,status) VALUES('developer',$1,'bank_transfer',$2,$3,$4,$5,$6,'pending') ON CONFLICT DO NOTHING RETURNING id,bank_code,account_name,account_last4,status,created_at",[profile.id,req.body.bankCode,req.body.accountName.trim(),req.body.accountNumber.slice(-4),encrypted,fingerprint]);
 if(!rows[0])return reply.code(409).send({error:'Payout destination already exists or could not be registered'});
 return reply.code(201).send(rows[0]);
});
app.post('/api/v1/publisher/payouts',{schema:{body:{type:'object',additionalProperties:false,required:['destinationId','amountIdr'],properties:{destinationId:{type:'string',format:'uuid'},amountIdr:{type:'integer',minimum:10000,maximum:1000000000}}}}},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const idempotencyKey=String(req.headers['idempotency-key']||'');
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey))return reply.code(400).send({error:'A valid UUID Idempotency-Key header is required'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const profile=(await client.query("SELECT id,verification_status FROM developer_profiles WHERE owner_user_id=$1 FOR UPDATE",[req.user.id])).rows[0];
  if(!profile){await client.query('ROLLBACK');return reply.code(409).send({error:'Create a seller profile first'});}
  const prior=(await client.query("SELECT id,beneficiary_type,beneficiary_id,destination_id,amount_minor,currency,status,requested_at FROM marketplace_payout_requests WHERE idempotency_key=$1",[idempotencyKey])).rows[0];
  if(prior){
   if(prior.beneficiary_type!=='developer'||prior.beneficiary_id!==profile.id||prior.destination_id!==req.body.destinationId||Number(prior.amount_minor)!==req.body.amountIdr||prior.currency!=='IDR'){await client.query('ROLLBACK');return reply.code(409).send({error:'Idempotency-Key was already used for a different payout request'});}
   await client.query('COMMIT');return reply.code(200).send({...prior,replayed:true});
  }
  if(profile.verification_status!=='verified'){await client.query('ROLLBACK');return reply.code(409).send({error:'Seller identity verification is not complete'});}
  const destination=(await client.query("SELECT id FROM marketplace_payout_destinations WHERE id=$1 AND beneficiary_type='developer' AND beneficiary_id=$2 AND status='verified' FOR UPDATE",[req.body.destinationId,profile.id])).rows[0];
  if(!destination){await client.query('ROLLBACK');return reply.code(400).send({error:'Verified seller bank destination required'});}
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))",['developer',profile.id]);
  const balance=BigInt(await getBillingBalance(client,{type:'seller_payable',ownerRef:profile.id,currency:'IDR'}));
  const pending=(await client.query("SELECT COALESCE(sum(amount_minor),0)::text AS amount FROM marketplace_payout_requests WHERE beneficiary_type='developer' AND beneficiary_id=$1 AND currency='IDR' AND status='requested'",[profile.id])).rows[0];
  const pendingAmount=BigInt(pending?.amount||'0'),available=calculatePayoutRequestAvailability(balance,pendingAmount);
  if(available<BigInt(req.body.amountIdr)){await client.query('ROLLBACK');return reply.code(409).send({error:'Insufficient unreserved seller earnings balance',availableMinor:available.toString(),pendingPayoutMinor:pendingAmount.toString()});}
  const {rows}=await client.query("INSERT INTO marketplace_payout_requests(beneficiary_type,beneficiary_id,destination_id,amount_minor,currency,payout_provider,idempotency_key) VALUES('developer',$1,$2,$3,'IDR',$5,$4) RETURNING id,beneficiary_type,beneficiary_id,destination_id,amount_minor,currency,payout_provider,status,requested_at",[profile.id,destination.id,req.body.amountIdr,idempotencyKey,destination.provider]);
  await client.query('COMMIT');return reply.code(201).send(rows[0]);
 }catch(error){await client.query('ROLLBACK');if(error.code==='23505')return reply.code(409).send({error:'Payout request key conflict; retry with the same Idempotency-Key'});throw error;}finally{client.release();}
});
app.post('/api/v1/admin/owner-profiles/:id/review',{schema:{body:{type:'object',additionalProperties:false,required:['decision'],properties:{decision:{type:'string',enum:['verified','rejected']},note:{type:'string',maxLength:500}}}}},async(req,reply)=>{
 if(req.user.role!=='admin')return reply.code(403).send({error:'Independent admin review required'});
 const result=await pool.query("UPDATE marketplace_owner_profiles SET payout_kyc_status=$1,merchant_verification_status=$1,updated_at=now() WHERE owner_user_id=$2 RETURNING owner_user_id,payout_kyc_status,merchant_verification_status",[req.body.decision,req.params.id]);
 if(!result.rowCount)return reply.code(404).send({error:'Owner profile not found'});
 await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.owner_kyc_reviewed','owner_profile',$2,$3::jsonb)",[req.user.id,req.params.id,JSON.stringify({decision:req.body.decision,note:req.body.note||null})]);
 return result.rows[0];
});
app.get('/api/v1/admin/finance/owner-commission-reconciliation',async(req,reply)=>{
 if(req.user.role!=='admin')return reply.code(403).send({error:'Admin role required'});
 const owners=(await pool.query("SELECT id FROM admin_users WHERE role='owner' ORDER BY id")).rows;
 const accounts=(await pool.query("SELECT id,currency,normal_balance FROM marketplace_billing_accounts WHERE account_type='platform_revenue' ORDER BY currency")).rows;
 const preview=[];
 for(const account of accounts){
  const balance=await getBillingBalance(pool,{type:'platform_revenue',currency:account.currency});
  preview.push({currency:account.currency,platformRevenueBalanceMinor:balance,normalBalance:account.normal_balance});
 }
 const ownerBalances=[];
 if(owners.length===1){
  const rows=(await pool.query("SELECT currency FROM marketplace_billing_accounts WHERE account_type='owner_payable' AND owner_ref=$1 ORDER BY currency",[owners[0].id])).rows;
  for(const row of rows)ownerBalances.push({currency:row.currency,ownerPayableBalanceMinor:await getBillingBalance(pool,{type:'owner_payable',ownerRef:owners[0].id,currency:row.currency})});
 }
 return {ownerCount:owners.length,ownerId:owners.length===1?owners[0].id:null,preview,ownerBalances,requiresExactlyOneOwner:true};
});
app.post('/api/v1/admin/finance/owner-commission-reconciliation',{schema:{body:{type:'object',additionalProperties:false,required:['confirm'],properties:{confirm:{type:'boolean',const:true}}}}},async(req,reply)=>{
 if(req.user.role!=='admin')return reply.code(403).send({error:'Admin role required'});
 const idempotencyKey=String(req.headers['idempotency-key']||'');
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey))return reply.code(400).send({error:'A valid UUID Idempotency-Key header is required'});
 const batchPrefix='owner-commission-reconciliation:'+idempotencyKey;
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const commissionCurrencies=(await client.query("SELECT currency FROM marketplace_billing_accounts WHERE account_type='platform_revenue' UNION SELECT 'IDR'::text UNION SELECT 'USD'::text ORDER BY currency")).rows;
  for(const item of commissionCurrencies)await client.query("SELECT pg_advisory_xact_lock(hashtext('owner-commission-allocation'),hashtext($1))",[item.currency]);
  const owners=(await client.query("SELECT id FROM admin_users WHERE role='owner' ORDER BY id FOR UPDATE")).rows;
  if(owners.length!==1){await client.query('ROLLBACK');return reply.code(409).send({error:'Exactly one owner account is required for commission reconciliation',ownerCount:owners.length});}
  const ownerId=owners[0].id;
  const prior=(await client.query("SELECT idempotency_key FROM marketplace_ledger_transactions WHERE idempotency_key LIKE $1 ORDER BY idempotency_key",[batchPrefix+':%'])).rows;
  if(prior.length){
   await client.query('COMMIT');
   return reply.code(200).send({replayed:true,ownerId,reconciledCurrencies:prior.map(row=>row.idempotency_key.slice(batchPrefix.length+1))});
  }
  const platformAccounts=(await client.query("SELECT id,currency,normal_balance FROM marketplace_billing_accounts WHERE account_type='platform_revenue' ORDER BY currency")).rows;
  if(platformAccounts.some(account=>account.normal_balance!=='credit')){await client.query('ROLLBACK');return reply.code(409).send({error:'Platform revenue account has an unexpected normal balance'});}
  if(platformAccounts.length===0){
   await client.query('COMMIT');
   return reply.code(200).send({replayed:false,ownerId,reconciled:[]});
  }
  const pairs=[];
  for(const platform of platformAccounts){
   const ownerAccountId=await ensureBillingAccount(client,{type:'owner_payable',ownerRef:ownerId,currency:platform.currency,normalBalance:'credit'});
   const ownerAccount=(await client.query("SELECT id,normal_balance FROM marketplace_billing_accounts WHERE id=$1",[ownerAccountId])).rows[0];
   if(!ownerAccount||ownerAccount.normal_balance!=='credit'){await client.query('ROLLBACK');return reply.code(409).send({error:'Owner payable account has an unexpected normal balance',currency:platform.currency});}
   pairs.push({platform,ownerAccount});
  }
  await lockBillingAccounts(client,pairs.flatMap(pair=>[pair.platform.id,pair.ownerAccount.id]));
  const reconciled=[];
  for(const pair of pairs){
   const amount=BigInt(await getBillingBalance(client,{type:'platform_revenue',currency:pair.platform.currency}));
   if(amount<0n){await client.query('ROLLBACK');return reply.code(409).send({error:'Negative platform revenue balance requires manual accounting review',currency:pair.platform.currency,balanceMinor:amount.toString()});}
   if(amount===0n)continue;
   const key=batchPrefix+':'+pair.platform.currency;
   await postBalancedTransaction(client,{idempotencyKey:key,source:'manual_adjustment',description:'Reconcile historical marketplace commission to company owner payable',metadata:{purpose:'historical_owner_commission_reconciliation',reconciliationId:idempotencyKey,ownerId,currency:pair.platform.currency,amountMinor:amount.toString()},createdBy:req.user.id,postings:[{accountId:pair.platform.id,debit:amount.toString()},{accountId:pair.ownerAccount.id,credit:amount.toString()}]});
   await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.owner_commission_reconciled','owner_billing_account',$2,$3::jsonb)",[req.user.id,pair.ownerAccount.id,JSON.stringify({reconciliationId:idempotencyKey,currency:pair.platform.currency,amountMinor:amount.toString(),sourceAccountId:pair.platform.id})]);
   reconciled.push({currency:pair.platform.currency,amountMinor:amount.toString()});
  }
  await client.query('COMMIT');
  return reply.code(200).send({replayed:false,ownerId,reconciled});
 }catch(error){await client.query('ROLLBACK');if(error.code==='23505')return reply.code(409).send({error:'Reconciliation idempotency conflict; retry with the same key'});throw error;}finally{client.release();}
});
app.get('/api/v1/admin/payouts',{schema:{querystring:{type:'object',additionalProperties:false,properties:{status:{type:'string',enum:['requested','approved','processing','paid','failed','cancelled']},beneficiaryType:{type:'string',enum:['owner','developer']},limit:{type:'integer',minimum:1,maximum:100,default:50}}}}},async(req,reply)=>{
 if(req.user.role!=='admin')return reply.code(403).send({error:'Independent admin review required'});
 const values=[],where=[];
 if(req.query.status){values.push(req.query.status);where.push('p.status=$'+values.length);}
 if(req.query.beneficiaryType){values.push(req.query.beneficiaryType);where.push('p.beneficiary_type=$'+values.length);}
 values.push(req.query.limit||50);
 const filter=where.length?'WHERE '+where.join(' AND '):'';
 const {rows}=await pool.query("SELECT p.id,p.beneficiary_type,p.beneficiary_id,p.destination_id,p.amount_minor,p.currency,p.payout_asset,p.payout_network,p.payout_amount_units,p.payout_transaction_hash,p.status,p.provider_reference,p.failure_code,p.requested_at,p.processed_at,p.reviewed_by,p.settled_by,p.execution_claimed_by,p.execution_claimed_at,p.review_note,p.settlement_evidence_reference,d.provider AS payout_provider,d.destination_kind,d.payout_identifier_masked,d.bank_code,d.account_name,d.account_last4,d.status AS destination_status,CASE WHEN p.beneficiary_type='owner' THEN COALESCE(op.company_name,op.legal_name) ELSE dp.display_name END AS beneficiary_name,CASE WHEN p.beneficiary_type='owner' THEN op.legal_name ELSE dp.legal_name END AS beneficiary_legal_name FROM marketplace_payout_requests p JOIN marketplace_payout_destinations d ON d.id=p.destination_id LEFT JOIN marketplace_owner_profiles op ON p.beneficiary_type='owner' AND op.owner_user_id=p.beneficiary_id LEFT JOIN developer_profiles dp ON p.beneficiary_type='developer' AND dp.id=p.beneficiary_id "+filter+" ORDER BY p.requested_at DESC LIMIT $"+values.length,values);
 return {items:rows};
});
app.post('/api/v1/admin/payouts/:id/claim',async(req,reply)=>{
 if(req.user.role!=='admin')return reply.code(403).send({error:'Independent admin review required'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const payout=(await client.query("SELECT id,status,payout_provider,reviewed_by,execution_claimed_by FROM marketplace_payout_requests WHERE id=$1 FOR UPDATE",[req.params.id])).rows[0];
  if(payout?.payout_provider==='wise_business'){await client.query('ROLLBACK');return reply.code(409).send({error:'Wise payout requests are retired and cannot be claimed for execution'});}
  if(!payout||payout.status!=='approved'||payout.execution_claimed_by){await client.query('ROLLBACK');return reply.code(409).send({error:'Only approved, unclaimed payouts can be claimed'});}
  if(payout.reviewed_by===req.user.id){await client.query('ROLLBACK');return reply.code(403).send({error:'The payout reviewer cannot execute the same payout'});}
  const result=await client.query("UPDATE marketplace_payout_requests SET status='processing',execution_claimed_by=$1,execution_claimed_at=now() WHERE id=$2 AND status='approved' RETURNING id,status,execution_claimed_by,execution_claimed_at",[req.user.id,payout.id]);
  if(!result.rowCount){await client.query('ROLLBACK');return reply.code(409).send({error:'Payout execution claim was taken by another administrator'});}
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.payout_execution_claimed','payout_request',$2,$3::jsonb)",[req.user.id,payout.id,JSON.stringify({reviewedBy:payout.reviewed_by})]);
  await client.query('COMMIT');return result.rows[0];
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
});
app.post('/api/v1/admin/payouts/:id/release-claim',{schema:{body:{type:'object',additionalProperties:false,required:['reason','reconciliationReference'],properties:{reason:{type:'string',minLength:8,maxLength:500},reconciliationReference:{type:'string',minLength:8,maxLength:500}}}}},async(req,reply)=>{
 if(req.user.role!=='admin')return reply.code(403).send({error:'Independent admin review required'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const payout=(await client.query("SELECT id,status,execution_claimed_by,execution_claimed_at,reviewed_by FROM marketplace_payout_requests WHERE id=$1 FOR UPDATE",[req.params.id])).rows[0];
  if(!payout||payout.status!=='processing'){await client.query('ROLLBACK');return reply.code(409).send({error:'Payout has no active execution claim'});}
  if(req.body.reason.trim().length<8){await client.query('ROLLBACK');return reply.code(400).send({error:'A meaningful claim release reason is required'});}
  if(String(req.body.reconciliationReference||'').trim().length<8){await client.query('ROLLBACK');return reply.code(400).send({error:'Independent provider, bank or chain reconciliation evidence is required'});}
  const claimedAt=Date.parse(payout.execution_claimed_at);
  if(!Number.isFinite(claimedAt)||Date.now()-claimedAt<30*60*1000){await client.query('ROLLBACK');return reply.code(409).send({error:'Execution claim cannot be released until it is at least 30 minutes old and independently reconciled'});}
  if(payout.execution_claimed_by===req.user.id){await client.query('ROLLBACK');return reply.code(403).send({error:'A different administrator must release an execution claim'});}
  await client.query("UPDATE marketplace_payout_requests SET status='approved',execution_claimed_by=NULL,execution_claimed_at=NULL WHERE id=$1",[payout.id]);
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.payout_execution_claim_released','payout_request',$2,$3::jsonb)",[req.user.id,payout.id,JSON.stringify({previousExecutor:payout.execution_claimed_by,reason:req.body.reason.trim(),reconciliationReference:req.body.reconciliationReference.trim(),claimAgeMs:Date.now()-claimedAt})]);
  await client.query('COMMIT');return {id:payout.id,status:'approved',executionClaimReleased:true};
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
});
app.post('/api/v1/admin/payouts/:id/reveal-destination',{config:{rateLimit:{max:10,timeWindow:'15 minutes'}}},async(req,reply)=>{
 if(req.user.role!=='admin')return reply.code(403).send({error:'Admin role required'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const payout=(await client.query("SELECT id,beneficiary_type,beneficiary_id,destination_id,currency,amount_minor,payout_provider,payout_amount_units,status,reviewed_by,execution_claimed_by FROM marketplace_payout_requests WHERE id=$1 FOR UPDATE",[req.params.id])).rows[0];
  if(!payout||payout.status!=='processing'){await client.query('ROLLBACK');return reply.code(409).send({error:'Payout must be claimed for execution before revealing destination details'});}
  if(payout.execution_claimed_by!==req.user.id){await client.query('ROLLBACK');return reply.code(403).send({error:'Only the administrator holding the execution claim can reveal this destination'});}
  if(!payout.reviewed_by||payout.reviewed_by===req.user.id){await client.query('ROLLBACK');return reply.code(403).send({error:'A different administrator from the payout reviewer must access destination details'});}
  if(payout.beneficiary_type==='owner'){
   const profile=(await client.query("SELECT entity_type,payout_kyc_status,merchant_verification_status FROM marketplace_owner_profiles WHERE owner_user_id=$1 FOR UPDATE",[payout.beneficiary_id])).rows[0];
   if(!profile||profile.entity_type!=='perseroan_perorangan'||profile.payout_kyc_status!=='verified'||profile.merchant_verification_status!=='verified'){await client.query('ROLLBACK');return reply.code(409).send({error:'Owner verification must remain valid before destination access'});}
  }else if(payout.beneficiary_type==='developer'){
   const profile=(await client.query("SELECT verification_status FROM developer_profiles WHERE id=$1 FOR UPDATE",[payout.beneficiary_id])).rows[0];
   if(!profile||profile.verification_status!=='verified'){await client.query('ROLLBACK');return reply.code(409).send({error:'Seller verification must remain valid before destination access'});}
  }else{await client.query('ROLLBACK');return reply.code(409).send({error:'Unsupported payout beneficiary type'});}
  const destination=(await client.query("SELECT provider,destination_kind,payout_currency,payout_asset,payout_network,payout_identifier_ciphertext,payout_identifier_fingerprint,bank_code,account_name,account_last4,account_number_ciphertext,status FROM marketplace_payout_destinations WHERE id=$1 AND beneficiary_type=$2 AND beneficiary_id=$3 FOR UPDATE",[payout.destination_id,payout.beneficiary_type,payout.beneficiary_id])).rows[0];
  if(!destination||destination.status!=='verified'){await client.query('ROLLBACK');return reply.code(409).send({error:'Payout destination is no longer verified'});}
  if(destination.provider!==payout.payout_provider){await client.query('ROLLBACK');return reply.code(409).send({error:'Payout provider no longer matches the verified destination'});}
  let accountNumber=null,payoutIdentifier=null;
  try{
   if(destination.destination_kind==='bank')accountNumber=decryptBankAccount(destination.account_number_ciphertext);
   else if(payout.beneficiary_type==='owner'&&['paypal','crypto','payoneer'].includes(destination.destination_kind))payoutIdentifier=decryptPayoutIdentifier(destination.payout_identifier_ciphertext);
   else throw new Error('Unsupported payout destination kind');
  }catch{await client.query('ROLLBACK');return reply.code(503).send({error:'Payout destination cannot be decrypted; verify encryption key configuration'});}
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.payout_destination_revealed','payout_request',$2,$3::jsonb)",[req.user.id,payout.id,JSON.stringify({beneficiaryType:payout.beneficiary_type,provider:destination.provider,destinationKind:destination.destination_kind,accountLast4:destination.account_last4,reviewedBy:payout.reviewed_by})]);
  await client.query('COMMIT');
  reply.header('Cache-Control','no-store, private').header('Pragma','no-cache');
  return {payoutId:payout.id,provider:destination.provider,destinationKind:destination.destination_kind,bankCode:destination.bank_code,accountName:destination.account_name,accountNumber,payoutIdentifier,payoutAsset:destination.payout_asset,payoutNetwork:destination.payout_network,payoutAmountUnits:payout.payout_amount_units?String(payout.payout_amount_units):null,currency:payout.currency,amountMinor:String(payout.amount_minor),warning:'Use only to execute this claimed payout. This response is sensitive and is not proof of transfer.'};
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
});
app.get('/api/v1/admin/payout-destinations',{schema:{querystring:{type:'object',additionalProperties:false,properties:{status:{type:'string',enum:['pending','verified','disabled']},beneficiaryType:{type:'string',enum:['owner','developer']},limit:{type:'integer',minimum:1,maximum:100,default:50}}}}},async(req,reply)=>{
 if(req.user.role!=='admin')return reply.code(403).send({error:'Independent admin review required'});
 const values=[],where=[];
 if(req.query.status){values.push(req.query.status);where.push('d.status=$'+values.length);}
 if(req.query.beneficiaryType){values.push(req.query.beneficiaryType);where.push('d.beneficiary_type=$'+values.length);}
 values.push(req.query.limit||50);
 const filter=where.length?'WHERE '+where.join(' AND '):'';
 const {rows}=await pool.query("SELECT d.id,d.beneficiary_type,d.beneficiary_id,d.provider,d.destination_kind,d.payout_currency,d.payout_asset,d.payout_network,d.payout_identifier_masked,d.ownership_proof_method,d.ownership_proof_verified_at,d.ownership_proof_reference,d.bank_code,d.account_name,d.account_last4,d.status,d.is_default,d.created_at,CASE WHEN d.beneficiary_type='owner' THEN COALESCE(op.company_name,op.legal_name) ELSE dp.display_name END AS beneficiary_name,CASE WHEN d.beneficiary_type='owner' THEN op.legal_name ELSE dp.legal_name END AS beneficiary_legal_name FROM marketplace_payout_destinations d LEFT JOIN marketplace_owner_profiles op ON d.beneficiary_type='owner' AND op.owner_user_id=d.beneficiary_id LEFT JOIN developer_profiles dp ON d.beneficiary_type='developer' AND dp.id=d.beneficiary_id "+filter+" ORDER BY d.created_at DESC LIMIT $"+values.length,values);
 return {items:rows};
});
app.post('/api/v1/admin/payout-destinations/:id/review',{schema:{body:{type:'object',additionalProperties:false,required:['decision'],properties:{decision:{type:'string',enum:['verified','disabled']},note:{type:'string',maxLength:500},proofReference:{type:'string',minLength:8,maxLength:500}}}}},async(req,reply)=>{
 if(req.user.role!=='admin')return reply.code(403).send({error:'Independent admin review required'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const destination=(await client.query("SELECT id,beneficiary_type,beneficiary_id,provider,destination_kind,status,ownership_proof_method,ownership_proof_verified_at FROM marketplace_payout_destinations WHERE id=$1 AND beneficiary_type IN ('owner','developer') FOR UPDATE",[req.params.id])).rows[0];
  if(!destination){await client.query('ROLLBACK');return reply.code(404).send({error:'Payout destination not found'});}
  if(destination.provider==='wise_business'&&req.body.decision==='verified'){await client.query('ROLLBACK');return reply.code(409).send({error:'Wise is retired and historical destinations cannot be reactivated'});}
  if(req.body.decision==='verified'&&destination.status!=='pending'){await client.query('ROLLBACK');return reply.code(409).send({error:'Only pending payout destinations can be verified'});}
  if(req.body.decision==='disabled'){
   const activePayout=(await client.query("SELECT id,status FROM marketplace_payout_requests WHERE destination_id=$1 AND status IN ('requested','approved','processing') ORDER BY requested_at LIMIT 1",[destination.id])).rows[0];
   if(activePayout){await client.query('ROLLBACK');return reply.code(409).send({error:'Payout destination cannot be disabled while an associated payout is active; cancel or settle the payout first',payoutId:activePayout.id,payoutStatus:activePayout.status});}
  }
  let proofMethod=destination.ownership_proof_method,proofVerifiedAt=destination.ownership_proof_verified_at,proofReference=null;
  if(req.body.decision==='verified'&&destination.destination_kind==='paypal'){
   if(destination.beneficiary_type!=='owner'||destination.provider!=='paypal_business'||!req.body.proofReference){await client.query('ROLLBACK');return reply.code(400).send({error:'PayPal requires an independently checked PayPal account ownership proof reference'});}
   proofReference=req.body.proofReference.trim();if(proofReference.length<8){await client.query('ROLLBACK');return reply.code(400).send({error:'PayPal ownership evidence reference must contain at least 8 non-space characters'});}proofMethod='manual_paypal_review';proofVerifiedAt=new Date().toISOString();
  }else if(req.body.decision==='verified'&&destination.destination_kind==='bank'&&destination.beneficiary_type==='developer'){
   const note=String(req.body.note||'').trim(),evidence=String(req.body.proofReference||'').trim();
   if(note.length<8||evidence.length<8){await client.query('ROLLBACK');return reply.code(400).send({error:'Seller bank verification requires an independent review note and bank/provider evidence reference (minimum 8 characters each)'});}
   proofMethod='manual_bank_review';proofVerifiedAt=new Date().toISOString();proofReference=evidence;
  }else if(req.body.decision==='verified'&&destination.destination_kind==='payoneer'){
   const note=String(req.body.note||'').trim(),evidence=String(req.body.proofReference||'').trim();
   if(destination.beneficiary_type!=='owner'||destination.provider!=='payoneer_business'||process.env.PAYONEER_OUTGOING_PAYOUT_ENABLED!=='true'||note.length<8||evidence.length<8){await client.query('ROLLBACK');return reply.code(400).send({error:'Payoneer payee verification requires active Mass Payout eligibility, independent evidence reference, and review note (8+ characters each)'});}
   proofMethod='manual_payoneer_payee_review';proofVerifiedAt=new Date().toISOString();proofReference=evidence;
  }else if(req.body.decision==='verified'&&destination.destination_kind==='crypto'){
   if(destination.beneficiary_type!=='owner'||destination.ownership_proof_method!=='wallet_signature'||!destination.ownership_proof_verified_at){await client.query('ROLLBACK');return reply.code(409).send({error:'A valid signed wallet ownership challenge is required before admin review'});}
  }
  const result=await client.query("UPDATE marketplace_payout_destinations SET status=$1,ownership_proof_method=COALESCE($2,ownership_proof_method),ownership_proof_reference=COALESCE($3,ownership_proof_reference),ownership_proof_verified_at=COALESCE($4,ownership_proof_verified_at),ownership_verified_by=CASE WHEN $2 IS NOT NULL THEN $5 ELSE ownership_verified_by END,updated_at=now() WHERE id=$6 RETURNING id,beneficiary_type,status,destination_kind,ownership_proof_method,ownership_proof_verified_at",[req.body.decision,['manual_paypal_review','manual_bank_review','manual_payoneer_payee_review'].includes(proofMethod)?proofMethod:null,proofReference,['manual_paypal_review','manual_bank_review','manual_payoneer_payee_review'].includes(proofMethod)?proofVerifiedAt:null,req.user.id,req.params.id]);
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.payout_destination_reviewed','payout_destination',$2,$3::jsonb)",[req.user.id,req.params.id,JSON.stringify({decision:req.body.decision,note:req.body.note||null,proofMethod:proofMethod||null,proofReference})]);
  await client.query('COMMIT');return result.rows[0];
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
});
app.post('/api/v1/admin/payouts/:id/review',{schema:{body:{type:'object',additionalProperties:false,required:['decision'],properties:{decision:{type:'string',enum:['approve','cancel']},note:{type:'string',maxLength:500}}}}},async(req,reply)=>{
 if(req.user.role!=='admin')return reply.code(403).send({error:'Independent admin review required'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const payout=(await client.query("SELECT * FROM marketplace_payout_requests WHERE id=$1 FOR UPDATE",[req.params.id])).rows[0];
  if(payout?.payout_provider==='wise_business'&&req.body.decision==='approve'){await client.query('ROLLBACK');return reply.code(409).send({error:'Wise payout requests are retired and cannot be approved'});}
  if(!payout||payout.status!=='requested'){await client.query('ROLLBACK');return reply.code(409).send({error:'Payout request is unavailable'});}
  if(req.body.decision==='cancel'){
   await client.query("UPDATE marketplace_payout_requests SET status='cancelled',reviewed_by=$1,review_note=$2,processed_at=now() WHERE id=$3",[req.user.id,req.body.note||null,payout.id]);
  } else {
   if(payout.beneficiary_type==='owner'){
    const profile=(await client.query("SELECT payout_kyc_status,merchant_verification_status,entity_type FROM marketplace_owner_profiles WHERE owner_user_id=$1 FOR UPDATE",[payout.beneficiary_id])).rows[0];
    if(!profile||profile.entity_type!=='perseroan_perorangan'||profile.payout_kyc_status!=='verified'||profile.merchant_verification_status!=='verified'){
     await client.query('ROLLBACK');return reply.code(409).send({error:'Owner merchant KYC must remain verified at payout approval'});
    }
    const destination=(await client.query("SELECT id,provider,destination_kind,payout_currency,payout_asset,payout_network,ownership_proof_method,ownership_proof_verified_at FROM marketplace_payout_destinations WHERE id=$1 AND beneficiary_type='owner' AND beneficiary_id=$2 AND status='verified' FOR UPDATE",[payout.destination_id,payout.beneficiary_id])).rows[0];
    const bankOk=destination&&payout.payout_provider===destination.provider&&payout.currency==='IDR'&&destination.destination_kind==='bank'&&destination.payout_currency==='IDR'&&['bank_transfer'].includes(destination.provider);
    const paypalOk=destination&&payout.payout_provider===destination.provider&&payout.currency==='USD'&&destination.destination_kind==='paypal'&&destination.provider==='paypal_business'&&destination.payout_currency==='USD'&&destination.ownership_proof_method==='manual_paypal_review'&&destination.ownership_proof_verified_at;
    const payoneerOk=destination&&process.env.PAYONEER_OUTGOING_PAYOUT_ENABLED==='true'&&payout.payout_provider===destination.provider&&payout.currency==='USD'&&destination.destination_kind==='payoneer'&&destination.provider==='payoneer_business'&&destination.payout_currency==='USD'&&destination.ownership_proof_method==='manual_payoneer_payee_review'&&destination.ownership_proof_verified_at;
    const cryptoRails={usdt_trc20:['USDT','TRC20',6],usdt_bep20:['USDT','BEP20',18],usdc_solana:['USDC','SOLANA',6]};
    const cryptoExpected=destination&&cryptoRails[destination.provider];
    const cryptoOk=destination&&payout.payout_provider===destination.provider&&cryptoPayoutRailConfigReady(destination.provider)&&payout.currency==='USD'&&destination.destination_kind==='crypto'&&destination.payout_currency==='USD'&&cryptoExpected&&destination.payout_asset===cryptoExpected[0]&&destination.payout_network===cryptoExpected[1]&&payout.payout_asset===cryptoExpected[0]&&payout.payout_network===cryptoExpected[1]&&destination.ownership_proof_method==='wallet_signature'&&destination.ownership_proof_verified_at&&payout.payout_amount_units&&String(payout.payout_amount_units)===amountMinorToTokenUnits(Number(payout.amount_minor),cryptoExpected[2]);
    if(!bankOk&&!paypalOk&&!payoneerOk&&!cryptoOk){
     await client.query('ROLLBACK');return reply.code(409).send({error:'Payout destination rail, currency or ownership proof is no longer valid'});
    }
   } else if(payout.beneficiary_type==='developer'){
    const profile=(await client.query("SELECT id,verification_status FROM developer_profiles WHERE id=$1 FOR UPDATE",[payout.beneficiary_id])).rows[0];
    if(!profile||profile.verification_status!=='verified'){
     await client.query('ROLLBACK');return reply.code(409).send({error:'Seller identity must remain verified at payout approval'});
    }
    const destination=(await client.query("SELECT id,provider FROM marketplace_payout_destinations WHERE id=$1 AND beneficiary_type='developer' AND beneficiary_id=$2 AND status='verified' FOR UPDATE",[payout.destination_id,payout.beneficiary_id])).rows[0];
    if(!destination||destination.provider!==payout.payout_provider){
     await client.query('ROLLBACK');return reply.code(409).send({error:'Seller payout destination is no longer verified'});
    }
   } else {
    await client.query('ROLLBACK');return reply.code(409).send({error:'Unsupported payout beneficiary type'});
   }
   await client.query("SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))",[payout.beneficiary_type,payout.beneficiary_id]);
   const accountId=await ensureBillingAccount(client,{type:payout.beneficiary_type==='owner'?'owner_payable':'seller_payable',ownerRef:payout.beneficiary_id,currency:payout.currency,normalBalance:'credit'});
   const clearingId=await ensureBillingAccount(client,{type:'payout_clearing',currency:payout.currency,normalBalance:'credit'});
   await lockBillingAccounts(client,[accountId,clearingId]);
   const balance=BigInt(await getBillingBalance(client,{type:payout.beneficiary_type==='owner'?'owner_payable':'seller_payable',ownerRef:payout.beneficiary_id,currency:payout.currency}));
   if(balance<BigInt(payout.amount_minor)){await client.query('ROLLBACK');return reply.code(409).send({error:'Insufficient available balance at approval time'});}
   await postBalancedTransaction(client,{idempotencyKey:'payout-reserve:'+payout.id,source:payout.beneficiary_type==='owner'?'owner_payout':'seller_payout',description:'Reserve payout '+payout.id,createdBy:req.user.id,postings:[{accountId,debit:payout.amount_minor},{accountId:clearingId,credit:payout.amount_minor}]});
   await client.query("UPDATE marketplace_payout_requests SET status='approved',reviewed_by=$1,review_note=$2 WHERE id=$3",[req.user.id,req.body.note||null,payout.id]);
  }
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.payout_reviewed','payout_request',$2,$3::jsonb)",[req.user.id,req.params.id,JSON.stringify({decision:req.body.decision,note:req.body.note||null})]);
  await client.query('COMMIT');return {id:payout.id,status:req.body.decision==='approve'?'approved':'cancelled'};
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
});
async function verifyOwnerCryptoPayoutOnChain(payoutId,transactionHash,adminId){
 const payout=(await pool.query("SELECT p.id,p.beneficiary_type,p.beneficiary_id,p.destination_id,p.amount_minor,p.currency,p.payout_asset,p.payout_network,p.payout_amount_units,p.status,p.reviewed_by,p.execution_claimed_by,p.payout_provider,d.provider,d.destination_kind,d.payout_currency,d.payout_asset AS destination_asset,d.payout_network AS destination_network,d.payout_identifier_ciphertext,d.payout_identifier_fingerprint,d.status AS destination_status,d.ownership_proof_method,d.ownership_proof_verified_at,op.entity_type,op.payout_kyc_status,op.merchant_verification_status FROM marketplace_payout_requests p JOIN marketplace_payout_destinations d ON d.id=p.destination_id LEFT JOIN marketplace_owner_profiles op ON p.beneficiary_type='owner' AND op.owner_user_id=p.beneficiary_id WHERE p.id=$1",[payoutId])).rows[0];
 if(!payout)return {ok:false,status:404,error:'Payout request not found'};
 if(!payout.payout_asset)return {ok:false,status:400,error:'Blockchain transaction hashes are accepted only for crypto payouts'};
 if(payout.status!=='processing'||payout.execution_claimed_by!==adminId||payout.beneficiary_type!=='owner'||payout.currency!=='USD'||payout.destination_kind!=='crypto'||payout.destination_status!=='verified')return {ok:false,status:409,error:'Claimed owner crypto payout and verified destination are required'};
 if(payout.reviewed_by===adminId)return {ok:false,status:403,error:'A different administrator must settle a payout approved by another administrator'};
 if(payout.entity_type!=='perseroan_perorangan'||payout.payout_kyc_status!=='verified'||payout.merchant_verification_status!=='verified')return {ok:false,status:409,error:'Owner merchant KYC must remain verified at payout settlement'};
 const rails={usdt_trc20:{asset:'USDT',network:'TRC20',decimals:6},usdt_bep20:{asset:'USDT',network:'BEP20',decimals:18},usdc_solana:{asset:'USDC',network:'SOLANA',decimals:6}};
 const rail=rails[payout.provider];
 if(!rail||payout.payout_provider!==payout.provider||payout.payout_currency!=='USD'||payout.destination_asset!==rail.asset||payout.destination_network!==rail.network||payout.payout_asset!==rail.asset||payout.payout_network!==rail.network||payout.ownership_proof_method!=='wallet_signature'||!payout.ownership_proof_verified_at||!payout.payout_amount_units||String(payout.payout_amount_units)!==amountMinorToTokenUnits(Number(payout.amount_minor),rail.decimals))return {ok:false,status:409,error:'Crypto payout rail, token amount or wallet ownership proof is invalid'};
 let recipient,verification;const expectedUnits=String(payout.payout_amount_units);
 try{
  recipient=decryptPayoutIdentifier(payout.payout_identifier_ciphertext);
  if(payout.provider==='usdt_bep20'){
   if(!/^0x[0-9a-f]{40}$/i.test(process.env.BEP20_PAYOUT_TREASURY_ADDRESS||''))throw new Error('BEP20 payout treasury address is not configured');
   verification=await verifyBep20Payment(transactionHash,{rpcUrl:process.env.BEP20_RPC_URL||process.env.USDT_BEP20_RPC_URL,contractAddress:'0x55d398326f99059fF775485246999027B3197955',recipientAddress:recipient,senderAddress:process.env.BEP20_PAYOUT_TREASURY_ADDRESS,expectedUnits});
  }else if(payout.provider==='usdt_trc20'){
   if(!process.env.TRON_PAYOUT_TREASURY_ADDRESS||!/^https:\/\//i.test(process.env.TRON_SOLIDITY_API_URL||''))throw new Error('TRON mainnet payout treasury and solidified API must be configured');
   verification=await verifyTrc20Payment(transactionHash,{apiUrl:process.env.TRON_SOLIDITY_API_URL,contractAddress:'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',recipientAddress:recipient,senderAddress:process.env.TRON_PAYOUT_TREASURY_ADDRESS,expectedUnits});
  }else{
   if(!process.env.SOLANA_PAYOUT_TREASURY_OWNER||!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(process.env.SOLANA_PAYOUT_TREASURY_OWNER))throw new Error('Solana mainnet payout treasury owner is not configured');
   verification=await verifySolanaPayment(transactionHash,{rpcUrl:process.env.SOLANA_RPC_URL||process.env.USDC_SOLANA_RPC_URL,mintAddress:'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',recipientOwner:recipient,senderOwner:process.env.SOLANA_PAYOUT_TREASURY_OWNER,expectedUnits});
  }
 }catch(error){return {ok:false,status:503,error:'Blockchain payout verification is unavailable; configure the correct mainnet RPC and treasury addresses'};}
 if(!verification?.verified)return {ok:false,status:409,error:'Blockchain transaction does not prove the exact outgoing payout',reason:verification?.reason||'verification_failed'};
 return {ok:true,transactionHash,destinationId:payout.destination_id,destinationFingerprint:payout.payout_identifier_fingerprint,provider:payout.provider,amountMinor:String(payout.amount_minor),currency:payout.currency,payoutAsset:payout.payout_asset,payoutNetwork:payout.payout_network,payoutAmountUnits:String(payout.payout_amount_units)};
}
app.post('/api/v1/admin/payouts/:id/claim',async(req,reply)=>{
 if(req.user.role!=='admin')return reply.code(403).send({error:'Independent admin review required'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const payout=(await client.query("SELECT id,status,payout_provider,reviewed_by,execution_claimed_by FROM marketplace_payout_requests WHERE id=$1 FOR UPDATE",[req.params.id])).rows[0];
  if(payout?.payout_provider==='wise_business'){await client.query('ROLLBACK');return reply.code(409).send({error:'Wise payout requests are retired and cannot be claimed for execution'});}
  if(!payout||payout.status!=='approved'||payout.execution_claimed_by){await client.query('ROLLBACK');return reply.code(409).send({error:'Only approved, unclaimed payouts can be claimed'});}
  if(payout.reviewed_by===req.user.id){await client.query('ROLLBACK');return reply.code(403).send({error:'The payout reviewer cannot execute the same payout'});}
  const result=await client.query("UPDATE marketplace_payout_requests SET status='processing',execution_claimed_by=$1,execution_claimed_at=now() WHERE id=$2 AND status='approved' RETURNING id,status,execution_claimed_by,execution_claimed_at",[req.user.id,payout.id]);
  if(!result.rowCount){await client.query('ROLLBACK');return reply.code(409).send({error:'Payout execution claim was taken by another administrator'});}
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.payout_execution_claimed','payout_request',$2,$3::jsonb)",[req.user.id,payout.id,JSON.stringify({reviewedBy:payout.reviewed_by})]);
  await client.query('COMMIT');return result.rows[0];
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
});
app.post('/api/v1/admin/payouts/:id/release-claim',{schema:{body:{type:'object',additionalProperties:false,required:['reason','reconciliationReference'],properties:{reason:{type:'string',minLength:8,maxLength:500},reconciliationReference:{type:'string',minLength:8,maxLength:500}}}}},async(req,reply)=>{
 if(req.user.role!=='admin')return reply.code(403).send({error:'Independent admin review required'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const payout=(await client.query("SELECT id,status,payout_provider,execution_claimed_by,execution_claimed_at,reviewed_by FROM marketplace_payout_requests WHERE id=$1 FOR UPDATE",[req.params.id])).rows[0];
  if(payout?.payout_provider==='wise_business'){await client.query('ROLLBACK');return reply.code(409).send({error:'Wise payout requests cannot be claimed or released for execution'});}
  if(!payout||payout.status!=='processing'){await client.query('ROLLBACK');return reply.code(409).send({error:'Payout has no active execution claim'});}
  if(req.body.reason.trim().length<8){await client.query('ROLLBACK');return reply.code(400).send({error:'A meaningful claim release reason is required'});}
  if(String(req.body.reconciliationReference||'').trim().length<8){await client.query('ROLLBACK');return reply.code(400).send({error:'Independent provider, bank or chain reconciliation evidence is required'});}
  const claimedAt=Date.parse(payout.execution_claimed_at);
  if(!Number.isFinite(claimedAt)||Date.now()-claimedAt<30*60*1000){await client.query('ROLLBACK');return reply.code(409).send({error:'Execution claim cannot be released until it is at least 30 minutes old and independently reconciled'});}
  if(payout.execution_claimed_by===req.user.id){await client.query('ROLLBACK');return reply.code(403).send({error:'A different administrator must release an execution claim'});}
  await client.query("UPDATE marketplace_payout_requests SET status='reconciliation_hold',execution_claimed_by=NULL,execution_claimed_at=NULL WHERE id=$1",[payout.id]);
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.payout_execution_claim_held','payout_request',$2,$3::jsonb)",[req.user.id,payout.id,JSON.stringify({previousExecutor:payout.execution_claimed_by,reason:req.body.reason.trim(),reconciliationReference:req.body.reconciliationReference.trim(),claimAgeMs:Date.now()-claimedAt})]);
  await client.query('COMMIT');return {id:payout.id,status:'reconciliation_hold',executionClaimReleased:false,reconciliationRequired:true};
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
});
app.post('/api/v1/admin/payouts/:id/reveal-destination',{config:{rateLimit:{max:10,timeWindow:'15 minutes'}}},async(req,reply)=>{
 if(req.user.role!=='admin')return reply.code(403).send({error:'Admin role required'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const payout=(await client.query("SELECT id,beneficiary_type,beneficiary_id,destination_id,currency,amount_minor,payout_provider,payout_amount_units,status,reviewed_by,execution_claimed_by FROM marketplace_payout_requests WHERE id=$1 FOR UPDATE",[req.params.id])).rows[0];
  if(!payout||payout.status!=='processing'){await client.query('ROLLBACK');return reply.code(409).send({error:'Payout must be claimed for execution before revealing destination details'});}
  if(payout.payout_provider==='wise_business'){await client.query('ROLLBACK');return reply.code(409).send({error:'Wise payout destinations are retired'});}
  if(payout.execution_claimed_by!==req.user.id){await client.query('ROLLBACK');return reply.code(403).send({error:'Only the administrator holding the execution claim can reveal this destination'});}
  if(!payout.reviewed_by||payout.reviewed_by===req.user.id){await client.query('ROLLBACK');return reply.code(403).send({error:'A different administrator from the payout reviewer must access destination details'});}
  if(payout.beneficiary_type==='owner'){
   const profile=(await client.query("SELECT entity_type,payout_kyc_status,merchant_verification_status FROM marketplace_owner_profiles WHERE owner_user_id=$1 FOR UPDATE",[payout.beneficiary_id])).rows[0];
   if(!profile||profile.entity_type!=='perseroan_perorangan'||profile.payout_kyc_status!=='verified'||profile.merchant_verification_status!=='verified'){await client.query('ROLLBACK');return reply.code(409).send({error:'Owner verification must remain valid before destination access'});}
  }else if(payout.beneficiary_type==='developer'){
   const profile=(await client.query("SELECT verification_status FROM developer_profiles WHERE id=$1 FOR UPDATE",[payout.beneficiary_id])).rows[0];
   if(!profile||profile.verification_status!=='verified'){await client.query('ROLLBACK');return reply.code(409).send({error:'Seller verification must remain valid before destination access'});}
  }else{await client.query('ROLLBACK');return reply.code(409).send({error:'Unsupported payout beneficiary type'});}
  const destination=(await client.query("SELECT provider,destination_kind,payout_currency,payout_asset,payout_network,payout_identifier_ciphertext,payout_identifier_fingerprint,bank_code,account_name,account_last4,account_number_ciphertext,status FROM marketplace_payout_destinations WHERE id=$1 AND beneficiary_type=$2 AND beneficiary_id=$3 FOR UPDATE",[payout.destination_id,payout.beneficiary_type,payout.beneficiary_id])).rows[0];
  if(!destination||destination.status!=='verified'){await client.query('ROLLBACK');return reply.code(409).send({error:'Payout destination is no longer verified'});}
  if(destination.provider!==payout.payout_provider){await client.query('ROLLBACK');return reply.code(409).send({error:'Payout provider no longer matches the verified destination'});}
  let accountNumber=null,payoutIdentifier=null;
  try{
   if(destination.destination_kind==='bank')accountNumber=decryptBankAccount(destination.account_number_ciphertext);
   else if(payout.beneficiary_type==='owner'&&['payoneer','paypal','crypto'].includes(destination.destination_kind))payoutIdentifier=decryptPayoutIdentifier(destination.payout_identifier_ciphertext);
   else throw new Error('Unsupported payout destination kind');
  }catch{await client.query('ROLLBACK');return reply.code(503).send({error:'Payout destination cannot be decrypted; verify encryption key configuration'});}
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.payout_destination_revealed','payout_request',$2,$3::jsonb)",[req.user.id,payout.id,JSON.stringify({beneficiaryType:payout.beneficiary_type,provider:destination.provider,destinationKind:destination.destination_kind,accountLast4:destination.account_last4,reviewedBy:payout.reviewed_by})]);
  await client.query('COMMIT');
  reply.header('Cache-Control','no-store, private').header('Pragma','no-cache');
  return {payoutId:payout.id,provider:destination.provider,destinationKind:destination.destination_kind,bankCode:destination.bank_code,accountName:destination.account_name,accountNumber,payoutIdentifier,payoutAsset:destination.payout_asset,payoutNetwork:destination.payout_network,payoutAmountUnits:payout.payout_amount_units?String(payout.payout_amount_units):null,currency:payout.currency,amountMinor:String(payout.amount_minor),warning:'Use only to execute this claimed payout. This response is sensitive and is not proof of transfer.'};
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
});
app.get('/api/v1/admin/payout-destinations',{schema:{querystring:{type:'object',additionalProperties:false,properties:{status:{type:'string',enum:['pending','verified','disabled']},beneficiaryType:{type:'string',enum:['owner','developer']},limit:{type:'integer',minimum:1,maximum:100,default:50}}}}},async(req,reply)=>{
 if(req.user.role!=='admin')return reply.code(403).send({error:'Independent admin review required'});
 const values=[],where=[];
 if(req.query.status){values.push(req.query.status);where.push('d.status=,{schema:{body:{type:'object',additionalProperties:false,required:['status','evidenceReference'],properties:{status:{type:'string',enum:['paid','failed']},providerReference:{type:'string',minLength:3,maxLength:200},transactionHash:{type:'string',minLength:32,maxLength:120},evidenceReference:{type:'string',minLength:8,maxLength:500},failureCode:{type:'string',minLength:3,maxLength:80}}}}},async(req,reply)=>{
 if(req.user.role!=='admin')return reply.code(403).send({error:'Independent admin review required'});
 if(req.body.evidenceReference.trim().length<8)return reply.code(400).send({error:'Settlement evidence reference must contain at least 8 non-space characters'});
 if(req.body.status==='paid'&&req.body.providerReference!==undefined&&req.body.providerReference.trim().length<3)return reply.code(400).send({error:'Provider reference must contain at least 3 non-space characters'});
 if(req.body.status==='failed'&&(!req.body.failureCode||req.body.failureCode.trim().length<3))return reply.code(400).send({error:'A specific failure code and independently reconciled provider/bank evidence are required before releasing reserved payout funds'});
 if(req.body.status==='failed'&&req.body.failureCode.trim()!==req.body.failureCode)return reply.code(400).send({error:'Failure code must not contain surrounding whitespace'});
 if(req.body.status==='paid'&&req.body.transactionHash!==undefined&&req.body.transactionHash.trim()!==req.body.transactionHash)return reply.code(400).send({error:'Blockchain transaction hash must not contain surrounding whitespace'});
 let preverifiedCrypto=null;
 if(req.body.status==='paid'&&req.body.transactionHash){const checked=await verifyOwnerCryptoPayoutOnChain(req.params.id,req.body.transactionHash,req.user.id);if(!checked.ok)return reply.code(checked.status).send({error:checked.error,reason:checked.reason});preverifiedCrypto=checked;}
 let preverifiedPaypal=null;
 if(req.body.status==='paid'&&req.body.providerReference){
  const snapshot=(await pool.query("SELECT p.id,p.beneficiary_type,p.beneficiary_id,p.destination_id,p.amount_minor,p.currency,p.status,p.reviewed_by,p.execution_claimed_by,p.payout_provider,d.provider,d.destination_kind,d.payout_currency,d.payout_identifier_ciphertext,d.payout_identifier_fingerprint FROM marketplace_payout_requests p JOIN marketplace_payout_destinations d ON d.id=p.destination_id WHERE p.id=$1",[req.params.id])).rows[0];
  if(snapshot?.beneficiary_type==='owner'&&snapshot.provider==='paypal_business'&&snapshot.destination_kind==='paypal'){
   if(snapshot.status!=='processing'||snapshot.execution_claimed_by!==req.user.id||snapshot.reviewed_by===req.user.id)return reply.code(409).send({error:'A valid independent payout execution claim is required'});
   if(snapshot.payout_provider!==snapshot.provider||snapshot.currency!=='USD'||snapshot.payout_currency!=='USD'||!snapshot.payout_identifier_ciphertext||!snapshot.payout_identifier_fingerprint)return reply.code(409).send({error:'PayPal payout rail or destination is invalid'});
   let receiver;try{receiver=decryptPayoutIdentifier(snapshot.payout_identifier_ciphertext);}catch{return reply.code(503).send({error:'PayPal payout destination cannot be decrypted'});}
   try{
    const checked=await verifyPayPalPayoutBatch({batchId:req.body.providerReference,senderItemId:snapshot.id,receiver,amountMinor:Number(snapshot.amount_minor),currency:snapshot.currency});
    if(!checked.verified)return reply.code(409).send({error:'PayPal has not confirmed the exact payout item for this payout request as successful',reason:checked.reason});
    preverifiedPaypal={...checked,destinationId:snapshot.destination_id,beneficiaryId:snapshot.beneficiary_id,destinationFingerprint:snapshot.payout_identifier_fingerprint,amountMinor:String(snapshot.amount_minor),currency:snapshot.currency};
   }catch(error){req.log.warn({err:error},'PayPal payout verification unavailable');return reply.code(503).send({error:'PayPal Payouts API verification is unavailable; payout remains reserved'});}
  }
 }
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const payout=(await client.query("SELECT * FROM marketplace_payout_requests WHERE id=$1 FOR UPDATE",[req.params.id])).rows[0];
  if(!payout||payout.status!=='processing'){await client.query('ROLLBACK');return reply.code(409).send({error:'Payout must be claimed for execution before settlement'});}
  if(payout.execution_claimed_by!==req.user.id){await client.query('ROLLBACK');return reply.code(403).send({error:'Only the administrator holding the execution claim can settle this payout'});}
  if(preverifiedCrypto&&(payout.destination_id!==preverifiedCrypto.destinationId||String(payout.amount_minor)!==preverifiedCrypto.amountMinor||payout.currency!==preverifiedCrypto.currency||payout.payout_asset!==preverifiedCrypto.payoutAsset||payout.payout_network!==preverifiedCrypto.payoutNetwork||String(payout.payout_amount_units)!==preverifiedCrypto.payoutAmountUnits)){await client.query('ROLLBACK');return reply.code(409).send({error:'Payout details changed after blockchain verification; verify a new transaction'});}
  if(preverifiedPaypal&&(payout.destination_id!==preverifiedPaypal.destinationId||payout.beneficiary_id!==preverifiedPaypal.beneficiaryId||String(payout.amount_minor)!==preverifiedPaypal.amountMinor||payout.currency!==preverifiedPaypal.currency||payout.payout_provider!=='paypal_business')){await client.query('ROLLBACK');return reply.code(409).send({error:'Payout details changed after PayPal verification; verify the exact payout item again'});}
  if(payout.payout_provider==='wise_business'){await client.query('ROLLBACK');return reply.code(409).send({error:'Wise payouts are retired and cannot be newly settled; reconcile historical transfers separately'});}
  if(!['owner','developer'].includes(payout.beneficiary_type)){await client.query('ROLLBACK');return reply.code(409).send({error:'Unsupported payout beneficiary type'});}
  if(payout.reviewed_by===req.user.id){await client.query('ROLLBACK');return reply.code(403).send({error:'A different administrator must settle a payout approved by another administrator'});}
  let settlementReference=req.body.providerReference||null,verifiedTxHash=null;
  if(req.body.status==='paid'){
   if(payout.beneficiary_type==='owner'){
    const profile=(await client.query("SELECT entity_type,payout_kyc_status,merchant_verification_status FROM marketplace_owner_profiles WHERE owner_user_id=$1 FOR UPDATE",[payout.beneficiary_id])).rows[0];
    if(!profile||profile.entity_type!=='perseroan_perorangan'||profile.payout_kyc_status!=='verified'||profile.merchant_verification_status!=='verified'){await client.query('ROLLBACK');return reply.code(409).send({error:'Owner merchant KYC must remain verified at payout settlement'});}
    const destination=(await client.query("SELECT id,provider,destination_kind,payout_currency,payout_asset,payout_network,payout_identifier_ciphertext,payout_identifier_fingerprint,ownership_proof_method,ownership_proof_verified_at,status FROM marketplace_payout_destinations WHERE id=$1 AND beneficiary_type='owner' AND beneficiary_id=$2 FOR UPDATE",[payout.destination_id,payout.beneficiary_id])).rows[0];
    if(!destination||destination.status!=='verified'){await client.query('ROLLBACK');return reply.code(409).send({error:'Owner payout destination is no longer verified'});}
    if(preverifiedCrypto&&(destination.provider!==preverifiedCrypto.provider||destination.payout_identifier_fingerprint!==preverifiedCrypto.destinationFingerprint)){await client.query('ROLLBACK');return reply.code(409).send({error:'Crypto destination changed after on-chain verification; verify a new transaction'});}
    if(payout.currency==='IDR'){
     if(destination.provider!==payout.payout_provider||destination.destination_kind!=='bank'||destination.payout_currency!=='IDR'||!['bank_transfer'].includes(destination.provider)){await client.query('ROLLBACK');return reply.code(409).send({error:'Owner bank payout rail is no longer valid'});}
     if(!req.body.providerReference){await client.query('ROLLBACK');return reply.code(400).send({error:'Bank transfer reference is required'});}
     try{settlementReference=normalizeExternalReference(req.body.providerReference);}catch{await client.query('ROLLBACK');return reply.code(400).send({error:'Invalid bank transfer reference'});}
    }else if(payout.currency==='USD'&&destination.destination_kind==='payoneer'){
     if(process.env.PAYONEER_OUTGOING_PAYOUT_ENABLED!=='true'||destination.provider!==payout.payout_provider||destination.provider!=='payoneer_business'||destination.payout_currency!=='USD'||destination.payout_asset||destination.payout_network||destination.ownership_proof_method!=='manual_payoneer_payee_review'||!destination.ownership_proof_verified_at||payout.payout_asset){await client.query('ROLLBACK');return reply.code(409).send({error:'Payoneer Mass Payout payee or program eligibility is no longer valid'});}
     try{settlementReference=normalizeExternalReference(req.body.providerReference);}catch{await client.query('ROLLBACK');return reply.code(400).send({error:'Completed Payoneer payment/item reference is required; do not enter the shared batch ID'});}
    }else if(payout.currency==='USD'&&destination.destination_kind==='paypal'){
     if(destination.provider!==payout.payout_provider||destination.provider!=='paypal_business'||destination.payout_currency!=='USD'||destination.ownership_proof_method!=='manual_paypal_review'||!destination.ownership_proof_verified_at||payout.payout_asset){await client.query('ROLLBACK');return reply.code(409).send({error:'PayPal destination proof or payout currency is invalid'});}
     if(!preverifiedPaypal||payout.destination_id!==preverifiedPaypal.destinationId||payout.beneficiary_id!==preverifiedPaypal.beneficiaryId||preverifiedPaypal.destinationFingerprint!==destination.payout_identifier_fingerprint||preverifiedPaypal.amountMinor!==String(payout.amount_minor)||preverifiedPaypal.currency!==payout.currency){await client.query('ROLLBACK');return reply.code(409).send({error:'PayPal Payouts API did not verify this exact payout request, destination and amount'});}
     settlementReference=preverifiedPaypal.payoutItemId;
    }else if(payout.currency==='USD'&&destination.destination_kind==='crypto'&&payout.payout_asset){
     const rails={usdt_trc20:{asset:'USDT',network:'TRC20',decimals:6},usdt_bep20:{asset:'USDT',network:'BEP20',decimals:18},usdc_solana:{asset:'USDC',network:'SOLANA',decimals:6}};
     const rail=rails[destination.provider];
     if(!rail||destination.payout_asset!==rail.asset||destination.payout_network!==rail.network||payout.payout_asset!==rail.asset||payout.payout_network!==rail.network||destination.payout_currency!=='USD'||destination.ownership_proof_method!=='wallet_signature'||!destination.ownership_proof_verified_at||!payout.payout_amount_units||String(payout.payout_amount_units)!==amountMinorToTokenUnits(Number(payout.amount_minor),rail.decimals)){await client.query('ROLLBACK');return reply.code(409).send({error:'Crypto payout rail or wallet ownership proof is invalid'});}
     if(!req.body.transactionHash||!preverifiedCrypto){await client.query('ROLLBACK');return reply.code(400).send({error:'A verified outgoing blockchain transaction hash / signature is required'});}
     verifiedTxHash=preverifiedCrypto.transactionHash;settlementReference=preverifiedCrypto.transactionHash;
    }else{await client.query('ROLLBACK');return reply.code(409).send({error:'Owner payout currency does not match the selected destination rail'});}
   }else if(payout.beneficiary_type==='developer'){
    const profile=(await client.query("SELECT id,verification_status FROM developer_profiles WHERE id=$1 FOR UPDATE",[payout.beneficiary_id])).rows[0];
    if(!profile||profile.verification_status!=='verified'){await client.query('ROLLBACK');return reply.code(409).send({error:'Seller identity must remain verified at payout settlement'});}
    const destination=(await client.query("SELECT id,provider FROM marketplace_payout_destinations WHERE id=$1 AND beneficiary_type='developer' AND beneficiary_id=$2 AND status='verified' FOR UPDATE",[payout.destination_id,payout.beneficiary_id])).rows[0];
    if(!destination||destination.provider!==payout.payout_provider){await client.query('ROLLBACK');return reply.code(409).send({error:'Seller payout destination is no longer verified'});}
    if(!req.body.providerReference){await client.query('ROLLBACK');return reply.code(400).send({error:'Seller payout provider reference is required'});}
    try{settlementReference=normalizeExternalReference(req.body.providerReference);}catch{await client.query('ROLLBACK');return reply.code(400).send({error:'Invalid seller payout provider reference'});}
   }
  }
  const clearingId=await ensureBillingAccount(client,{type:'payout_clearing',currency:payout.currency,normalBalance:'credit'});
  if(req.body.status==='paid'){
   const cashId=await ensureBillingAccount(client,{type:'psp_clearing',ownerRef:providerClearingOwnerRef(payout.payout_provider),currency:payout.currency,normalBalance:'debit'});
   await postBalancedTransaction(client,{idempotencyKey:'payout-paid:'+payout.id,source:payout.beneficiary_type==='owner'?'owner_payout':'seller_payout',description:'Payout settled '+payout.id,metadata:{providerReference:settlementReference,payoutAsset:payout.payout_asset||null,payoutNetwork:payout.payout_network||null,transactionHash:verifiedTxHash},createdBy:req.user.id,postings:[{accountId:clearingId,debit:payout.amount_minor},{accountId:cashId,credit:payout.amount_minor}]});
   await client.query("UPDATE marketplace_payout_requests SET status='paid',provider_reference=$1,payout_transaction_hash=$2,payout_transaction_verified_at=CASE WHEN $2 IS NOT NULL THEN now() ELSE NULL END,settlement_evidence_reference=$3,settled_by=$4,processed_at=now() WHERE id=$5",[settlementReference,verifiedTxHash,req.body.evidenceReference,req.user.id,payout.id]);
  }else{
   // A typed failure code and free-text reference do not prove that no transfer occurred.
   // Keep reserved funds in payout_clearing until an independent provider/bank reconciliation resolves the outcome.
   await client.query("UPDATE marketplace_payout_requests SET status='reconciliation_hold',failure_code=$1,settlement_evidence_reference=$2,settled_by=$3,processed_at=now(),execution_claimed_by=NULL,execution_claimed_at=NULL WHERE id=$4",[req.body.failureCode,req.body.evidenceReference,req.user.id,payout.id]);
   await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.payout_failure_held','payout_request',$2,$3::jsonb)",[req.user.id,payout.id,JSON.stringify({failureCode:req.body.failureCode,evidenceReference:req.body.evidenceReference,requiresIndependentReconciliation:true,reservedFundsRetained:true})]);
   await client.query('COMMIT');
   return reply.code(202).send({id:payout.id,status:'reconciliation_hold',reconciliationRequired:true,reservedFundsRetained:true});
  }
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.payout_settled','payout_request',$2,$3::jsonb)",[req.user.id,req.params.id,JSON.stringify({status:req.body.status,providerReference:req.body.status==='paid'?settlementReference:null,providerBatchReference:preverifiedPaypal?.batchId||null,paypalTransactionId:preverifiedPaypal?.transactionId||null,paypalSenderItemId:preverifiedPaypal?.senderItemId||null,transactionHash:verifiedTxHash,evidenceReference:req.body.evidenceReference,failureCode:req.body.status==='failed'?(req.body.failureCode||'PAYOUT_FAILED'):null})]);
  await client.query('COMMIT');return {id:payout.id,status:req.body.status,transactionVerified:Boolean(verifiedTxHash)};
 }catch(error){await client.query('ROLLBACK');if(error.code==='23505')return reply.code(409).send({error:'Payout transaction hash or provider reference has already been used'});throw error;}finally{client.release();}
});

app.post('/api/v1/owner/settlement-accounts',{schema:{body:{type:'object',additionalProperties:false,required:['provider','payoutMethod','accountLabel','settlementCurrency'],properties:{provider:{type:'string',enum:['lemon_squeezy','payoneer_business']},payoutMethod:{type:'string',enum:['bank_transfer','paypal','receiving_account']},accountLabel:{type:'string',minLength:2,maxLength:120},externalAccountReference:{type:'string',maxLength:200},accountEmail:{type:'string',format:'email',maxLength:254},settlementCurrency:{type:'string',pattern:'^[A-Z]{3}$'}}}}},async(req,reply)=>{
 if(req.user.role!=='owner')return reply.code(403).send({error:'Owner role required'});
 if(req.body.provider==='payoneer_business'&&process.env.PAYONEER_RECEIVING_ACCOUNT_ENABLED!=='true')return reply.code(503).send({error:'Payoneer settlement account is disabled until receiving-account eligibility is confirmed'});
 const profile=(await pool.query("SELECT entity_type,merchant_verification_status FROM marketplace_owner_profiles WHERE owner_user_id=$1",[req.user.id])).rows[0];
 if(!profile||profile.entity_type!=='perseroan_perorangan'||profile.merchant_verification_status!=='verified')return reply.code(409).send({error:'Verified PT Perorangan merchant profile required'});
 if(req.body.provider==='lemon_squeezy'&&req.body.payoutMethod==='receiving_account')return reply.code(400).send({error:'Invalid Lemon Squeezy payout method'});
 if(req.body.provider==='payoneer_business'&&(req.body.payoutMethod!=='receiving_account'||req.body.settlementCurrency!=='USD'||String(req.body.externalAccountReference||'').trim().length<8||!req.body.accountEmail))return reply.code(400).send({error:'Payoneer Business settlement requires a USD receiving account reference and verified account email'});
 const {rows}=await pool.query("INSERT INTO marketplace_owner_settlement_accounts(owner_user_id,provider,payout_method,account_label,external_account_reference,account_email,settlement_currency) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(owner_user_id,provider,payout_method,settlement_currency) DO UPDATE SET account_label=EXCLUDED.account_label,external_account_reference=EXCLUDED.external_account_reference,account_email=EXCLUDED.account_email,eligibility_status='pending',verification_status='pending',updated_at=now() RETURNING id,provider,payout_method,account_label,external_account_reference,account_email,settlement_currency,eligibility_status,verification_status,created_at",[req.user.id,req.body.provider,req.body.payoutMethod,req.body.accountLabel.trim(),req.body.externalAccountReference||null,req.body.accountEmail||null,req.body.settlementCurrency]);
 return reply.code(201).send(rows[0]);
});
app.get('/api/v1/owner/settlement-accounts',async(req,reply)=>{
 if(req.user.role!=='owner')return reply.code(403).send({error:'Owner role required'});
 const accounts=(await pool.query("SELECT id,provider,payout_method,account_label,external_account_reference,account_email,settlement_currency,eligibility_status,verification_status,verified_at,review_note,created_at FROM marketplace_owner_settlement_accounts WHERE owner_user_id=$1 ORDER BY created_at DESC",[req.user.id])).rows;
 const settlements=(await pool.query("SELECT id,settlement_account_id,provider,external_payout_reference,gross_amount_minor,fee_amount_minor,net_amount_minor,currency,status,expected_arrival_at,settled_at,bank_statement_reference,evidence_reference,created_at FROM marketplace_owner_settlement_records WHERE owner_user_id=$1 ORDER BY created_at DESC LIMIT 100",[req.user.id])).rows;
 return {accounts,settlements};
});
app.get('/api/v1/admin/settlement-accounts',async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 if(req.user.role!=='admin')return reply.code(403).send({error:'Admin role required'});
 const status=String(req.query.status||'pending');
 const where=status==='all'?'':"WHERE a.eligibility_status='pending' OR a.verification_status='pending'";
 const {rows}=await pool.query("SELECT a.id,a.owner_user_id,p.legal_name,p.company_name,a.provider,a.payout_method,a.settlement_currency,a.account_label,a.external_account_reference,a.account_email,a.eligibility_status,a.verification_status,a.review_note,a.created_at FROM marketplace_owner_settlement_accounts a LEFT JOIN marketplace_owner_profiles p ON p.owner_user_id=a.owner_user_id "+where+" ORDER BY a.created_at ASC LIMIT 200");
 return {items:rows,payoneerReceivingAccountEnabled:process.env.PAYONEER_RECEIVING_ACCOUNT_ENABLED==='true'};
});
app.post('/api/v1/admin/settlement-accounts/:id/review',{schema:{body:{type:'object',additionalProperties:false,required:['eligibilityStatus','verificationStatus','note'],properties:{eligibilityStatus:{type:'string',enum:['eligible','ineligible','disabled']},verificationStatus:{type:'string',enum:['verified','rejected']},note:{type:'string',minLength:8,maxLength:500}}}}},async(req,reply)=>{
 if(req.user.role!=='admin')return reply.code(403).send({error:'Independent admin review required'});
 if(req.body.eligibilityStatus==='eligible'&&req.body.verificationStatus!=='verified')return reply.code(400).send({error:'Eligible accounts must be independently verified'});
 const existingAccount=(await pool.query("SELECT provider FROM marketplace_owner_settlement_accounts WHERE id=$1",[req.params.id])).rows[0];
 if(!existingAccount)return reply.code(404).send({error:'Settlement account not found'});
 if(existingAccount.provider==='wise_business'&&(req.body.eligibilityStatus==='eligible'||req.body.verificationStatus==='verified'))return reply.code(409).send({error:'Wise settlement accounts are retired and cannot be reactivated'});
 if(existingAccount.provider==='payoneer_business'&&req.body.eligibilityStatus==='eligible'&&process.env.PAYONEER_RECEIVING_ACCOUNT_ENABLED!=='true')return reply.code(503).send({error:'Payoneer receiving-account eligibility is not enabled'});
 const result=await pool.query("UPDATE marketplace_owner_settlement_accounts SET eligibility_status=$1,verification_status=$2,verified_at=CASE WHEN $2='verified' THEN now() ELSE NULL END,review_note=$3,updated_at=now() WHERE id=$4 RETURNING id,provider,eligibility_status,verification_status,verified_at",[req.body.eligibilityStatus,req.body.verificationStatus,req.body.note||null,req.params.id]);
 if(!result.rowCount)return reply.code(404).send({error:'Settlement account not found'});
 await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.settlement_account_reviewed','owner_settlement_account',$2,$3::jsonb)",[req.user.id,req.params.id,JSON.stringify({eligibilityStatus:req.body.eligibilityStatus,verificationStatus:req.body.verificationStatus,note:req.body.note||null})]);
 return result.rows[0];
});
app.post('/api/v1/admin/settlement-records',{schema:{body:{type:'object',additionalProperties:false,required:['settlementAccountId','externalPayoutReference','grossAmountMinor','feeAmountMinor','netAmountMinor','currency','idempotencyKey'],properties:{settlementAccountId:{type:'string',format:'uuid'},externalPayoutReference:{type:'string',minLength:2,maxLength:200},grossAmountMinor:{type:'integer',minimum:1,maximum:9007199254740991},feeAmountMinor:{type:'integer',minimum:0,maximum:9007199254740991},netAmountMinor:{type:'integer',minimum:1,maximum:9007199254740991},currency:{type:'string',pattern:'^[A-Z]{3}$'},idempotencyKey:{type:'string',minLength:8,maxLength:200},expectedArrivalAt:{type:'string',format:'date-time'},evidenceReference:{type:'string',maxLength:500}}}}},async(req,reply)=>{
 if(req.user.role!=='admin')return reply.code(403).send({error:'Admin role required'});
 if(req.body.grossAmountMinor-req.body.feeAmountMinor!==req.body.netAmountMinor)return reply.code(400).send({error:'Net settlement must equal gross less fees'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const account=(await client.query("SELECT id,owner_user_id,provider,settlement_currency,eligibility_status,verification_status FROM marketplace_owner_settlement_accounts WHERE id=$1 FOR UPDATE",[req.body.settlementAccountId])).rows[0];
  if(!account){await client.query('ROLLBACK');return reply.code(404).send({error:'Settlement account not found'});}
  if(account.provider==='wise_business'){await client.query('ROLLBACK');return reply.code(409).send({error:'Wise is retired; no new settlement records can be created for historical Wise accounts'});}
  if(account.eligibility_status!=='eligible'||account.verification_status!=='verified'){await client.query('ROLLBACK');return reply.code(409).send({error:'Settlement account is not eligible and verified'});}
  if(account.settlement_currency!==req.body.currency){await client.query('ROLLBACK');return reply.code(400).send({error:'Settlement currency mismatch'});}
  const {rows}=await client.query("INSERT INTO marketplace_owner_settlement_records(owner_user_id,settlement_account_id,provider,external_payout_reference,gross_amount_minor,fee_amount_minor,net_amount_minor,currency,status,expected_arrival_at,evidence_reference,idempotency_key,recorded_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'reported',$9,$10,$11,$12) ON CONFLICT(idempotency_key) DO NOTHING RETURNING id,provider,external_payout_reference,gross_amount_minor,fee_amount_minor,net_amount_minor,currency,status,created_at",[account.owner_user_id,account.id,account.provider,req.body.externalPayoutReference,req.body.grossAmountMinor,req.body.feeAmountMinor,req.body.netAmountMinor,req.body.currency,req.body.expectedArrivalAt||null,req.body.evidenceReference||null,req.body.idempotencyKey,req.user.id]);
  if(!rows[0]){await client.query('ROLLBACK');return reply.code(409).send({error:'Duplicate settlement record or idempotency key'});}
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.settlement_recorded','owner_settlement_record',$2,$3::jsonb)",[req.user.id,rows[0].id,JSON.stringify({provider:account.provider,externalPayoutReference:req.body.externalPayoutReference,netAmountMinor:req.body.netAmountMinor,currency:req.body.currency})]);
  await client.query('COMMIT');return reply.code(201).send(rows[0]);
 }catch(error){await client.query('ROLLBACK');if(error.code==='23505')return reply.code(409).send({error:'Settlement provider reference or idempotency key already exists'});throw error;}finally{client.release();}
});
app.post('/api/v1/admin/settlement-records/:id/reconcile',{schema:{body:{type:'object',additionalProperties:false,required:['bankStatementReference'],properties:{bankStatementReference:{type:'string',minLength:3,maxLength:200},settledAt:{type:'string',format:'date-time'}}}}},async(req,reply)=>{
 if(req.user.role!=='admin')return reply.code(403).send({error:'Independent admin reconciliation required'});
 const bankReference=String(req.body.bankStatementReference||'').trim();
 if(bankReference.length<3)return reply.code(400).send({error:'A non-empty bank statement line reference is required'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const record=(await client.query("SELECT * FROM marketplace_owner_settlement_records WHERE id=$1 FOR UPDATE",[req.params.id])).rows[0];
  if(!record||!['reported','in_transit'].includes(record.status)){await client.query('ROLLBACK');return reply.code(409).send({error:'Settlement record is not reconcilable'});}
  await client.query("SELECT pg_advisory_xact_lock(hashtext('owner-settlement'),hashtext($1))",[record.owner_user_id]);
  const account=(await client.query("SELECT id,owner_user_id,provider,settlement_currency,eligibility_status,verification_status FROM marketplace_owner_settlement_accounts WHERE id=$1 FOR UPDATE",[record.settlement_account_id])).rows[0];
  if(!account||account.owner_user_id!==record.owner_user_id||account.provider!==record.provider||account.settlement_currency!==record.currency||account.eligibility_status!=='eligible'||account.verification_status!=='verified'){
   await client.query('ROLLBACK');return reply.code(409).send({error:'Provider settlement account must remain eligible, verified and currency-matched'});
  }
  const gross=BigInt(record.gross_amount_minor),fee=BigInt(record.fee_amount_minor),net=BigInt(record.net_amount_minor);
  if(gross<=0n||fee<0n||gross-fee!==net||net<=0n){await client.query('ROLLBACK');return reply.code(409).send({error:'Settlement gross, fee and net amounts are inconsistent'});}
  const providerRef=providerClearingOwnerRef(record.provider);
  const clearingId=await ensureBillingAccount(client,{type:'psp_clearing',ownerRef:providerRef,currency:record.currency,normalBalance:'debit'});
  const bankId=await ensureBillingAccount(client,{type:'bank_cash',ownerRef:record.owner_user_id,currency:record.currency,normalBalance:'debit'});
  const clearingBalance=BigInt(await getBillingBalance(client,{type:'psp_clearing',ownerRef:providerRef,currency:record.currency}));
  if(clearingBalance<gross){await client.query('ROLLBACK');return reply.code(409).send({error:'Insufficient verified provider clearing balance; do not reconcile funds that have not been received'});}
  const postings=[{accountId:bankId,debit:net},{accountId:clearingId,credit:gross}];
  if(fee>0n){
   const feeId=await ensureBillingAccount(client,{type:'provider_fee_expense',ownerRef:providerRef,currency:record.currency,normalBalance:'debit'});
   postings.splice(1,0,{accountId:feeId,debit:fee});
  }
  await postBalancedTransaction(client,{idempotencyKey:'settlement-reconciled:'+record.id,source:'provider_settlement',description:'Provider settlement reconciled to PT bank account',metadata:{provider:record.provider,externalPayoutReference:record.external_payout_reference,grossAmountMinor:String(gross),feeAmountMinor:String(fee),netAmountMinor:String(net),bankStatementReference:bankReference},createdBy:req.user.id,postings});
  await client.query("UPDATE marketplace_owner_settlement_records SET status='reconciled',bank_statement_reference=$1,settled_at=$2,updated_at=now() WHERE id=$3",[bankReference,req.body.settledAt||new Date().toISOString(),record.id]);
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.settlement_reconciled','owner_settlement_record',$2,$3::jsonb)",[req.user.id,req.params.id,JSON.stringify({provider:record.provider,grossAmountMinor:String(gross),feeAmountMinor:String(fee),netAmountMinor:String(net),bankStatementReference:bankReference})]);
  await client.query('COMMIT');return {id:record.id,status:'reconciled',grossAmountMinor:String(gross),feeAmountMinor:String(fee),netAmountMinor:String(net)};
 }catch(error){await client.query('ROLLBACK');if(error.code==='23505')return reply.code(409).send({error:'Bank statement reference has already been used for another settlement'});throw error;}finally{client.release();}
});
app.post('/api/v1/integrations/lemon-squeezy/buyer-webhook',{config:{rawBody:true}},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const secret=process.env.LEMON_SQUEEZY_WEBHOOK_SECRET||'';
 if(!verifyLemonSqueezyWebhook(req.rawBody,req.headers['x-signature'],secret))return reply.code(401).send({error:'Invalid Lemon Squeezy webhook signature'});
 let body;try{body=JSON.parse(req.rawBody);}catch{return reply.code(400).send({error:'Invalid webhook JSON'});}
 const eventName=body?.meta?.event_name,headerEvent=String(req.headers['x-event-name']||'');
 if(typeof eventName!=='string'||!eventName||eventName.length>100||headerEvent!==eventName)return reply.code(400).send({error:'Webhook event header does not match the signed payload'});
 const hash=providerWebhookPayloadHash(req.rawBody),eventId=settlementEventIdentity('lemon_squeezy',body,null,hash);
 if(!eventId)return reply.code(400).send({error:'Missing Lemon Squeezy event identity'});
 if(eventName!=='order_created'){
  const refundEvents=['order_refunded','subscription_payment_refunded','dispute_created','dispute_resolved'];
  const resourceId=String(body?.data?.id||''),resourceType=String(body?.data?.type||'');
  const eventAttributes=body?.data?.attributes||{};
  const linkedOrderId=resourceType==='orders'?resourceId:String(eventAttributes.order_id||eventAttributes.order?.data?.id||'');
  const storeMatches=Boolean(process.env.LEMON_SQUEEZY_STORE_ID)&&String(eventAttributes.store_id||'')===String(process.env.LEMON_SQUEEZY_STORE_ID);
  const modeMatches=typeof eventAttributes.test_mode==='boolean'&&eventAttributes.test_mode===(process.env.LEMON_SQUEEZY_TEST_MODE==='true');
  const requiresPaymentReview=refundEvents.includes(eventName)&&/^[0-9]{1,24}$/.test(linkedOrderId)&&storeMatches&&modeMatches;
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   let linkedIntent=null;
   const customIntentId=String(body?.meta?.custom_data?.wallet_topup_intent_id||'');
   // Read only to discover the wallet lock key. Acquire the wallet lock before
   // taking the intent row lock so a concurrent Buyer debit cannot slip
   // between a refund event and its durable hold.
   if(/^[0-9a-f-]{36}$/i.test(customIntentId))linkedIntent=(await client.query("SELECT * FROM marketplace_alt_payment_intents WHERE id=$1 AND payment_method='lemon_squeezy'",[customIntentId])).rows[0];
   if(!linkedIntent&&requiresPaymentReview)linkedIntent=(await client.query("SELECT * FROM marketplace_alt_payment_intents WHERE payment_method='lemon_squeezy' AND transaction_reference=$1",[linkedOrderId])).rows[0];
   let walletHoldCreated=false;
   const canBindUnclaimedOrder=linkedIntent&&!linkedIntent.transaction_reference&&['pending','awaiting_payment','manual_review'].includes(linkedIntent.status);
   if(linkedIntent&&requiresPaymentReview&&(String(linkedIntent.transaction_reference||'')===linkedOrderId||canBindUnclaimedOrder)){
    await lockBuyerWalletForException(client,linkedIntent.customer_id,linkedIntent.wallet_currency||'USD');
    linkedIntent=(await client.query("SELECT * FROM marketplace_alt_payment_intents WHERE id=$1 AND payment_method='lemon_squeezy' FOR UPDATE",[linkedIntent.id])).rows[0];
    const orderStillMatches=linkedIntent&&(String(linkedIntent.transaction_reference||'')===linkedOrderId||(!linkedIntent.transaction_reference&&['pending','awaiting_payment','manual_review'].includes(linkedIntent.status)));
    if(orderStillMatches){
     await client.query("UPDATE marketplace_alt_payment_intents SET status='manual_review',transaction_reference=COALESCE(transaction_reference,$2),updated_at=now() WHERE id=$1 AND status IN ('pending','paid','awaiting_payment','manual_review')",[linkedIntent.id,linkedOrderId]);
     await client.query("INSERT INTO marketplace_alt_payment_events(payment_intent_id,provider,external_event_id,payload_hash,verification_method,verification_status) VALUES($1,'lemon_squeezy',$2,$3,'lemon_squeezy_webhook','pending') ON CONFLICT(provider,external_event_id) DO NOTHING",[linkedIntent.id,eventId,hash]);
     const holdInsert=await client.query("INSERT INTO marketplace_wallet_payment_holds(customer_id,payment_intent_id,provider,external_event_id,currency,amount_minor,reason,status) VALUES($1,$2,'lemon_squeezy',$3,$4,$5,$6,'active') ON CONFLICT(provider,external_event_id) DO NOTHING RETURNING id",[linkedIntent.customer_id,linkedIntent.id,eventId,linkedIntent.wallet_currency||'USD',linkedIntent.amount_minor,eventName]);
     walletHoldCreated=Boolean(holdInsert.rowCount);
    }
   }
   const webhookInsert=await client.query("INSERT INTO marketplace_provider_webhook_events(provider,external_event_id,event_type,payload_hash,signature_scheme,signature_valid,processing_status,related_order_id) VALUES('lemon_squeezy',$1,$2,$3,'hmac_sha256',true,'manual_review',$4) ON CONFLICT(provider,external_event_id) DO NOTHING RETURNING id",[eventId,eventName,hash,requiresPaymentReview?linkedOrderId:null]);
   if(!webhookInsert.rowCount){
    const priorWebhook=(await client.query("SELECT payload_hash,event_type FROM marketplace_provider_webhook_events WHERE provider='lemon_squeezy' AND external_event_id=$1 FOR UPDATE",[eventId])).rows[0];
    const incoming=Buffer.from(hash,'hex'),stored=Buffer.from(priorWebhook?.payload_hash||'','hex');
    if(!priorWebhook||priorWebhook.event_type!==eventName||incoming.length!==stored.length||!timingSafeEqual(incoming,stored)){await client.query('ROLLBACK');return reply.code(409).send({error:'Lemon Squeezy event identity was reused with a different payload'});}
   }
   await client.query('COMMIT');return {accepted:true,processing:'manual_review',walletHoldCreated};
  }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
 }
 const orderId=String(body?.data?.id||''),intentId=String(body?.meta?.custom_data?.wallet_topup_intent_id||'');
 if(!/^[0-9]{1,24}$/.test(orderId)||!/^[0-9a-f-]{36}$/i.test(intentId))return reply.code(400).send({error:'Invalid Lemon Squeezy order or payment intent reference'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const intent=(await client.query("SELECT * FROM marketplace_alt_payment_intents WHERE id=$1 FOR UPDATE",[intentId])).rows[0];
  if(!intent||intent.payment_method!=='lemon_squeezy'){await client.query('ROLLBACK');return {accepted:true,processing:'manual_review',reason:'payment_intent_not_found'};}
  const priorRefundEvents=(await client.query("SELECT external_event_id,event_type,payload_hash FROM marketplace_provider_webhook_events WHERE provider='lemon_squeezy' AND related_order_id=$1 AND event_type IN ('order_refunded','subscription_payment_refunded','dispute_created','dispute_resolved') ORDER BY external_event_id ASC FOR UPDATE",[orderId])).rows;
  if(priorRefundEvents.length){
   await lockBuyerWalletForException(client,intent.customer_id,intent.wallet_currency||'USD');
   await client.query("UPDATE marketplace_alt_payment_intents SET status='manual_review',transaction_reference=COALESCE(transaction_reference,$2),updated_at=now() WHERE id=$1",[intent.id,orderId]);
   let walletHoldCreated=false;
   for(const priorEvent of priorRefundEvents){
    await client.query("INSERT INTO marketplace_alt_payment_events(payment_intent_id,provider,external_event_id,payload_hash,verification_method,verification_status) VALUES($1,'lemon_squeezy',$2,$3,'lemon_squeezy_webhook','pending') ON CONFLICT(provider,external_event_id) DO NOTHING",[intent.id,priorEvent.external_event_id,priorEvent.payload_hash]);
    const holdInsert=await client.query("INSERT INTO marketplace_wallet_payment_holds(customer_id,payment_intent_id,provider,external_event_id,currency,amount_minor,reason,status) VALUES($1,$2,'lemon_squeezy',$3,$4,$5,$6,'active') ON CONFLICT(provider,external_event_id) DO NOTHING RETURNING id",[intent.customer_id,intent.id,priorEvent.external_event_id,intent.wallet_currency||'USD',intent.amount_minor,priorEvent.event_type]);
    walletHoldCreated=walletHoldCreated||Boolean(holdInsert.rowCount);
   }
   await client.query('COMMIT');return {accepted:true,processing:'manual_review',reason:'prior_refund_or_dispute_exception',walletHoldCreated};
  }
  const prior=(await client.query("SELECT payment_intent_id,payload_hash FROM marketplace_alt_payment_events WHERE provider='lemon_squeezy' AND external_event_id=$1 FOR UPDATE",[orderId])).rows[0];
  if(prior){
   if(String(prior.payment_intent_id)!==String(intent.id)||prior.payload_hash!==hash){await client.query('ROLLBACK');return reply.code(409).send({error:'Lemon Squeezy order identity was reused with a different payment intent or payload'});}
   if(intent.status==='paid'&&String(intent.transaction_reference)===orderId){await client.query('COMMIT');return {accepted:true,duplicate:true,status:'paid'};}
  }
  const testMode=process.env.LEMON_SQUEEZY_TEST_MODE==='true';
  const valid=validateLemonSqueezyWalletOrder(body,{storeId:process.env.LEMON_SQUEEZY_STORE_ID,variantId:process.env.LEMON_SQUEEZY_VARIANT_ID,amountMinor:Number(intent.amount_minor),intentId:intent.id,testMode});
  if(!valid.ok||!['pending','awaiting_payment'].includes(intent.status)||new Date(intent.expires_at).getTime()<Date.now()){
   if(['pending','awaiting_payment'].includes(intent.status))await client.query("UPDATE marketplace_alt_payment_intents SET status='manual_review',updated_at=now() WHERE id=$1",[intent.id]);
   await client.query("INSERT INTO marketplace_alt_payment_events(payment_intent_id,provider,external_event_id,payload_hash,verification_method,verification_status) VALUES($1,'lemon_squeezy',$2,$3,'lemon_squeezy_webhook','pending') ON CONFLICT(provider,external_event_id) DO NOTHING",[intent.id,orderId,hash]);
   await client.query('COMMIT');return {accepted:true,processing:'manual_review',reason:valid.reason||'intent_not_active'};
  }
  if(prior){await client.query('ROLLBACK');return reply.code(409).send({error:'Lemon Squeezy order was already associated with another processing attempt'});}
  const walletId=await ensureBillingAccount(client,{type:'buyer_wallet',ownerRef:intent.customer_id,currency:'USD',normalBalance:'credit'});
  const clearingId=await ensureBillingAccount(client,{type:'psp_clearing',ownerRef:providerClearingOwnerRef('lemon_squeezy'),currency:'USD',normalBalance:'debit'});
  await postBalancedTransaction(client,{idempotencyKey:'alt-wallet-topup:'+intent.id,source:'wallet_topup',description:'Lemon Squeezy wallet top-up',metadata:{provider:'lemon_squeezy',orderId,checkoutId:intent.provider_reference},postings:[{accountId:clearingId,debit:intent.amount_minor},{accountId:walletId,credit:intent.amount_minor}]});
  await client.query("INSERT INTO marketplace_alt_payment_events(payment_intent_id,provider,external_event_id,payload_hash,verification_method,verification_status) VALUES($1,'lemon_squeezy',$2,$3,'lemon_squeezy_webhook','verified')",[intent.id,orderId,hash]);
  await client.query("UPDATE marketplace_alt_payment_intents SET status='paid',transaction_reference=$1,paid_at=now(),updated_at=now() WHERE id=$2",[orderId,intent.id]);
  await client.query('COMMIT');return {accepted:true,status:'paid',walletCurrency:'USD',amountMinor:intent.amount_minor};
 }catch(error){await client.query('ROLLBACK');if(error.code==='23505')return reply.code(409).send({error:'Lemon Squeezy order has already been claimed'});throw error;}finally{client.release();}
});
app.get('/api/v1/admin/wallet-payments',async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 if(req.user.role!=='admin')return reply.code(403).send({error:'Admin role required'});
 await pool.query("UPDATE marketplace_alt_payment_intents SET status='expired',updated_at=now() WHERE payment_method='payoneer_transfer' AND status='awaiting_payment' AND expires_at<=now()");
 const {rows}=await pool.query("SELECT i.id,i.customer_id,c.email AS customer_email,i.wallet_currency,i.amount_minor,i.asset_code,i.asset_amount,i.provider_reference,i.status,i.expires_at,i.created_at,e.external_event_id AS late_transfer_reference,e.verification_status AS late_transfer_status FROM marketplace_alt_payment_intents i JOIN marketplace_customers c ON c.id=i.customer_id LEFT JOIN LATERAL (SELECT external_event_id,verification_status FROM marketplace_alt_payment_events WHERE payment_intent_id=i.id AND provider='payoneer_transfer' ORDER BY created_at DESC LIMIT 1) e ON true WHERE i.payment_method='payoneer_transfer' AND i.status IN ('awaiting_payment','expired','manual_review') ORDER BY i.created_at ASC LIMIT 100");
 return {items:rows};
});
app.post('/api/v1/admin/wallet-payments/:id/confirm',{schema:{body:{type:'object',additionalProperties:false,required:['bankStatementReference','payerApprovalReference','note'],properties:{bankStatementReference:{type:'string',minLength:3,maxLength:200},payerApprovalReference:{type:'string',minLength:3,maxLength:200},note:{type:'string',minLength:8,maxLength:500}}}}},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 if(req.user.role!=='admin')return reply.code(403).send({error:'Independent admin confirmation required'});
 if(process.env.PAYONEER_RECEIVING_ACCOUNT_ENABLED!=='true')return reply.code(503).send({error:'Payoneer receiving-account credits are disabled pending provider eligibility confirmation'});
 const bankReferenceRaw=String(req.body.bankStatementReference||'');
 let bankReference;try{bankReference=normalizeExternalReference(bankReferenceRaw);}catch{return reply.code(400).send({error:'Invalid bank statement reference'});}
 const payerApprovalReference=String(req.body.payerApprovalReference||'').normalize('NFKC').trim();
 const note=String(req.body.note||'').normalize('NFKC').trim();
 if(payerApprovalReference.length<3||note.length<8)return reply.code(400).send({error:'Independent payer approval reference and review note are required'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const intent=(await client.query("SELECT * FROM marketplace_alt_payment_intents WHERE id=$1 FOR UPDATE",[req.params.id])).rows[0];
  if(!intent||intent.payment_method!=='payoneer_transfer'||intent.status!=='awaiting_payment'){await client.query('ROLLBACK');return reply.code(409).send({error:'Payoneer transfer intent is not awaiting confirmation'});}
  if(new Date(intent.expires_at).getTime()<=Date.now()){
   await client.query("UPDATE marketplace_alt_payment_intents SET status='expired',updated_at=now() WHERE id=$1",[intent.id]);
   await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.payoneer_late_transfer_required','wallet_payment_intent',$2,$3::jsonb)",[req.user.id,intent.id,JSON.stringify({reason:'expired_before_admin_confirmation',bankStatementReference:bankReference})]);
   await client.query('COMMIT');return reply.code(409).send({error:'Payoneer transfer intent expired; use the late-transfer evidence review. No wallet credit was made.'});
  }
  await client.query("SELECT pg_advisory_xact_lock(hashtext('payoneer-bank-statement-reference'),hashtext($1))",[bankReference]);
  const reservedEvent=await client.query("INSERT INTO marketplace_alt_payment_events(payment_intent_id,provider,external_event_id,payload_hash,verification_method,verification_status) VALUES($1,'payoneer_transfer',$2,$3,'manual_bank_review','verified') ON CONFLICT(provider,external_event_id) DO NOTHING RETURNING payment_intent_id",[intent.id,bankReference,createHash('sha256').update(bankReference).digest('hex')]);
  if(!reservedEvent.rowCount){await client.query('ROLLBACK');return reply.code(409).send({error:'Payoneer bank statement reference has already been used'});}
  const walletId=await ensureBillingAccount(client,{type:'buyer_wallet',ownerRef:intent.customer_id,currency:'IDR',normalBalance:'credit'});
  const clearingId=await ensureBillingAccount(client,{type:'psp_clearing',ownerRef:providerClearingOwnerRef('payoneer_transfer'),currency:'IDR',normalBalance:'debit'});
  await postBalancedTransaction(client,{idempotencyKey:'alt-wallet-topup:'+intent.id,source:'wallet_topup',description:'Payoneer bank transfer wallet top-up',metadata:{bankStatementReference:bankReference,payerApprovalReference,note},createdBy:req.user.id,postings:[{accountId:clearingId,debit:intent.amount_minor},{accountId:walletId,credit:intent.amount_minor}]});
  await client.query("UPDATE marketplace_alt_payment_intents SET status='paid',transaction_reference=$1,paid_at=now(),updated_at=now() WHERE id=$2",[bankReference,intent.id]);
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.payoneer_transfer_confirmed','wallet_payment_intent',$2,$3::jsonb)",[req.user.id,intent.id,JSON.stringify({bankStatementReference:bankReference,payerApprovalReference,note})]);
  await client.query('COMMIT');return {id:intent.id,status:'paid'};
 }catch(error){await client.query('ROLLBACK');if(error.code==='23505')return reply.code(409).send({error:'Bank statement reference has already been used'});throw error;}finally{client.release();}
});
app.post('/api/v1/admin/wallet-payments/:id/late-review',{schema:{body:{type:'object',additionalProperties:false,required:['bankStatementReference','payerApprovalReference','note'],properties:{bankStatementReference:{type:'string',minLength:3,maxLength:200},payerApprovalReference:{type:'string',minLength:3,maxLength:200},note:{type:'string',minLength:8,maxLength:500}}}}},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 if(req.user.role!=='admin')return reply.code(403).send({error:'Independent admin review required'});
 if(process.env.PAYONEER_RECEIVING_ACCOUNT_ENABLED!=='true')return reply.code(503).send({error:'Payoneer receiving-account review is disabled'});
 let bankReference;try{bankReference=normalizeExternalReference(req.body.bankStatementReference);}catch{return reply.code(400).send({error:'Invalid bank statement reference'});}
 const payerApprovalReference=String(req.body.payerApprovalReference||'').normalize('NFKC').trim();
 const note=String(req.body.note||'').normalize('NFKC').trim();
 if(payerApprovalReference.length<3||note.length<8)return reply.code(400).send({error:'Independent payer approval reference and review note are required'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const intent=(await client.query("SELECT * FROM marketplace_alt_payment_intents WHERE id=$1 FOR UPDATE",[req.params.id])).rows[0];
  if(!intent||intent.payment_method!=='payoneer_transfer'){await client.query('ROLLBACK');return reply.code(404).send({error:'Payoneer transfer intent not found'});}
  if(intent.status==='awaiting_payment'&&new Date(intent.expires_at).getTime()<=Date.now()){
   await client.query("UPDATE marketplace_alt_payment_intents SET status='expired',updated_at=now() WHERE id=$1",[intent.id]);intent.status='expired';
  }
  if(!['expired','manual_review'].includes(intent.status)){await client.query('ROLLBACK');return reply.code(409).send({error:'Late-transfer evidence can only be recorded for expired or manual-review intents'});}
  await client.query("SELECT pg_advisory_xact_lock(hashtext('payoneer-bank-statement-reference'),hashtext($1))",[bankReference]);
  const inserted=await client.query("INSERT INTO marketplace_alt_payment_events(payment_intent_id,provider,external_event_id,payload_hash,verification_method,verification_status) VALUES($1,'payoneer_transfer',$2,$3,'manual_bank_review','pending') ON CONFLICT(provider,external_event_id) DO NOTHING RETURNING id",[intent.id,bankReference,createHash('sha256').update(bankReference).digest('hex')]);
  if(!inserted.rowCount){
   const prior=(await client.query("SELECT payment_intent_id,verification_status FROM marketplace_alt_payment_events WHERE provider='payoneer_transfer' AND external_event_id=$1 FOR UPDATE",[bankReference])).rows[0];
   if(prior?.payment_intent_id===intent.id&&prior.verification_status==='pending'){await client.query('COMMIT');return {id:intent.id,status:'manual_review',credited:false,duplicate:true};}
   await client.query('ROLLBACK');return reply.code(409).send({error:'Payoneer statement reference has already been recorded'});
  }
  await client.query("UPDATE marketplace_alt_payment_intents SET status='manual_review',updated_at=now() WHERE id=$1",[intent.id]);
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.payoneer_late_transfer_recorded','wallet_payment_intent',$2,$3::jsonb)",[req.user.id,intent.id,JSON.stringify({bankStatementReference:bankReference,payerApprovalReference,note,credited:false})]);
  await client.query('COMMIT');return {id:intent.id,status:'manual_review',credited:false};
 }catch(error){await client.query('ROLLBACK');if(error.code==='23505')return reply.code(409).send({error:'Payoneer statement reference has already been recorded'});throw error;}finally{client.release();}
});
app.get('/api/v1/admin/wallet-payment-holds',async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 if(req.user.role!=='admin')return reply.code(403).send({error:'Admin access required'});
 const items=(await pool.query("SELECT h.id,h.customer_id,c.email,h.payment_intent_id,h.provider,h.external_event_id,h.currency,h.amount_minor,h.reason,h.status,h.created_at FROM marketplace_wallet_payment_holds h JOIN marketplace_customers c ON c.id=h.customer_id WHERE h.status='active' ORDER BY h.created_at ASC LIMIT 200")).rows;
 const unlinkedEvents=(await pool.query("SELECT e.external_event_id,e.event_type,e.processing_status FROM marketplace_provider_webhook_events e WHERE e.provider='lemon_squeezy' AND e.processing_status='manual_review' AND e.event_type IN ('order_refunded','subscription_payment_refunded','dispute_created','dispute_resolved') AND NOT EXISTS(SELECT 1 FROM marketplace_wallet_payment_holds h WHERE h.provider=e.provider AND h.external_event_id=e.external_event_id) AND NOT EXISTS(SELECT 1 FROM marketplace_wallet_payment_exception_reviews r WHERE r.provider=e.provider AND r.external_event_id=e.external_event_id) ORDER BY e.external_event_id ASC LIMIT 100")).rows;
 return {items,unlinkedEvents};
});
app.post('/api/v1/admin/wallet-payment-exceptions/:eventId/resolve',{schema:{params:{type:'object',additionalProperties:false,required:['eventId'],properties:{eventId:{type:'string',minLength:1,maxLength:255}}},body:{type:'object',additionalProperties:false,required:['resolutionReference','resolutionNote'],properties:{resolutionReference:{type:'string',minLength:3,maxLength:500,pattern:'.*\\S.*'},resolutionNote:{type:'string',minLength:8,maxLength:1000,pattern:'.*\\S.*'}}}}},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 if(req.user.role!=='admin')return reply.code(403).send({error:'Admin access required'});
 if(req.body.resolutionReference.trim().length<3||req.body.resolutionNote.trim().length<8)return reply.code(400).send({error:'Resolution reference must contain 3 characters and note must contain 8 characters after trimming'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const event=(await client.query("SELECT * FROM marketplace_provider_webhook_events WHERE provider='lemon_squeezy' AND external_event_id=$1 AND event_type IN ('order_refunded','subscription_payment_refunded','dispute_created','dispute_resolved') AND processing_status='manual_review' FOR UPDATE",[req.params.eventId])).rows[0];
  if(!event){await client.query('ROLLBACK');return reply.code(404).send({error:'Unlinked provider exception not found or already resolved'});}
  const hold=(await client.query("SELECT id FROM marketplace_wallet_payment_holds WHERE provider='lemon_squeezy' AND external_event_id=$1",[req.params.eventId])).rows[0];
  if(hold){await client.query('ROLLBACK');return reply.code(409).send({error:'This provider event has a linked wallet hold; resolve the hold instead'});}
  const inserted=await client.query("INSERT INTO marketplace_wallet_payment_exception_reviews(provider,external_event_id,event_type,resolution_reference,resolution_note,resolved_by) VALUES('lemon_squeezy',$1,$2,$3,$4,$5) ON CONFLICT(provider,external_event_id) DO NOTHING RETURNING id",[req.params.eventId,event.event_type,req.body.resolutionReference.trim(),req.body.resolutionNote.trim(),req.user.id]);
  if(!inserted.rowCount){await client.query('ROLLBACK');return reply.code(409).send({error:'Provider exception has already been resolved'});}
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.wallet_payment_exception_resolved','provider_webhook_event',$2,$3::jsonb)",[req.user.id,req.params.eventId,JSON.stringify({provider:'lemon_squeezy',eventType:event.event_type,resolutionReference:req.body.resolutionReference.trim(),resolutionNote:req.body.resolutionNote.trim()})]);
  await client.query('COMMIT');return {externalEventId:req.params.eventId,status:'resolved'};
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
});
app.post('/api/v1/admin/wallet-payment-holds/:id/release',{schema:{params:{type:'object',additionalProperties:false,required:['id'],properties:{id:{type:'string',format:'uuid'}}},body:{type:'object',additionalProperties:false,required:['resolutionReference','resolutionNote'],properties:{resolutionReference:{type:'string',minLength:3,maxLength:500,pattern:'.*\\S.*'},resolutionNote:{type:'string',minLength:8,maxLength:1000,pattern:'.*\\S.*'}}}}},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 if(req.user.role!=='admin')return reply.code(403).send({error:'Admin access required'});
 if(req.body.resolutionReference.trim().length<3||req.body.resolutionNote.trim().length<8)return reply.code(400).send({error:'Resolution reference must contain 3 characters and note must contain 8 characters after trimming'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const hold=(await client.query("SELECT * FROM marketplace_wallet_payment_holds WHERE id=$1 FOR UPDATE",[req.params.id])).rows[0];
  if(!hold){await client.query('ROLLBACK');return reply.code(404).send({error:'Wallet payment hold not found'});}
  if(hold.status==='released'){await client.query('COMMIT');return {id:hold.id,status:'released',duplicate:true};}
  await client.query("UPDATE marketplace_wallet_payment_holds SET status='released',released_at=now(),released_by=$1,resolution_reference=$2,resolution_note=$3 WHERE id=$4",[req.user.id,req.body.resolutionReference.trim(),req.body.resolutionNote.trim(),hold.id]);
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.wallet_payment_hold_released','wallet_payment_hold',$2,$3::jsonb)",[req.user.id,hold.id,JSON.stringify({provider:hold.provider,externalEventId:hold.external_event_id,currency:hold.currency,amountMinor:hold.amount_minor,resolutionReference:req.body.resolutionReference.trim(),resolutionNote:req.body.resolutionNote.trim()})]);
  await client.query('COMMIT');return {id:hold.id,status:'released'};
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
});
app.post('/api/v1/integrations/settlements/lemon-squeezy/webhook',{config:{rawBody:true}},async(req,reply)=>{
 const secret=process.env.LEMON_SQUEEZY_WEBHOOK_SECRET||'';
 if(!verifyLemonSqueezyWebhook(req.rawBody,req.headers['x-signature'],secret))return reply.code(401).send({error:'Invalid Lemon Squeezy webhook signature'});
 let body;try{body=JSON.parse(req.rawBody);}catch{return reply.code(400).send({error:'Invalid webhook JSON'});}
 const hash=providerWebhookPayloadHash(req.rawBody),eventId=settlementEventIdentity('lemon_squeezy',body,null,hash);
 if(!eventId)return reply.code(400).send({error:'Missing Lemon Squeezy event identity'});
 const result=await pool.query("INSERT INTO marketplace_provider_webhook_events(provider,external_event_id,event_type,payload_hash,signature_scheme,signature_valid,processing_status) VALUES('lemon_squeezy',$1,$2,$3,'hmac_sha256',true,'manual_review') ON CONFLICT(provider,external_event_id) DO NOTHING RETURNING id",[eventId,body.meta.event_name,hash]);
 if(!result.rowCount){
  const prior=(await pool.query("SELECT payload_hash FROM marketplace_provider_webhook_events WHERE provider='lemon_squeezy' AND external_event_id=$1",[eventId])).rows[0];
  if(!prior)return reply.code(409).send({error:'Settlement event conflict'});
  const incoming=Buffer.from(hash,'hex'),stored=Buffer.from(prior.payload_hash,'hex');
  if(incoming.length!==stored.length||!timingSafeEqual(incoming,stored))return reply.code(409).send({error:'Lemon Squeezy event identity was reused with a different payload'});
 }
 return {accepted:true,duplicate:!result.rowCount,processing:'manual_review'};
});
app.get('/api/v1/admin/marketplace-refunds',async(req,reply)=>{
 if(req.user.role!=='admin')return reply.code(403).send({error:'Independent admin review required'});
 const jobs=(await pool.query(
  "SELECT u.id AS usage_id,COALESCE(j.entitlement_id,u.entitlement_id) AS entitlement_id,j.amount_minor,j.currency, " +
  "CASE WHEN j.status='manual_review' THEN j.status ELSE 'manual_review' END AS status, " +
  "COALESCE(j.attempts,0) AS attempts,COALESCE(j.last_error,'Upstream outcome unknown; manual reconciliation required') AS last_error, " +
  "u.occurred_at AS created_at,COALESCE(j.updated_at,i.updated_at) AS updated_at,(j.usage_id IS NOT NULL) AS billable " +
  "FROM marketplace_mcp_call_idempotency i JOIN marketplace_buyer_tool_usage u ON u.id=i.usage_id " +
  "LEFT JOIN marketplace_call_refund_jobs j ON j.usage_id=u.id " +
  "WHERE (i.status='unknown' AND u.outcome='pending' AND (j.usage_id IS NULL OR j.status='manual_review')) " +
  "OR (j.status='manual_review' AND u.outcome='failure') " +
  "ORDER BY COALESCE(j.updated_at,i.updated_at) ASC LIMIT 100"
 )).rows;
 return {jobs};
});
app.post('/api/v1/admin/marketplace-refunds/:usageId/resolve',{schema:{body:{type:'object',additionalProperties:false,required:['decision','note'],properties:{decision:{type:'string',enum:['refund','no_refund','failure','success']},note:{type:'string',minLength:8,maxLength:500}}}}},async(req,reply)=>{
 if(req.user.role!=='admin')return reply.code(403).send({error:'Independent admin review required'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const usage=(await client.query(
   "SELECT u.id,u.outcome,u.entitlement_id,i.id AS idempotency_id,i.status AS idempotency_status " +
   "FROM marketplace_buyer_tool_usage u JOIN marketplace_mcp_call_idempotency i ON i.usage_id=u.id " +
   "WHERE u.id=$1 FOR UPDATE OF u,i",[req.params.usageId]
  )).rows[0];
  if(!usage){await client.query('ROLLBACK');return reply.code(409).send({error:'Usage or idempotency record is missing; reconcile before resolving'});}
  const job=(await client.query("SELECT usage_id,status,entitlement_id FROM marketplace_call_refund_jobs WHERE usage_id=$1 FOR UPDATE",[usage.id])).rows[0]||null;
  const isUnknown=usage.idempotency_status==='unknown'&&usage.outcome==='pending';
  if(isUnknown&&job&&job.status!=='manual_review'){await client.query('ROLLBACK');return reply.code(409).send({error:'Billable call has not entered manual review; refresh the queue before resolving'});}
  const retryFailedRefund=Boolean(job&&job.status==='manual_review'&&usage.outcome==='failure');
  if(!isUnknown&&!retryFailedRefund){await client.query('ROLLBACK');return reply.code(409).send({error:'Only unresolved calls or exhausted confirmed refunds can be resolved'});}
  const billable=Boolean(job);
  let status=job?.status||'not_required';
  let outcome=usage.outcome;
  if(isUnknown){
   if(billable&& !['refund','no_refund'].includes(req.body.decision)){await client.query('ROLLBACK');return reply.code(400).send({error:'Billable calls require a refund or no_refund decision'});}
   if(!billable&& !['failure','success'].includes(req.body.decision)){await client.query('ROLLBACK');return reply.code(400).send({error:'Unbilled calls require a failure or success decision'});}
   const failedOutcome=billable?req.body.decision==='refund':req.body.decision==='failure';
   outcome=failedOutcome?'failure':'success';
   status=billable?(failedOutcome?'pending':'not_required'):'not_required';
   if(outcome==='failure'){
    const entitlementId=job?.entitlement_id||usage.entitlement_id;
    if(!entitlementId){await client.query('ROLLBACK');return reply.code(409).send({error:'The consumed entitlement is missing; quota restoration is blocked pending ledger review'});}
    const restored=await client.query("UPDATE api_purchase_entitlements SET calls_used=GREATEST(calls_used-1,0) WHERE id=$1 AND calls_used>0 RETURNING id",[entitlementId]);
    if(!restored.rowCount){await client.query('ROLLBACK');return reply.code(409).send({error:'Entitlement quota was already restored or is inconsistent; manual accounting review required'});}
   }
   await client.query("UPDATE marketplace_buyer_tool_usage SET outcome=$1 WHERE id=$2 AND outcome='pending'",[outcome,usage.id]);
   await client.query(
    "UPDATE marketplace_mcp_call_idempotency SET status='completed',response=$1::jsonb,updated_at=now() WHERE id=$2 AND status='unknown'",
    [JSON.stringify(outcome==='failure'
      ?{jsonrpc:'2.0',id:null,error:{code:-32007,message:billable?'Administrator confirmed failure; refund processing has been initiated.':'Administrator confirmed failure; the included/free quota has been restored.'}}
      :{jsonrpc:'2.0',id:null,result:{content:[{type:'text',text:'Administrator reconciled this call as successful. The original upstream response is unavailable.'}],reconciled:true}}),usage.idempotency_id]
   );
  }else{
   if(req.body.decision!=='refund'){await client.query('ROLLBACK');return reply.code(409).send({error:'A confirmed failed billable call must be refunded; only retrying the refund is permitted'});}
   status='pending';
  }
  if(job){
   await client.query("UPDATE marketplace_call_refund_jobs SET status=$1,attempts=0,next_attempt_at=now(),last_error=$2,updated_at=now() WHERE usage_id=$3",[status,'Admin review: '+req.body.note,usage.id]);
  }
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.marketplace_call_reconciled','marketplace_buyer_tool_usage',$2,$3::jsonb)",[req.user.id,usage.id,JSON.stringify({decision:req.body.decision,note:req.body.note,previousOutcome:usage.outcome,resolvedOutcome:outcome,billable})]);
  await client.query('COMMIT');
  if(status==='pending')processDueMarketplaceRefunds(pool,req.log,{limit:1}).catch(error=>req.log.error({err:error,usageId:usage.id},'Admin-approved refund attempt failed'));
  return {usageId:usage.id,status,outcome,billable};
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
});
app.setNotFoundHandler((req,reply)=>req.url.startsWith('/api/')?reply.code(404).send({error:'Not found'}):reply.code(404).type('text/plain').send('Not found'));
app.addHook('onClose', async()=>{ if(refundWorkerTimer)clearInterval(refundWorkerTimer); await runtime.closeAll(); if(pool) await pool.end(); });
try {
  if (pool) {
    await initDatabase();
    await bootstrapOwner({
      pool,
      ownerEmail,
      bootstrapEmail: process.env.BOOTSTRAP_ADMIN_EMAIL,
      bootstrapPassword: process.env.BOOTSTRAP_ADMIN_PASSWORD,
      hashPassword
    });
    const adminCount=Number((await pool.query("SELECT count(*)::int AS n FROM admin_users WHERE is_active=true AND role IN ('owner','admin')")).rows[0].n);
    if(runtimeConfig.production&&adminCount===0)throw new Error('Production startup blocked: create an active owner/admin identity before release.');
    if(runtimeConfig.production&&!Number((await pool.query("SELECT count(*)::int AS n FROM admin_users WHERE role='owner' AND is_active=true AND lower(email)=lower($1)",[ownerEmail])).rows[0].n))throw new Error('Production startup blocked: an active Owner account matching OWNER_EMAIL is required.');
    const saved=(await pool.query("SELECT id,name,transport,endpoint,secret_ref AS \"secretEnv\",enabled,status,created_at AS \"createdAt\" FROM mcp_connections WHERE transport='streamable-http' AND endpoint IS NOT NULL")).rows;
    for (const row of saved) { try { runtime.register({...row,secretEnv:row.secretEnv,enabled:false,status:'registered'}); } catch {} }
  } else if(runtimeConfig.production) {
    throw new Error('Production startup blocked: DATABASE_URL is required.');
  }
  await app.listen({ port, host });
  if(pool){
   refundWorkerTimer=setInterval(()=>processDueMarketplaceRefunds(pool,app.log).catch(error=>app.log.error({err:error},'Marketplace refund worker failed')),15000);
   refundWorkerTimer.unref();
   processDueMarketplaceRefunds(pool,app.log).catch(error=>app.log.error({err:error},'Initial marketplace refund recovery failed'));
  }
} catch (error) { app.log.error(error); process.exit(1); }

for (const signal of ['SIGINT','SIGTERM']) {
 process.once(signal, async () => {
  app.log.info({signal},'Graceful shutdown requested');
  try { await app.close(); process.exit(0); }
  catch (error) { app.log.error({err:error},'Graceful shutdown failed'); process.exit(1); }
 });
}
+values.length);}
 if(req.query.beneficiaryType){values.push(req.query.beneficiaryType);where.push('d.beneficiary_type=,{schema:{body:{type:'object',additionalProperties:false,required:['status','evidenceReference'],properties:{status:{type:'string',enum:['paid','failed']},providerReference:{type:'string',minLength:3,maxLength:200},transactionHash:{type:'string',minLength:32,maxLength:120},evidenceReference:{type:'string',minLength:8,maxLength:500},failureCode:{type:'string',minLength:3,maxLength:80}}}}},async(req,reply)=>{
 if(req.user.role!=='admin')return reply.code(403).send({error:'Independent admin review required'});
 if(req.body.evidenceReference.trim().length<8)return reply.code(400).send({error:'Settlement evidence reference must contain at least 8 non-space characters'});
 if(req.body.status==='paid'&&req.body.providerReference!==undefined&&req.body.providerReference.trim().length<3)return reply.code(400).send({error:'Provider reference must contain at least 3 non-space characters'});
 if(req.body.status==='failed'&&(!req.body.failureCode||req.body.failureCode.trim().length<3))return reply.code(400).send({error:'A specific failure code and independently reconciled provider/bank evidence are required before releasing reserved payout funds'});
 if(req.body.status==='failed'&&req.body.failureCode.trim()!==req.body.failureCode)return reply.code(400).send({error:'Failure code must not contain surrounding whitespace'});
 if(req.body.status==='paid'&&req.body.transactionHash!==undefined&&req.body.transactionHash.trim()!==req.body.transactionHash)return reply.code(400).send({error:'Blockchain transaction hash must not contain surrounding whitespace'});
 let preverifiedCrypto=null;
 if(req.body.status==='paid'&&req.body.transactionHash){const checked=await verifyOwnerCryptoPayoutOnChain(req.params.id,req.body.transactionHash,req.user.id);if(!checked.ok)return reply.code(checked.status).send({error:checked.error,reason:checked.reason});preverifiedCrypto=checked;}
 let preverifiedPaypal=null;
 if(req.body.status==='paid'&&req.body.providerReference){
  const snapshot=(await pool.query("SELECT p.id,p.beneficiary_type,p.beneficiary_id,p.destination_id,p.amount_minor,p.currency,p.status,p.reviewed_by,p.execution_claimed_by,p.payout_provider,d.provider,d.destination_kind,d.payout_currency,d.payout_identifier_ciphertext,d.payout_identifier_fingerprint FROM marketplace_payout_requests p JOIN marketplace_payout_destinations d ON d.id=p.destination_id WHERE p.id=$1",[req.params.id])).rows[0];
  if(snapshot?.beneficiary_type==='owner'&&snapshot.provider==='paypal_business'&&snapshot.destination_kind==='paypal'){
   if(snapshot.status!=='processing'||snapshot.execution_claimed_by!==req.user.id||snapshot.reviewed_by===req.user.id)return reply.code(409).send({error:'A valid independent payout execution claim is required'});
   if(snapshot.payout_provider!==snapshot.provider||snapshot.currency!=='USD'||snapshot.payout_currency!=='USD'||!snapshot.payout_identifier_ciphertext||!snapshot.payout_identifier_fingerprint)return reply.code(409).send({error:'PayPal payout rail or destination is invalid'});
   let receiver;try{receiver=decryptPayoutIdentifier(snapshot.payout_identifier_ciphertext);}catch{return reply.code(503).send({error:'PayPal payout destination cannot be decrypted'});}
   try{
    const checked=await verifyPayPalPayoutBatch({batchId:req.body.providerReference,senderItemId:snapshot.id,receiver,amountMinor:Number(snapshot.amount_minor),currency:snapshot.currency});
    if(!checked.verified)return reply.code(409).send({error:'PayPal has not confirmed the exact payout item for this payout request as successful',reason:checked.reason});
    preverifiedPaypal={...checked,destinationId:snapshot.destination_id,beneficiaryId:snapshot.beneficiary_id,destinationFingerprint:snapshot.payout_identifier_fingerprint,amountMinor:String(snapshot.amount_minor),currency:snapshot.currency};
   }catch(error){req.log.warn({err:error},'PayPal payout verification unavailable');return reply.code(503).send({error:'PayPal Payouts API verification is unavailable; payout remains reserved'});}
  }
 }
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const payout=(await client.query("SELECT * FROM marketplace_payout_requests WHERE id=$1 FOR UPDATE",[req.params.id])).rows[0];
  if(!payout||payout.status!=='processing'){await client.query('ROLLBACK');return reply.code(409).send({error:'Payout must be claimed for execution before settlement'});}
  if(payout.execution_claimed_by!==req.user.id){await client.query('ROLLBACK');return reply.code(403).send({error:'Only the administrator holding the execution claim can settle this payout'});}
  if(preverifiedCrypto&&(payout.destination_id!==preverifiedCrypto.destinationId||String(payout.amount_minor)!==preverifiedCrypto.amountMinor||payout.currency!==preverifiedCrypto.currency||payout.payout_asset!==preverifiedCrypto.payoutAsset||payout.payout_network!==preverifiedCrypto.payoutNetwork||String(payout.payout_amount_units)!==preverifiedCrypto.payoutAmountUnits)){await client.query('ROLLBACK');return reply.code(409).send({error:'Payout details changed after blockchain verification; verify a new transaction'});}
  if(preverifiedPaypal&&(payout.destination_id!==preverifiedPaypal.destinationId||payout.beneficiary_id!==preverifiedPaypal.beneficiaryId||String(payout.amount_minor)!==preverifiedPaypal.amountMinor||payout.currency!==preverifiedPaypal.currency||payout.payout_provider!=='paypal_business')){await client.query('ROLLBACK');return reply.code(409).send({error:'Payout details changed after PayPal verification; verify the exact payout item again'});}
  if(payout.payout_provider==='wise_business'){await client.query('ROLLBACK');return reply.code(409).send({error:'Wise payouts are retired and cannot be newly settled; reconcile historical transfers separately'});}
  if(!['owner','developer'].includes(payout.beneficiary_type)){await client.query('ROLLBACK');return reply.code(409).send({error:'Unsupported payout beneficiary type'});}
  if(payout.reviewed_by===req.user.id){await client.query('ROLLBACK');return reply.code(403).send({error:'A different administrator must settle a payout approved by another administrator'});}
  let settlementReference=req.body.providerReference||null,verifiedTxHash=null;
  if(req.body.status==='paid'){
   if(payout.beneficiary_type==='owner'){
    const profile=(await client.query("SELECT entity_type,payout_kyc_status,merchant_verification_status FROM marketplace_owner_profiles WHERE owner_user_id=$1 FOR UPDATE",[payout.beneficiary_id])).rows[0];
    if(!profile||profile.entity_type!=='perseroan_perorangan'||profile.payout_kyc_status!=='verified'||profile.merchant_verification_status!=='verified'){await client.query('ROLLBACK');return reply.code(409).send({error:'Owner merchant KYC must remain verified at payout settlement'});}
    const destination=(await client.query("SELECT id,provider,destination_kind,payout_currency,payout_asset,payout_network,payout_identifier_ciphertext,payout_identifier_fingerprint,ownership_proof_method,ownership_proof_verified_at,status FROM marketplace_payout_destinations WHERE id=$1 AND beneficiary_type='owner' AND beneficiary_id=$2 FOR UPDATE",[payout.destination_id,payout.beneficiary_id])).rows[0];
    if(!destination||destination.status!=='verified'){await client.query('ROLLBACK');return reply.code(409).send({error:'Owner payout destination is no longer verified'});}
    if(preverifiedCrypto&&(destination.provider!==preverifiedCrypto.provider||destination.payout_identifier_fingerprint!==preverifiedCrypto.destinationFingerprint)){await client.query('ROLLBACK');return reply.code(409).send({error:'Crypto destination changed after on-chain verification; verify a new transaction'});}
    if(payout.currency==='IDR'){
     if(destination.provider!==payout.payout_provider||destination.destination_kind!=='bank'||destination.payout_currency!=='IDR'||!['bank_transfer'].includes(destination.provider)){await client.query('ROLLBACK');return reply.code(409).send({error:'Owner bank payout rail is no longer valid'});}
     if(!req.body.providerReference){await client.query('ROLLBACK');return reply.code(400).send({error:'Bank transfer reference is required'});}
     try{settlementReference=normalizeExternalReference(req.body.providerReference);}catch{await client.query('ROLLBACK');return reply.code(400).send({error:'Invalid bank transfer reference'});}
    }else if(payout.currency==='USD'&&destination.destination_kind==='payoneer'){
     if(process.env.PAYONEER_OUTGOING_PAYOUT_ENABLED!=='true'||destination.provider!==payout.payout_provider||destination.provider!=='payoneer_business'||destination.payout_currency!=='USD'||destination.payout_asset||destination.payout_network||destination.ownership_proof_method!=='manual_payoneer_payee_review'||!destination.ownership_proof_verified_at||payout.payout_asset){await client.query('ROLLBACK');return reply.code(409).send({error:'Payoneer Mass Payout payee or program eligibility is no longer valid'});}
     try{settlementReference=normalizeExternalReference(req.body.providerReference);}catch{await client.query('ROLLBACK');return reply.code(400).send({error:'Completed Payoneer payment/item reference is required; do not enter the shared batch ID'});}
    }else if(payout.currency==='USD'&&destination.destination_kind==='paypal'){
     if(destination.provider!==payout.payout_provider||destination.provider!=='paypal_business'||destination.payout_currency!=='USD'||destination.ownership_proof_method!=='manual_paypal_review'||!destination.ownership_proof_verified_at||payout.payout_asset){await client.query('ROLLBACK');return reply.code(409).send({error:'PayPal destination proof or payout currency is invalid'});}
     if(!preverifiedPaypal||payout.destination_id!==preverifiedPaypal.destinationId||payout.beneficiary_id!==preverifiedPaypal.beneficiaryId||preverifiedPaypal.destinationFingerprint!==destination.payout_identifier_fingerprint||preverifiedPaypal.amountMinor!==String(payout.amount_minor)||preverifiedPaypal.currency!==payout.currency){await client.query('ROLLBACK');return reply.code(409).send({error:'PayPal Payouts API did not verify this exact payout request, destination and amount'});}
     settlementReference=preverifiedPaypal.payoutItemId;
    }else if(payout.currency==='USD'&&destination.destination_kind==='crypto'&&payout.payout_asset){
     const rails={usdt_trc20:{asset:'USDT',network:'TRC20',decimals:6},usdt_bep20:{asset:'USDT',network:'BEP20',decimals:18},usdc_solana:{asset:'USDC',network:'SOLANA',decimals:6}};
     const rail=rails[destination.provider];
     if(!rail||destination.payout_asset!==rail.asset||destination.payout_network!==rail.network||payout.payout_asset!==rail.asset||payout.payout_network!==rail.network||destination.payout_currency!=='USD'||destination.ownership_proof_method!=='wallet_signature'||!destination.ownership_proof_verified_at||!payout.payout_amount_units||String(payout.payout_amount_units)!==amountMinorToTokenUnits(Number(payout.amount_minor),rail.decimals)){await client.query('ROLLBACK');return reply.code(409).send({error:'Crypto payout rail or wallet ownership proof is invalid'});}
     if(!req.body.transactionHash||!preverifiedCrypto){await client.query('ROLLBACK');return reply.code(400).send({error:'A verified outgoing blockchain transaction hash / signature is required'});}
     verifiedTxHash=preverifiedCrypto.transactionHash;settlementReference=preverifiedCrypto.transactionHash;
    }else{await client.query('ROLLBACK');return reply.code(409).send({error:'Owner payout currency does not match the selected destination rail'});}
   }else if(payout.beneficiary_type==='developer'){
    const profile=(await client.query("SELECT id,verification_status FROM developer_profiles WHERE id=$1 FOR UPDATE",[payout.beneficiary_id])).rows[0];
    if(!profile||profile.verification_status!=='verified'){await client.query('ROLLBACK');return reply.code(409).send({error:'Seller identity must remain verified at payout settlement'});}
    const destination=(await client.query("SELECT id,provider FROM marketplace_payout_destinations WHERE id=$1 AND beneficiary_type='developer' AND beneficiary_id=$2 AND status='verified' FOR UPDATE",[payout.destination_id,payout.beneficiary_id])).rows[0];
    if(!destination||destination.provider!==payout.payout_provider){await client.query('ROLLBACK');return reply.code(409).send({error:'Seller payout destination is no longer verified'});}
    if(!req.body.providerReference){await client.query('ROLLBACK');return reply.code(400).send({error:'Seller payout provider reference is required'});}
    try{settlementReference=normalizeExternalReference(req.body.providerReference);}catch{await client.query('ROLLBACK');return reply.code(400).send({error:'Invalid seller payout provider reference'});}
   }
  }
  const clearingId=await ensureBillingAccount(client,{type:'payout_clearing',currency:payout.currency,normalBalance:'credit'});
  if(req.body.status==='paid'){
   const cashId=await ensureBillingAccount(client,{type:'psp_clearing',ownerRef:providerClearingOwnerRef(payout.payout_provider),currency:payout.currency,normalBalance:'debit'});
   await postBalancedTransaction(client,{idempotencyKey:'payout-paid:'+payout.id,source:payout.beneficiary_type==='owner'?'owner_payout':'seller_payout',description:'Payout settled '+payout.id,metadata:{providerReference:settlementReference,payoutAsset:payout.payout_asset||null,payoutNetwork:payout.payout_network||null,transactionHash:verifiedTxHash},createdBy:req.user.id,postings:[{accountId:clearingId,debit:payout.amount_minor},{accountId:cashId,credit:payout.amount_minor}]});
   await client.query("UPDATE marketplace_payout_requests SET status='paid',provider_reference=$1,payout_transaction_hash=$2,payout_transaction_verified_at=CASE WHEN $2 IS NOT NULL THEN now() ELSE NULL END,settlement_evidence_reference=$3,settled_by=$4,processed_at=now() WHERE id=$5",[settlementReference,verifiedTxHash,req.body.evidenceReference,req.user.id,payout.id]);
  }else{
   // A typed failure code and free-text reference do not prove that no transfer occurred.
   // Keep reserved funds in payout_clearing until an independent provider/bank reconciliation resolves the outcome.
   await client.query("UPDATE marketplace_payout_requests SET status='reconciliation_hold',failure_code=$1,settlement_evidence_reference=$2,settled_by=$3,processed_at=now(),execution_claimed_by=NULL,execution_claimed_at=NULL WHERE id=$4",[req.body.failureCode,req.body.evidenceReference,req.user.id,payout.id]);
   await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.payout_failure_held','payout_request',$2,$3::jsonb)",[req.user.id,payout.id,JSON.stringify({failureCode:req.body.failureCode,evidenceReference:req.body.evidenceReference,requiresIndependentReconciliation:true,reservedFundsRetained:true})]);
   await client.query('COMMIT');
   return reply.code(202).send({id:payout.id,status:'reconciliation_hold',reconciliationRequired:true,reservedFundsRetained:true});
  }
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.payout_settled','payout_request',$2,$3::jsonb)",[req.user.id,req.params.id,JSON.stringify({status:req.body.status,providerReference:req.body.status==='paid'?settlementReference:null,providerBatchReference:preverifiedPaypal?.batchId||null,paypalTransactionId:preverifiedPaypal?.transactionId||null,paypalSenderItemId:preverifiedPaypal?.senderItemId||null,transactionHash:verifiedTxHash,evidenceReference:req.body.evidenceReference,failureCode:req.body.status==='failed'?(req.body.failureCode||'PAYOUT_FAILED'):null})]);
  await client.query('COMMIT');return {id:payout.id,status:req.body.status,transactionVerified:Boolean(verifiedTxHash)};
 }catch(error){await client.query('ROLLBACK');if(error.code==='23505')return reply.code(409).send({error:'Payout transaction hash or provider reference has already been used'});throw error;}finally{client.release();}
});

app.post('/api/v1/owner/settlement-accounts',{schema:{body:{type:'object',additionalProperties:false,required:['provider','payoutMethod','accountLabel','settlementCurrency'],properties:{provider:{type:'string',enum:['lemon_squeezy','payoneer_business']},payoutMethod:{type:'string',enum:['bank_transfer','paypal','receiving_account']},accountLabel:{type:'string',minLength:2,maxLength:120},externalAccountReference:{type:'string',maxLength:200},accountEmail:{type:'string',format:'email',maxLength:254},settlementCurrency:{type:'string',pattern:'^[A-Z]{3}$'}}}}},async(req,reply)=>{
 if(req.user.role!=='owner')return reply.code(403).send({error:'Owner role required'});
 if(req.body.provider==='payoneer_business'&&process.env.PAYONEER_RECEIVING_ACCOUNT_ENABLED!=='true')return reply.code(503).send({error:'Payoneer settlement account is disabled until receiving-account eligibility is confirmed'});
 const profile=(await pool.query("SELECT entity_type,merchant_verification_status FROM marketplace_owner_profiles WHERE owner_user_id=$1",[req.user.id])).rows[0];
 if(!profile||profile.entity_type!=='perseroan_perorangan'||profile.merchant_verification_status!=='verified')return reply.code(409).send({error:'Verified PT Perorangan merchant profile required'});
 if(req.body.provider==='lemon_squeezy'&&req.body.payoutMethod==='receiving_account')return reply.code(400).send({error:'Invalid Lemon Squeezy payout method'});
 if(req.body.provider==='payoneer_business'&&(req.body.payoutMethod!=='receiving_account'||req.body.settlementCurrency!=='USD'||String(req.body.externalAccountReference||'').trim().length<8||!req.body.accountEmail))return reply.code(400).send({error:'Payoneer Business settlement requires a USD receiving account reference and verified account email'});
 const {rows}=await pool.query("INSERT INTO marketplace_owner_settlement_accounts(owner_user_id,provider,payout_method,account_label,external_account_reference,account_email,settlement_currency) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(owner_user_id,provider,payout_method,settlement_currency) DO UPDATE SET account_label=EXCLUDED.account_label,external_account_reference=EXCLUDED.external_account_reference,account_email=EXCLUDED.account_email,eligibility_status='pending',verification_status='pending',updated_at=now() RETURNING id,provider,payout_method,account_label,external_account_reference,account_email,settlement_currency,eligibility_status,verification_status,created_at",[req.user.id,req.body.provider,req.body.payoutMethod,req.body.accountLabel.trim(),req.body.externalAccountReference||null,req.body.accountEmail||null,req.body.settlementCurrency]);
 return reply.code(201).send(rows[0]);
});
app.get('/api/v1/owner/settlement-accounts',async(req,reply)=>{
 if(req.user.role!=='owner')return reply.code(403).send({error:'Owner role required'});
 const accounts=(await pool.query("SELECT id,provider,payout_method,account_label,external_account_reference,account_email,settlement_currency,eligibility_status,verification_status,verified_at,review_note,created_at FROM marketplace_owner_settlement_accounts WHERE owner_user_id=$1 ORDER BY created_at DESC",[req.user.id])).rows;
 const settlements=(await pool.query("SELECT id,settlement_account_id,provider,external_payout_reference,gross_amount_minor,fee_amount_minor,net_amount_minor,currency,status,expected_arrival_at,settled_at,bank_statement_reference,evidence_reference,created_at FROM marketplace_owner_settlement_records WHERE owner_user_id=$1 ORDER BY created_at DESC LIMIT 100",[req.user.id])).rows;
 return {accounts,settlements};
});
app.get('/api/v1/admin/settlement-accounts',async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 if(req.user.role!=='admin')return reply.code(403).send({error:'Admin role required'});
 const status=String(req.query.status||'pending');
 const where=status==='all'?'':"WHERE a.eligibility_status='pending' OR a.verification_status='pending'";
 const {rows}=await pool.query("SELECT a.id,a.owner_user_id,p.legal_name,p.company_name,a.provider,a.payout_method,a.settlement_currency,a.account_label,a.external_account_reference,a.account_email,a.eligibility_status,a.verification_status,a.review_note,a.created_at FROM marketplace_owner_settlement_accounts a LEFT JOIN marketplace_owner_profiles p ON p.owner_user_id=a.owner_user_id "+where+" ORDER BY a.created_at ASC LIMIT 200");
 return {items:rows,payoneerReceivingAccountEnabled:process.env.PAYONEER_RECEIVING_ACCOUNT_ENABLED==='true'};
});
app.post('/api/v1/admin/settlement-accounts/:id/review',{schema:{body:{type:'object',additionalProperties:false,required:['eligibilityStatus','verificationStatus','note'],properties:{eligibilityStatus:{type:'string',enum:['eligible','ineligible','disabled']},verificationStatus:{type:'string',enum:['verified','rejected']},note:{type:'string',minLength:8,maxLength:500}}}}},async(req,reply)=>{
 if(req.user.role!=='admin')return reply.code(403).send({error:'Independent admin review required'});
 if(req.body.eligibilityStatus==='eligible'&&req.body.verificationStatus!=='verified')return reply.code(400).send({error:'Eligible accounts must be independently verified'});
 const existingAccount=(await pool.query("SELECT provider FROM marketplace_owner_settlement_accounts WHERE id=$1",[req.params.id])).rows[0];
 if(!existingAccount)return reply.code(404).send({error:'Settlement account not found'});
 if(existingAccount.provider==='wise_business'&&(req.body.eligibilityStatus==='eligible'||req.body.verificationStatus==='verified'))return reply.code(409).send({error:'Wise settlement accounts are retired and cannot be reactivated'});
 if(existingAccount.provider==='payoneer_business'&&req.body.eligibilityStatus==='eligible'&&process.env.PAYONEER_RECEIVING_ACCOUNT_ENABLED!=='true')return reply.code(503).send({error:'Payoneer receiving-account eligibility is not enabled'});
 const result=await pool.query("UPDATE marketplace_owner_settlement_accounts SET eligibility_status=$1,verification_status=$2,verified_at=CASE WHEN $2='verified' THEN now() ELSE NULL END,review_note=$3,updated_at=now() WHERE id=$4 RETURNING id,provider,eligibility_status,verification_status,verified_at",[req.body.eligibilityStatus,req.body.verificationStatus,req.body.note||null,req.params.id]);
 if(!result.rowCount)return reply.code(404).send({error:'Settlement account not found'});
 await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.settlement_account_reviewed','owner_settlement_account',$2,$3::jsonb)",[req.user.id,req.params.id,JSON.stringify({eligibilityStatus:req.body.eligibilityStatus,verificationStatus:req.body.verificationStatus,note:req.body.note||null})]);
 return result.rows[0];
});
app.post('/api/v1/admin/settlement-records',{schema:{body:{type:'object',additionalProperties:false,required:['settlementAccountId','externalPayoutReference','grossAmountMinor','feeAmountMinor','netAmountMinor','currency','idempotencyKey'],properties:{settlementAccountId:{type:'string',format:'uuid'},externalPayoutReference:{type:'string',minLength:2,maxLength:200},grossAmountMinor:{type:'integer',minimum:1,maximum:9007199254740991},feeAmountMinor:{type:'integer',minimum:0,maximum:9007199254740991},netAmountMinor:{type:'integer',minimum:1,maximum:9007199254740991},currency:{type:'string',pattern:'^[A-Z]{3}$'},idempotencyKey:{type:'string',minLength:8,maxLength:200},expectedArrivalAt:{type:'string',format:'date-time'},evidenceReference:{type:'string',maxLength:500}}}}},async(req,reply)=>{
 if(req.user.role!=='admin')return reply.code(403).send({error:'Admin role required'});
 if(req.body.grossAmountMinor-req.body.feeAmountMinor!==req.body.netAmountMinor)return reply.code(400).send({error:'Net settlement must equal gross less fees'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const account=(await client.query("SELECT id,owner_user_id,provider,settlement_currency,eligibility_status,verification_status FROM marketplace_owner_settlement_accounts WHERE id=$1 FOR UPDATE",[req.body.settlementAccountId])).rows[0];
  if(!account){await client.query('ROLLBACK');return reply.code(404).send({error:'Settlement account not found'});}
  if(account.provider==='wise_business'){await client.query('ROLLBACK');return reply.code(409).send({error:'Wise is retired; no new settlement records can be created for historical Wise accounts'});}
  if(account.eligibility_status!=='eligible'||account.verification_status!=='verified'){await client.query('ROLLBACK');return reply.code(409).send({error:'Settlement account is not eligible and verified'});}
  if(account.settlement_currency!==req.body.currency){await client.query('ROLLBACK');return reply.code(400).send({error:'Settlement currency mismatch'});}
  const {rows}=await client.query("INSERT INTO marketplace_owner_settlement_records(owner_user_id,settlement_account_id,provider,external_payout_reference,gross_amount_minor,fee_amount_minor,net_amount_minor,currency,status,expected_arrival_at,evidence_reference,idempotency_key,recorded_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'reported',$9,$10,$11,$12) ON CONFLICT(idempotency_key) DO NOTHING RETURNING id,provider,external_payout_reference,gross_amount_minor,fee_amount_minor,net_amount_minor,currency,status,created_at",[account.owner_user_id,account.id,account.provider,req.body.externalPayoutReference,req.body.grossAmountMinor,req.body.feeAmountMinor,req.body.netAmountMinor,req.body.currency,req.body.expectedArrivalAt||null,req.body.evidenceReference||null,req.body.idempotencyKey,req.user.id]);
  if(!rows[0]){await client.query('ROLLBACK');return reply.code(409).send({error:'Duplicate settlement record or idempotency key'});}
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.settlement_recorded','owner_settlement_record',$2,$3::jsonb)",[req.user.id,rows[0].id,JSON.stringify({provider:account.provider,externalPayoutReference:req.body.externalPayoutReference,netAmountMinor:req.body.netAmountMinor,currency:req.body.currency})]);
  await client.query('COMMIT');return reply.code(201).send(rows[0]);
 }catch(error){await client.query('ROLLBACK');if(error.code==='23505')return reply.code(409).send({error:'Settlement provider reference or idempotency key already exists'});throw error;}finally{client.release();}
});
app.post('/api/v1/admin/settlement-records/:id/reconcile',{schema:{body:{type:'object',additionalProperties:false,required:['bankStatementReference'],properties:{bankStatementReference:{type:'string',minLength:3,maxLength:200},settledAt:{type:'string',format:'date-time'}}}}},async(req,reply)=>{
 if(req.user.role!=='admin')return reply.code(403).send({error:'Independent admin reconciliation required'});
 const bankReference=String(req.body.bankStatementReference||'').trim();
 if(bankReference.length<3)return reply.code(400).send({error:'A non-empty bank statement line reference is required'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const record=(await client.query("SELECT * FROM marketplace_owner_settlement_records WHERE id=$1 FOR UPDATE",[req.params.id])).rows[0];
  if(!record||!['reported','in_transit'].includes(record.status)){await client.query('ROLLBACK');return reply.code(409).send({error:'Settlement record is not reconcilable'});}
  await client.query("SELECT pg_advisory_xact_lock(hashtext('owner-settlement'),hashtext($1))",[record.owner_user_id]);
  const account=(await client.query("SELECT id,owner_user_id,provider,settlement_currency,eligibility_status,verification_status FROM marketplace_owner_settlement_accounts WHERE id=$1 FOR UPDATE",[record.settlement_account_id])).rows[0];
  if(!account||account.owner_user_id!==record.owner_user_id||account.provider!==record.provider||account.settlement_currency!==record.currency||account.eligibility_status!=='eligible'||account.verification_status!=='verified'){
   await client.query('ROLLBACK');return reply.code(409).send({error:'Provider settlement account must remain eligible, verified and currency-matched'});
  }
  const gross=BigInt(record.gross_amount_minor),fee=BigInt(record.fee_amount_minor),net=BigInt(record.net_amount_minor);
  if(gross<=0n||fee<0n||gross-fee!==net||net<=0n){await client.query('ROLLBACK');return reply.code(409).send({error:'Settlement gross, fee and net amounts are inconsistent'});}
  const providerRef=providerClearingOwnerRef(record.provider);
  const clearingId=await ensureBillingAccount(client,{type:'psp_clearing',ownerRef:providerRef,currency:record.currency,normalBalance:'debit'});
  const bankId=await ensureBillingAccount(client,{type:'bank_cash',ownerRef:record.owner_user_id,currency:record.currency,normalBalance:'debit'});
  const clearingBalance=BigInt(await getBillingBalance(client,{type:'psp_clearing',ownerRef:providerRef,currency:record.currency}));
  if(clearingBalance<gross){await client.query('ROLLBACK');return reply.code(409).send({error:'Insufficient verified provider clearing balance; do not reconcile funds that have not been received'});}
  const postings=[{accountId:bankId,debit:net},{accountId:clearingId,credit:gross}];
  if(fee>0n){
   const feeId=await ensureBillingAccount(client,{type:'provider_fee_expense',ownerRef:providerRef,currency:record.currency,normalBalance:'debit'});
   postings.splice(1,0,{accountId:feeId,debit:fee});
  }
  await postBalancedTransaction(client,{idempotencyKey:'settlement-reconciled:'+record.id,source:'provider_settlement',description:'Provider settlement reconciled to PT bank account',metadata:{provider:record.provider,externalPayoutReference:record.external_payout_reference,grossAmountMinor:String(gross),feeAmountMinor:String(fee),netAmountMinor:String(net),bankStatementReference:bankReference},createdBy:req.user.id,postings});
  await client.query("UPDATE marketplace_owner_settlement_records SET status='reconciled',bank_statement_reference=$1,settled_at=$2,updated_at=now() WHERE id=$3",[bankReference,req.body.settledAt||new Date().toISOString(),record.id]);
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.settlement_reconciled','owner_settlement_record',$2,$3::jsonb)",[req.user.id,req.params.id,JSON.stringify({provider:record.provider,grossAmountMinor:String(gross),feeAmountMinor:String(fee),netAmountMinor:String(net),bankStatementReference:bankReference})]);
  await client.query('COMMIT');return {id:record.id,status:'reconciled',grossAmountMinor:String(gross),feeAmountMinor:String(fee),netAmountMinor:String(net)};
 }catch(error){await client.query('ROLLBACK');if(error.code==='23505')return reply.code(409).send({error:'Bank statement reference has already been used for another settlement'});throw error;}finally{client.release();}
});
app.post('/api/v1/integrations/lemon-squeezy/buyer-webhook',{config:{rawBody:true}},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const secret=process.env.LEMON_SQUEEZY_WEBHOOK_SECRET||'';
 if(!verifyLemonSqueezyWebhook(req.rawBody,req.headers['x-signature'],secret))return reply.code(401).send({error:'Invalid Lemon Squeezy webhook signature'});
 let body;try{body=JSON.parse(req.rawBody);}catch{return reply.code(400).send({error:'Invalid webhook JSON'});}
 const eventName=body?.meta?.event_name,headerEvent=String(req.headers['x-event-name']||'');
 if(typeof eventName!=='string'||!eventName||eventName.length>100||headerEvent!==eventName)return reply.code(400).send({error:'Webhook event header does not match the signed payload'});
 const hash=providerWebhookPayloadHash(req.rawBody),eventId=settlementEventIdentity('lemon_squeezy',body,null,hash);
 if(!eventId)return reply.code(400).send({error:'Missing Lemon Squeezy event identity'});
 if(eventName!=='order_created'){
  const refundEvents=['order_refunded','subscription_payment_refunded','dispute_created','dispute_resolved'];
  const resourceId=String(body?.data?.id||''),resourceType=String(body?.data?.type||'');
  const eventAttributes=body?.data?.attributes||{};
  const linkedOrderId=resourceType==='orders'?resourceId:String(eventAttributes.order_id||eventAttributes.order?.data?.id||'');
  const storeMatches=Boolean(process.env.LEMON_SQUEEZY_STORE_ID)&&String(eventAttributes.store_id||'')===String(process.env.LEMON_SQUEEZY_STORE_ID);
  const modeMatches=typeof eventAttributes.test_mode==='boolean'&&eventAttributes.test_mode===(process.env.LEMON_SQUEEZY_TEST_MODE==='true');
  const requiresPaymentReview=refundEvents.includes(eventName)&&/^[0-9]{1,24}$/.test(linkedOrderId)&&storeMatches&&modeMatches;
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   let linkedIntent=null;
   const customIntentId=String(body?.meta?.custom_data?.wallet_topup_intent_id||'');
   // Read only to discover the wallet lock key. Acquire the wallet lock before
   // taking the intent row lock so a concurrent Buyer debit cannot slip
   // between a refund event and its durable hold.
   if(/^[0-9a-f-]{36}$/i.test(customIntentId))linkedIntent=(await client.query("SELECT * FROM marketplace_alt_payment_intents WHERE id=$1 AND payment_method='lemon_squeezy'",[customIntentId])).rows[0];
   if(!linkedIntent&&requiresPaymentReview)linkedIntent=(await client.query("SELECT * FROM marketplace_alt_payment_intents WHERE payment_method='lemon_squeezy' AND transaction_reference=$1",[linkedOrderId])).rows[0];
   let walletHoldCreated=false;
   const canBindUnclaimedOrder=linkedIntent&&!linkedIntent.transaction_reference&&['pending','awaiting_payment','manual_review'].includes(linkedIntent.status);
   if(linkedIntent&&requiresPaymentReview&&(String(linkedIntent.transaction_reference||'')===linkedOrderId||canBindUnclaimedOrder)){
    await lockBuyerWalletForException(client,linkedIntent.customer_id,linkedIntent.wallet_currency||'USD');
    linkedIntent=(await client.query("SELECT * FROM marketplace_alt_payment_intents WHERE id=$1 AND payment_method='lemon_squeezy' FOR UPDATE",[linkedIntent.id])).rows[0];
    const orderStillMatches=linkedIntent&&(String(linkedIntent.transaction_reference||'')===linkedOrderId||(!linkedIntent.transaction_reference&&['pending','awaiting_payment','manual_review'].includes(linkedIntent.status)));
    if(orderStillMatches){
     await client.query("UPDATE marketplace_alt_payment_intents SET status='manual_review',transaction_reference=COALESCE(transaction_reference,$2),updated_at=now() WHERE id=$1 AND status IN ('pending','paid','awaiting_payment','manual_review')",[linkedIntent.id,linkedOrderId]);
     await client.query("INSERT INTO marketplace_alt_payment_events(payment_intent_id,provider,external_event_id,payload_hash,verification_method,verification_status) VALUES($1,'lemon_squeezy',$2,$3,'lemon_squeezy_webhook','pending') ON CONFLICT(provider,external_event_id) DO NOTHING",[linkedIntent.id,eventId,hash]);
     const holdInsert=await client.query("INSERT INTO marketplace_wallet_payment_holds(customer_id,payment_intent_id,provider,external_event_id,currency,amount_minor,reason,status) VALUES($1,$2,'lemon_squeezy',$3,$4,$5,$6,'active') ON CONFLICT(provider,external_event_id) DO NOTHING RETURNING id",[linkedIntent.customer_id,linkedIntent.id,eventId,linkedIntent.wallet_currency||'USD',linkedIntent.amount_minor,eventName]);
     walletHoldCreated=Boolean(holdInsert.rowCount);
    }
   }
   const webhookInsert=await client.query("INSERT INTO marketplace_provider_webhook_events(provider,external_event_id,event_type,payload_hash,signature_scheme,signature_valid,processing_status,related_order_id) VALUES('lemon_squeezy',$1,$2,$3,'hmac_sha256',true,'manual_review',$4) ON CONFLICT(provider,external_event_id) DO NOTHING RETURNING id",[eventId,eventName,hash,requiresPaymentReview?linkedOrderId:null]);
   if(!webhookInsert.rowCount){
    const priorWebhook=(await client.query("SELECT payload_hash,event_type FROM marketplace_provider_webhook_events WHERE provider='lemon_squeezy' AND external_event_id=$1 FOR UPDATE",[eventId])).rows[0];
    const incoming=Buffer.from(hash,'hex'),stored=Buffer.from(priorWebhook?.payload_hash||'','hex');
    if(!priorWebhook||priorWebhook.event_type!==eventName||incoming.length!==stored.length||!timingSafeEqual(incoming,stored)){await client.query('ROLLBACK');return reply.code(409).send({error:'Lemon Squeezy event identity was reused with a different payload'});}
   }
   await client.query('COMMIT');return {accepted:true,processing:'manual_review',walletHoldCreated};
  }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
 }
 const orderId=String(body?.data?.id||''),intentId=String(body?.meta?.custom_data?.wallet_topup_intent_id||'');
 if(!/^[0-9]{1,24}$/.test(orderId)||!/^[0-9a-f-]{36}$/i.test(intentId))return reply.code(400).send({error:'Invalid Lemon Squeezy order or payment intent reference'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const intent=(await client.query("SELECT * FROM marketplace_alt_payment_intents WHERE id=$1 FOR UPDATE",[intentId])).rows[0];
  if(!intent||intent.payment_method!=='lemon_squeezy'){await client.query('ROLLBACK');return {accepted:true,processing:'manual_review',reason:'payment_intent_not_found'};}
  const priorRefundEvents=(await client.query("SELECT external_event_id,event_type,payload_hash FROM marketplace_provider_webhook_events WHERE provider='lemon_squeezy' AND related_order_id=$1 AND event_type IN ('order_refunded','subscription_payment_refunded','dispute_created','dispute_resolved') ORDER BY external_event_id ASC FOR UPDATE",[orderId])).rows;
  if(priorRefundEvents.length){
   await lockBuyerWalletForException(client,intent.customer_id,intent.wallet_currency||'USD');
   await client.query("UPDATE marketplace_alt_payment_intents SET status='manual_review',transaction_reference=COALESCE(transaction_reference,$2),updated_at=now() WHERE id=$1",[intent.id,orderId]);
   let walletHoldCreated=false;
   for(const priorEvent of priorRefundEvents){
    await client.query("INSERT INTO marketplace_alt_payment_events(payment_intent_id,provider,external_event_id,payload_hash,verification_method,verification_status) VALUES($1,'lemon_squeezy',$2,$3,'lemon_squeezy_webhook','pending') ON CONFLICT(provider,external_event_id) DO NOTHING",[intent.id,priorEvent.external_event_id,priorEvent.payload_hash]);
    const holdInsert=await client.query("INSERT INTO marketplace_wallet_payment_holds(customer_id,payment_intent_id,provider,external_event_id,currency,amount_minor,reason,status) VALUES($1,$2,'lemon_squeezy',$3,$4,$5,$6,'active') ON CONFLICT(provider,external_event_id) DO NOTHING RETURNING id",[intent.customer_id,intent.id,priorEvent.external_event_id,intent.wallet_currency||'USD',intent.amount_minor,priorEvent.event_type]);
    walletHoldCreated=walletHoldCreated||Boolean(holdInsert.rowCount);
   }
   await client.query('COMMIT');return {accepted:true,processing:'manual_review',reason:'prior_refund_or_dispute_exception',walletHoldCreated};
  }
  const prior=(await client.query("SELECT payment_intent_id,payload_hash FROM marketplace_alt_payment_events WHERE provider='lemon_squeezy' AND external_event_id=$1 FOR UPDATE",[orderId])).rows[0];
  if(prior){
   if(String(prior.payment_intent_id)!==String(intent.id)||prior.payload_hash!==hash){await client.query('ROLLBACK');return reply.code(409).send({error:'Lemon Squeezy order identity was reused with a different payment intent or payload'});}
   if(intent.status==='paid'&&String(intent.transaction_reference)===orderId){await client.query('COMMIT');return {accepted:true,duplicate:true,status:'paid'};}
  }
  const testMode=process.env.LEMON_SQUEEZY_TEST_MODE==='true';
  const valid=validateLemonSqueezyWalletOrder(body,{storeId:process.env.LEMON_SQUEEZY_STORE_ID,variantId:process.env.LEMON_SQUEEZY_VARIANT_ID,amountMinor:Number(intent.amount_minor),intentId:intent.id,testMode});
  if(!valid.ok||!['pending','awaiting_payment'].includes(intent.status)||new Date(intent.expires_at).getTime()<Date.now()){
   if(['pending','awaiting_payment'].includes(intent.status))await client.query("UPDATE marketplace_alt_payment_intents SET status='manual_review',updated_at=now() WHERE id=$1",[intent.id]);
   await client.query("INSERT INTO marketplace_alt_payment_events(payment_intent_id,provider,external_event_id,payload_hash,verification_method,verification_status) VALUES($1,'lemon_squeezy',$2,$3,'lemon_squeezy_webhook','pending') ON CONFLICT(provider,external_event_id) DO NOTHING",[intent.id,orderId,hash]);
   await client.query('COMMIT');return {accepted:true,processing:'manual_review',reason:valid.reason||'intent_not_active'};
  }
  if(prior){await client.query('ROLLBACK');return reply.code(409).send({error:'Lemon Squeezy order was already associated with another processing attempt'});}
  const walletId=await ensureBillingAccount(client,{type:'buyer_wallet',ownerRef:intent.customer_id,currency:'USD',normalBalance:'credit'});
  const clearingId=await ensureBillingAccount(client,{type:'psp_clearing',ownerRef:providerClearingOwnerRef('lemon_squeezy'),currency:'USD',normalBalance:'debit'});
  await postBalancedTransaction(client,{idempotencyKey:'alt-wallet-topup:'+intent.id,source:'wallet_topup',description:'Lemon Squeezy wallet top-up',metadata:{provider:'lemon_squeezy',orderId,checkoutId:intent.provider_reference},postings:[{accountId:clearingId,debit:intent.amount_minor},{accountId:walletId,credit:intent.amount_minor}]});
  await client.query("INSERT INTO marketplace_alt_payment_events(payment_intent_id,provider,external_event_id,payload_hash,verification_method,verification_status) VALUES($1,'lemon_squeezy',$2,$3,'lemon_squeezy_webhook','verified')",[intent.id,orderId,hash]);
  await client.query("UPDATE marketplace_alt_payment_intents SET status='paid',transaction_reference=$1,paid_at=now(),updated_at=now() WHERE id=$2",[orderId,intent.id]);
  await client.query('COMMIT');return {accepted:true,status:'paid',walletCurrency:'USD',amountMinor:intent.amount_minor};
 }catch(error){await client.query('ROLLBACK');if(error.code==='23505')return reply.code(409).send({error:'Lemon Squeezy order has already been claimed'});throw error;}finally{client.release();}
});
app.get('/api/v1/admin/wallet-payments',async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 if(req.user.role!=='admin')return reply.code(403).send({error:'Admin role required'});
 await pool.query("UPDATE marketplace_alt_payment_intents SET status='expired',updated_at=now() WHERE payment_method='payoneer_transfer' AND status='awaiting_payment' AND expires_at<=now()");
 const {rows}=await pool.query("SELECT i.id,i.customer_id,c.email AS customer_email,i.wallet_currency,i.amount_minor,i.asset_code,i.asset_amount,i.provider_reference,i.status,i.expires_at,i.created_at,e.external_event_id AS late_transfer_reference,e.verification_status AS late_transfer_status FROM marketplace_alt_payment_intents i JOIN marketplace_customers c ON c.id=i.customer_id LEFT JOIN LATERAL (SELECT external_event_id,verification_status FROM marketplace_alt_payment_events WHERE payment_intent_id=i.id AND provider='payoneer_transfer' ORDER BY created_at DESC LIMIT 1) e ON true WHERE i.payment_method='payoneer_transfer' AND i.status IN ('awaiting_payment','expired','manual_review') ORDER BY i.created_at ASC LIMIT 100");
 return {items:rows};
});
app.post('/api/v1/admin/wallet-payments/:id/confirm',{schema:{body:{type:'object',additionalProperties:false,required:['bankStatementReference','payerApprovalReference','note'],properties:{bankStatementReference:{type:'string',minLength:3,maxLength:200},payerApprovalReference:{type:'string',minLength:3,maxLength:200},note:{type:'string',minLength:8,maxLength:500}}}}},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 if(req.user.role!=='admin')return reply.code(403).send({error:'Independent admin confirmation required'});
 if(process.env.PAYONEER_RECEIVING_ACCOUNT_ENABLED!=='true')return reply.code(503).send({error:'Payoneer receiving-account credits are disabled pending provider eligibility confirmation'});
 const bankReferenceRaw=String(req.body.bankStatementReference||'');
 let bankReference;try{bankReference=normalizeExternalReference(bankReferenceRaw);}catch{return reply.code(400).send({error:'Invalid bank statement reference'});}
 const payerApprovalReference=String(req.body.payerApprovalReference||'').normalize('NFKC').trim();
 const note=String(req.body.note||'').normalize('NFKC').trim();
 if(payerApprovalReference.length<3||note.length<8)return reply.code(400).send({error:'Independent payer approval reference and review note are required'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const intent=(await client.query("SELECT * FROM marketplace_alt_payment_intents WHERE id=$1 FOR UPDATE",[req.params.id])).rows[0];
  if(!intent||intent.payment_method!=='payoneer_transfer'||intent.status!=='awaiting_payment'){await client.query('ROLLBACK');return reply.code(409).send({error:'Payoneer transfer intent is not awaiting confirmation'});}
  if(new Date(intent.expires_at).getTime()<=Date.now()){
   await client.query("UPDATE marketplace_alt_payment_intents SET status='expired',updated_at=now() WHERE id=$1",[intent.id]);
   await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.payoneer_late_transfer_required','wallet_payment_intent',$2,$3::jsonb)",[req.user.id,intent.id,JSON.stringify({reason:'expired_before_admin_confirmation',bankStatementReference:bankReference})]);
   await client.query('COMMIT');return reply.code(409).send({error:'Payoneer transfer intent expired; use the late-transfer evidence review. No wallet credit was made.'});
  }
  await client.query("SELECT pg_advisory_xact_lock(hashtext('payoneer-bank-statement-reference'),hashtext($1))",[bankReference]);
  const reservedEvent=await client.query("INSERT INTO marketplace_alt_payment_events(payment_intent_id,provider,external_event_id,payload_hash,verification_method,verification_status) VALUES($1,'payoneer_transfer',$2,$3,'manual_bank_review','verified') ON CONFLICT(provider,external_event_id) DO NOTHING RETURNING payment_intent_id",[intent.id,bankReference,createHash('sha256').update(bankReference).digest('hex')]);
  if(!reservedEvent.rowCount){await client.query('ROLLBACK');return reply.code(409).send({error:'Payoneer bank statement reference has already been used'});}
  const walletId=await ensureBillingAccount(client,{type:'buyer_wallet',ownerRef:intent.customer_id,currency:'IDR',normalBalance:'credit'});
  const clearingId=await ensureBillingAccount(client,{type:'psp_clearing',ownerRef:providerClearingOwnerRef('payoneer_transfer'),currency:'IDR',normalBalance:'debit'});
  await postBalancedTransaction(client,{idempotencyKey:'alt-wallet-topup:'+intent.id,source:'wallet_topup',description:'Payoneer bank transfer wallet top-up',metadata:{bankStatementReference:bankReference,payerApprovalReference,note},createdBy:req.user.id,postings:[{accountId:clearingId,debit:intent.amount_minor},{accountId:walletId,credit:intent.amount_minor}]});
  await client.query("UPDATE marketplace_alt_payment_intents SET status='paid',transaction_reference=$1,paid_at=now(),updated_at=now() WHERE id=$2",[bankReference,intent.id]);
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.payoneer_transfer_confirmed','wallet_payment_intent',$2,$3::jsonb)",[req.user.id,intent.id,JSON.stringify({bankStatementReference:bankReference,payerApprovalReference,note})]);
  await client.query('COMMIT');return {id:intent.id,status:'paid'};
 }catch(error){await client.query('ROLLBACK');if(error.code==='23505')return reply.code(409).send({error:'Bank statement reference has already been used'});throw error;}finally{client.release();}
});
app.post('/api/v1/admin/wallet-payments/:id/late-review',{schema:{body:{type:'object',additionalProperties:false,required:['bankStatementReference','payerApprovalReference','note'],properties:{bankStatementReference:{type:'string',minLength:3,maxLength:200},payerApprovalReference:{type:'string',minLength:3,maxLength:200},note:{type:'string',minLength:8,maxLength:500}}}}},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 if(req.user.role!=='admin')return reply.code(403).send({error:'Independent admin review required'});
 if(process.env.PAYONEER_RECEIVING_ACCOUNT_ENABLED!=='true')return reply.code(503).send({error:'Payoneer receiving-account review is disabled'});
 let bankReference;try{bankReference=normalizeExternalReference(req.body.bankStatementReference);}catch{return reply.code(400).send({error:'Invalid bank statement reference'});}
 const payerApprovalReference=String(req.body.payerApprovalReference||'').normalize('NFKC').trim();
 const note=String(req.body.note||'').normalize('NFKC').trim();
 if(payerApprovalReference.length<3||note.length<8)return reply.code(400).send({error:'Independent payer approval reference and review note are required'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const intent=(await client.query("SELECT * FROM marketplace_alt_payment_intents WHERE id=$1 FOR UPDATE",[req.params.id])).rows[0];
  if(!intent||intent.payment_method!=='payoneer_transfer'){await client.query('ROLLBACK');return reply.code(404).send({error:'Payoneer transfer intent not found'});}
  if(intent.status==='awaiting_payment'&&new Date(intent.expires_at).getTime()<=Date.now()){
   await client.query("UPDATE marketplace_alt_payment_intents SET status='expired',updated_at=now() WHERE id=$1",[intent.id]);intent.status='expired';
  }
  if(!['expired','manual_review'].includes(intent.status)){await client.query('ROLLBACK');return reply.code(409).send({error:'Late-transfer evidence can only be recorded for expired or manual-review intents'});}
  await client.query("SELECT pg_advisory_xact_lock(hashtext('payoneer-bank-statement-reference'),hashtext($1))",[bankReference]);
  const inserted=await client.query("INSERT INTO marketplace_alt_payment_events(payment_intent_id,provider,external_event_id,payload_hash,verification_method,verification_status) VALUES($1,'payoneer_transfer',$2,$3,'manual_bank_review','pending') ON CONFLICT(provider,external_event_id) DO NOTHING RETURNING id",[intent.id,bankReference,createHash('sha256').update(bankReference).digest('hex')]);
  if(!inserted.rowCount){
   const prior=(await client.query("SELECT payment_intent_id,verification_status FROM marketplace_alt_payment_events WHERE provider='payoneer_transfer' AND external_event_id=$1 FOR UPDATE",[bankReference])).rows[0];
   if(prior?.payment_intent_id===intent.id&&prior.verification_status==='pending'){await client.query('COMMIT');return {id:intent.id,status:'manual_review',credited:false,duplicate:true};}
   await client.query('ROLLBACK');return reply.code(409).send({error:'Payoneer statement reference has already been recorded'});
  }
  await client.query("UPDATE marketplace_alt_payment_intents SET status='manual_review',updated_at=now() WHERE id=$1",[intent.id]);
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.payoneer_late_transfer_recorded','wallet_payment_intent',$2,$3::jsonb)",[req.user.id,intent.id,JSON.stringify({bankStatementReference:bankReference,payerApprovalReference,note,credited:false})]);
  await client.query('COMMIT');return {id:intent.id,status:'manual_review',credited:false};
 }catch(error){await client.query('ROLLBACK');if(error.code==='23505')return reply.code(409).send({error:'Payoneer statement reference has already been recorded'});throw error;}finally{client.release();}
});
app.get('/api/v1/admin/wallet-payment-holds',async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 if(req.user.role!=='admin')return reply.code(403).send({error:'Admin access required'});
 const items=(await pool.query("SELECT h.id,h.customer_id,c.email,h.payment_intent_id,h.provider,h.external_event_id,h.currency,h.amount_minor,h.reason,h.status,h.created_at FROM marketplace_wallet_payment_holds h JOIN marketplace_customers c ON c.id=h.customer_id WHERE h.status='active' ORDER BY h.created_at ASC LIMIT 200")).rows;
 const unlinkedEvents=(await pool.query("SELECT e.external_event_id,e.event_type,e.processing_status FROM marketplace_provider_webhook_events e WHERE e.provider='lemon_squeezy' AND e.processing_status='manual_review' AND e.event_type IN ('order_refunded','subscription_payment_refunded','dispute_created','dispute_resolved') AND NOT EXISTS(SELECT 1 FROM marketplace_wallet_payment_holds h WHERE h.provider=e.provider AND h.external_event_id=e.external_event_id) AND NOT EXISTS(SELECT 1 FROM marketplace_wallet_payment_exception_reviews r WHERE r.provider=e.provider AND r.external_event_id=e.external_event_id) ORDER BY e.external_event_id ASC LIMIT 100")).rows;
 return {items,unlinkedEvents};
});
app.post('/api/v1/admin/wallet-payment-exceptions/:eventId/resolve',{schema:{params:{type:'object',additionalProperties:false,required:['eventId'],properties:{eventId:{type:'string',minLength:1,maxLength:255}}},body:{type:'object',additionalProperties:false,required:['resolutionReference','resolutionNote'],properties:{resolutionReference:{type:'string',minLength:3,maxLength:500,pattern:'.*\\S.*'},resolutionNote:{type:'string',minLength:8,maxLength:1000,pattern:'.*\\S.*'}}}}},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 if(req.user.role!=='admin')return reply.code(403).send({error:'Admin access required'});
 if(req.body.resolutionReference.trim().length<3||req.body.resolutionNote.trim().length<8)return reply.code(400).send({error:'Resolution reference must contain 3 characters and note must contain 8 characters after trimming'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const event=(await client.query("SELECT * FROM marketplace_provider_webhook_events WHERE provider='lemon_squeezy' AND external_event_id=$1 AND event_type IN ('order_refunded','subscription_payment_refunded','dispute_created','dispute_resolved') AND processing_status='manual_review' FOR UPDATE",[req.params.eventId])).rows[0];
  if(!event){await client.query('ROLLBACK');return reply.code(404).send({error:'Unlinked provider exception not found or already resolved'});}
  const hold=(await client.query("SELECT id FROM marketplace_wallet_payment_holds WHERE provider='lemon_squeezy' AND external_event_id=$1",[req.params.eventId])).rows[0];
  if(hold){await client.query('ROLLBACK');return reply.code(409).send({error:'This provider event has a linked wallet hold; resolve the hold instead'});}
  const inserted=await client.query("INSERT INTO marketplace_wallet_payment_exception_reviews(provider,external_event_id,event_type,resolution_reference,resolution_note,resolved_by) VALUES('lemon_squeezy',$1,$2,$3,$4,$5) ON CONFLICT(provider,external_event_id) DO NOTHING RETURNING id",[req.params.eventId,event.event_type,req.body.resolutionReference.trim(),req.body.resolutionNote.trim(),req.user.id]);
  if(!inserted.rowCount){await client.query('ROLLBACK');return reply.code(409).send({error:'Provider exception has already been resolved'});}
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.wallet_payment_exception_resolved','provider_webhook_event',$2,$3::jsonb)",[req.user.id,req.params.eventId,JSON.stringify({provider:'lemon_squeezy',eventType:event.event_type,resolutionReference:req.body.resolutionReference.trim(),resolutionNote:req.body.resolutionNote.trim()})]);
  await client.query('COMMIT');return {externalEventId:req.params.eventId,status:'resolved'};
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
});
app.post('/api/v1/admin/wallet-payment-holds/:id/release',{schema:{params:{type:'object',additionalProperties:false,required:['id'],properties:{id:{type:'string',format:'uuid'}}},body:{type:'object',additionalProperties:false,required:['resolutionReference','resolutionNote'],properties:{resolutionReference:{type:'string',minLength:3,maxLength:500,pattern:'.*\\S.*'},resolutionNote:{type:'string',minLength:8,maxLength:1000,pattern:'.*\\S.*'}}}}},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 if(req.user.role!=='admin')return reply.code(403).send({error:'Admin access required'});
 if(req.body.resolutionReference.trim().length<3||req.body.resolutionNote.trim().length<8)return reply.code(400).send({error:'Resolution reference must contain 3 characters and note must contain 8 characters after trimming'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const hold=(await client.query("SELECT * FROM marketplace_wallet_payment_holds WHERE id=$1 FOR UPDATE",[req.params.id])).rows[0];
  if(!hold){await client.query('ROLLBACK');return reply.code(404).send({error:'Wallet payment hold not found'});}
  if(hold.status==='released'){await client.query('COMMIT');return {id:hold.id,status:'released',duplicate:true};}
  await client.query("UPDATE marketplace_wallet_payment_holds SET status='released',released_at=now(),released_by=$1,resolution_reference=$2,resolution_note=$3 WHERE id=$4",[req.user.id,req.body.resolutionReference.trim(),req.body.resolutionNote.trim(),hold.id]);
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.wallet_payment_hold_released','wallet_payment_hold',$2,$3::jsonb)",[req.user.id,hold.id,JSON.stringify({provider:hold.provider,externalEventId:hold.external_event_id,currency:hold.currency,amountMinor:hold.amount_minor,resolutionReference:req.body.resolutionReference.trim(),resolutionNote:req.body.resolutionNote.trim()})]);
  await client.query('COMMIT');return {id:hold.id,status:'released'};
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
});
app.post('/api/v1/integrations/settlements/lemon-squeezy/webhook',{config:{rawBody:true}},async(req,reply)=>{
 const secret=process.env.LEMON_SQUEEZY_WEBHOOK_SECRET||'';
 if(!verifyLemonSqueezyWebhook(req.rawBody,req.headers['x-signature'],secret))return reply.code(401).send({error:'Invalid Lemon Squeezy webhook signature'});
 let body;try{body=JSON.parse(req.rawBody);}catch{return reply.code(400).send({error:'Invalid webhook JSON'});}
 const hash=providerWebhookPayloadHash(req.rawBody),eventId=settlementEventIdentity('lemon_squeezy',body,null,hash);
 if(!eventId)return reply.code(400).send({error:'Missing Lemon Squeezy event identity'});
 const result=await pool.query("INSERT INTO marketplace_provider_webhook_events(provider,external_event_id,event_type,payload_hash,signature_scheme,signature_valid,processing_status) VALUES('lemon_squeezy',$1,$2,$3,'hmac_sha256',true,'manual_review') ON CONFLICT(provider,external_event_id) DO NOTHING RETURNING id",[eventId,body.meta.event_name,hash]);
 if(!result.rowCount){
  const prior=(await pool.query("SELECT payload_hash FROM marketplace_provider_webhook_events WHERE provider='lemon_squeezy' AND external_event_id=$1",[eventId])).rows[0];
  if(!prior)return reply.code(409).send({error:'Settlement event conflict'});
  const incoming=Buffer.from(hash,'hex'),stored=Buffer.from(prior.payload_hash,'hex');
  if(incoming.length!==stored.length||!timingSafeEqual(incoming,stored))return reply.code(409).send({error:'Lemon Squeezy event identity was reused with a different payload'});
 }
 return {accepted:true,duplicate:!result.rowCount,processing:'manual_review'};
});
app.get('/api/v1/admin/marketplace-refunds',async(req,reply)=>{
 if(req.user.role!=='admin')return reply.code(403).send({error:'Independent admin review required'});
 const jobs=(await pool.query(
  "SELECT u.id AS usage_id,COALESCE(j.entitlement_id,u.entitlement_id) AS entitlement_id,j.amount_minor,j.currency, " +
  "CASE WHEN j.status='manual_review' THEN j.status ELSE 'manual_review' END AS status, " +
  "COALESCE(j.attempts,0) AS attempts,COALESCE(j.last_error,'Upstream outcome unknown; manual reconciliation required') AS last_error, " +
  "u.occurred_at AS created_at,COALESCE(j.updated_at,i.updated_at) AS updated_at,(j.usage_id IS NOT NULL) AS billable " +
  "FROM marketplace_mcp_call_idempotency i JOIN marketplace_buyer_tool_usage u ON u.id=i.usage_id " +
  "LEFT JOIN marketplace_call_refund_jobs j ON j.usage_id=u.id " +
  "WHERE (i.status='unknown' AND u.outcome='pending' AND (j.usage_id IS NULL OR j.status='manual_review')) " +
  "OR (j.status='manual_review' AND u.outcome='failure') " +
  "ORDER BY COALESCE(j.updated_at,i.updated_at) ASC LIMIT 100"
 )).rows;
 return {jobs};
});
app.post('/api/v1/admin/marketplace-refunds/:usageId/resolve',{schema:{body:{type:'object',additionalProperties:false,required:['decision','note'],properties:{decision:{type:'string',enum:['refund','no_refund','failure','success']},note:{type:'string',minLength:8,maxLength:500}}}}},async(req,reply)=>{
 if(req.user.role!=='admin')return reply.code(403).send({error:'Independent admin review required'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const usage=(await client.query(
   "SELECT u.id,u.outcome,u.entitlement_id,i.id AS idempotency_id,i.status AS idempotency_status " +
   "FROM marketplace_buyer_tool_usage u JOIN marketplace_mcp_call_idempotency i ON i.usage_id=u.id " +
   "WHERE u.id=$1 FOR UPDATE OF u,i",[req.params.usageId]
  )).rows[0];
  if(!usage){await client.query('ROLLBACK');return reply.code(409).send({error:'Usage or idempotency record is missing; reconcile before resolving'});}
  const job=(await client.query("SELECT usage_id,status,entitlement_id FROM marketplace_call_refund_jobs WHERE usage_id=$1 FOR UPDATE",[usage.id])).rows[0]||null;
  const isUnknown=usage.idempotency_status==='unknown'&&usage.outcome==='pending';
  if(isUnknown&&job&&job.status!=='manual_review'){await client.query('ROLLBACK');return reply.code(409).send({error:'Billable call has not entered manual review; refresh the queue before resolving'});}
  const retryFailedRefund=Boolean(job&&job.status==='manual_review'&&usage.outcome==='failure');
  if(!isUnknown&&!retryFailedRefund){await client.query('ROLLBACK');return reply.code(409).send({error:'Only unresolved calls or exhausted confirmed refunds can be resolved'});}
  const billable=Boolean(job);
  let status=job?.status||'not_required';
  let outcome=usage.outcome;
  if(isUnknown){
   if(billable&& !['refund','no_refund'].includes(req.body.decision)){await client.query('ROLLBACK');return reply.code(400).send({error:'Billable calls require a refund or no_refund decision'});}
   if(!billable&& !['failure','success'].includes(req.body.decision)){await client.query('ROLLBACK');return reply.code(400).send({error:'Unbilled calls require a failure or success decision'});}
   const failedOutcome=billable?req.body.decision==='refund':req.body.decision==='failure';
   outcome=failedOutcome?'failure':'success';
   status=billable?(failedOutcome?'pending':'not_required'):'not_required';
   if(outcome==='failure'){
    const entitlementId=job?.entitlement_id||usage.entitlement_id;
    if(!entitlementId){await client.query('ROLLBACK');return reply.code(409).send({error:'The consumed entitlement is missing; quota restoration is blocked pending ledger review'});}
    const restored=await client.query("UPDATE api_purchase_entitlements SET calls_used=GREATEST(calls_used-1,0) WHERE id=$1 AND calls_used>0 RETURNING id",[entitlementId]);
    if(!restored.rowCount){await client.query('ROLLBACK');return reply.code(409).send({error:'Entitlement quota was already restored or is inconsistent; manual accounting review required'});}
   }
   await client.query("UPDATE marketplace_buyer_tool_usage SET outcome=$1 WHERE id=$2 AND outcome='pending'",[outcome,usage.id]);
   await client.query(
    "UPDATE marketplace_mcp_call_idempotency SET status='completed',response=$1::jsonb,updated_at=now() WHERE id=$2 AND status='unknown'",
    [JSON.stringify(outcome==='failure'
      ?{jsonrpc:'2.0',id:null,error:{code:-32007,message:billable?'Administrator confirmed failure; refund processing has been initiated.':'Administrator confirmed failure; the included/free quota has been restored.'}}
      :{jsonrpc:'2.0',id:null,result:{content:[{type:'text',text:'Administrator reconciled this call as successful. The original upstream response is unavailable.'}],reconciled:true}}),usage.idempotency_id]
   );
  }else{
   if(req.body.decision!=='refund'){await client.query('ROLLBACK');return reply.code(409).send({error:'A confirmed failed billable call must be refunded; only retrying the refund is permitted'});}
   status='pending';
  }
  if(job){
   await client.query("UPDATE marketplace_call_refund_jobs SET status=$1,attempts=0,next_attempt_at=now(),last_error=$2,updated_at=now() WHERE usage_id=$3",[status,'Admin review: '+req.body.note,usage.id]);
  }
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.marketplace_call_reconciled','marketplace_buyer_tool_usage',$2,$3::jsonb)",[req.user.id,usage.id,JSON.stringify({decision:req.body.decision,note:req.body.note,previousOutcome:usage.outcome,resolvedOutcome:outcome,billable})]);
  await client.query('COMMIT');
  if(status==='pending')processDueMarketplaceRefunds(pool,req.log,{limit:1}).catch(error=>req.log.error({err:error,usageId:usage.id},'Admin-approved refund attempt failed'));
  return {usageId:usage.id,status,outcome,billable};
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
});
app.setNotFoundHandler((req,reply)=>req.url.startsWith('/api/')?reply.code(404).send({error:'Not found'}):reply.code(404).type('text/plain').send('Not found'));
app.addHook('onClose', async()=>{ if(refundWorkerTimer)clearInterval(refundWorkerTimer); await runtime.closeAll(); if(pool) await pool.end(); });
try {
  if (pool) {
    await initDatabase();
    await bootstrapOwner({
      pool,
      ownerEmail,
      bootstrapEmail: process.env.BOOTSTRAP_ADMIN_EMAIL,
      bootstrapPassword: process.env.BOOTSTRAP_ADMIN_PASSWORD,
      hashPassword
    });
    const adminCount=Number((await pool.query("SELECT count(*)::int AS n FROM admin_users WHERE is_active=true AND role IN ('owner','admin')")).rows[0].n);
    if(runtimeConfig.production&&adminCount===0)throw new Error('Production startup blocked: create an active owner/admin identity before release.');
    if(runtimeConfig.production&&!Number((await pool.query("SELECT count(*)::int AS n FROM admin_users WHERE role='owner' AND is_active=true AND lower(email)=lower($1)",[ownerEmail])).rows[0].n))throw new Error('Production startup blocked: an active Owner account matching OWNER_EMAIL is required.');
    const saved=(await pool.query("SELECT id,name,transport,endpoint,secret_ref AS \"secretEnv\",enabled,status,created_at AS \"createdAt\" FROM mcp_connections WHERE transport='streamable-http' AND endpoint IS NOT NULL")).rows;
    for (const row of saved) { try { runtime.register({...row,secretEnv:row.secretEnv,enabled:false,status:'registered'}); } catch {} }
  } else if(runtimeConfig.production) {
    throw new Error('Production startup blocked: DATABASE_URL is required.');
  }
  await app.listen({ port, host });
  if(pool){
   refundWorkerTimer=setInterval(()=>processDueMarketplaceRefunds(pool,app.log).catch(error=>app.log.error({err:error},'Marketplace refund worker failed')),15000);
   refundWorkerTimer.unref();
   processDueMarketplaceRefunds(pool,app.log).catch(error=>app.log.error({err:error},'Initial marketplace refund recovery failed'));
  }
} catch (error) { app.log.error(error); process.exit(1); }

for (const signal of ['SIGINT','SIGTERM']) {
 process.once(signal, async () => {
  app.log.info({signal},'Graceful shutdown requested');
  try { await app.close(); process.exit(0); }
  catch (error) { app.log.error({err:error},'Graceful shutdown failed'); process.exit(1); }
 });
}
+values.length);}
 values.push(req.query.limit||50);
 const filter=where.length?'WHERE '+where.join(' AND '):'';
 const {rows}=await pool.query("SELECT d.id,d.beneficiary_type,d.beneficiary_id,d.provider,d.destination_kind,d.payout_currency,d.payout_asset,d.payout_network,d.payout_identifier_masked,d.ownership_proof_method,d.ownership_proof_verified_at,d.ownership_proof_reference,d.bank_code,d.account_name,d.account_last4,d.status,d.is_default,d.created_at,CASE WHEN d.beneficiary_type='owner' THEN COALESCE(op.company_name,op.legal_name) ELSE dp.display_name END AS beneficiary_name,CASE WHEN d.beneficiary_type='owner' THEN op.legal_name ELSE dp.legal_name END AS beneficiary_legal_name FROM marketplace_payout_destinations d LEFT JOIN marketplace_owner_profiles op ON d.beneficiary_type='owner' AND op.owner_user_id=d.beneficiary_id LEFT JOIN developer_profiles dp ON d.beneficiary_type='developer' AND dp.id=d.beneficiary_id "+filter+" ORDER BY d.created_at DESC LIMIT $"+values.length,values);
 return {items:rows,payoneerOutgoingPayoutEnabled:process.env.PAYONEER_OUTGOING_PAYOUT_ENABLED==='true'};
});
app.post('/api/v1/admin/payout-destinations/:id/reveal-payee',{config:{rateLimit:{max:10,timeWindow:'15 minutes'}}},async(req,reply)=>{
 if(req.user.role!=='admin')return reply.code(403).send({error:'Admin role required'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const destination=(await client.query("SELECT id,beneficiary_type,beneficiary_id,provider,destination_kind,payout_identifier_ciphertext,status FROM marketplace_payout_destinations WHERE id=$1 FOR UPDATE",[req.params.id])).rows[0];
  if(!destination||destination.beneficiary_type!=='owner'||destination.provider!=='payoneer_business'||destination.destination_kind!=='payoneer'||destination.status!=='pending'||!destination.payout_identifier_ciphertext){await client.query('ROLLBACK');return reply.code(404).send({error:'Pending Payoneer Mass Payout payee destination not found'});}
  const payeeId=decryptPayoutIdentifier(destination.payout_identifier_ciphertext);
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.payoneer_payee_id_revealed','payout_destination',$2,$3::jsonb)",[req.user.id,destination.id,JSON.stringify({beneficiaryId:destination.beneficiary_id,provider:destination.provider})]);
  await client.query('COMMIT');
  reply.header('Cache-Control','no-store, private');
  return {destinationId:destination.id,payeeId,warning:'Sensitive operational identifier. Use only to verify this registered payee in the Payoneer Mass Payout console.'};
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
});
app.post('/api/v1/admin/payout-destinations/:id/review',{schema:{body:{type:'object',additionalProperties:false,required:['decision'],properties:{decision:{type:'string',enum:['verified','disabled']},note:{type:'string',maxLength:500},proofReference:{type:'string',minLength:8,maxLength:500}}}}},async(req,reply)=>{
 if(req.user.role!=='admin')return reply.code(403).send({error:'Independent admin review required'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const destination=(await client.query("SELECT id,beneficiary_type,beneficiary_id,provider,destination_kind,status,ownership_proof_method,ownership_proof_verified_at FROM marketplace_payout_destinations WHERE id=$1 AND beneficiary_type IN ('owner','developer') FOR UPDATE",[req.params.id])).rows[0];
  if(!destination){await client.query('ROLLBACK');return reply.code(404).send({error:'Payout destination not found'});}
  if(req.body.decision==='verified'&&destination.status!=='pending'){await client.query('ROLLBACK');return reply.code(409).send({error:'Only pending payout destinations can be verified'});}
  if(req.body.decision==='disabled'){
   const activePayout=(await client.query("SELECT id,status FROM marketplace_payout_requests WHERE destination_id=$1 AND status IN ('requested','approved','processing','reconciliation_hold') ORDER BY requested_at LIMIT 1",[destination.id])).rows[0];
   if(activePayout){await client.query('ROLLBACK');return reply.code(409).send({error:'Payout destination cannot be disabled while an associated payout is active; cancel or settle the payout first',payoutId:activePayout.id,payoutStatus:activePayout.status});}
  }
  let proofMethod=destination.ownership_proof_method,proofVerifiedAt=destination.ownership_proof_verified_at,proofReference=null;
  if(req.body.decision==='verified'&&destination.destination_kind==='paypal'){
   if(destination.beneficiary_type!=='owner'||destination.provider!=='paypal_business'||!req.body.proofReference){await client.query('ROLLBACK');return reply.code(400).send({error:'PayPal requires an independently checked PayPal account ownership proof reference'});}
   proofReference=req.body.proofReference.trim();if(proofReference.length<8){await client.query('ROLLBACK');return reply.code(400).send({error:'PayPal ownership evidence reference must contain at least 8 non-space characters'});}proofMethod='manual_paypal_review';proofVerifiedAt=new Date().toISOString();
  }else if(req.body.decision==='verified'&&destination.destination_kind==='payoneer'){
   const note=String(req.body.note||'').trim(),proof=String(req.body.proofReference||'').trim();
   if(destination.beneficiary_type!=='owner'||destination.provider!=='payoneer_business'||process.env.PAYONEER_OUTGOING_PAYOUT_ENABLED!=='true'||proof.length<8||note.length<8){await client.query('ROLLBACK');return reply.code(400).send({error:'Payoneer payee must be active in the approved Mass Payout program; provide independent Payoneer status evidence and review notes'});}
   proofMethod='manual_payoneer_payee_review';proofVerifiedAt=new Date().toISOString();proofReference=proof;
  }else if(req.body.decision==='verified'&&destination.destination_kind==='bank'&&destination.beneficiary_type==='developer'){
   const note=String(req.body.note||'').trim(),evidence=String(req.body.proofReference||'').trim();
   if(note.length<8||evidence.length<8){await client.query('ROLLBACK');return reply.code(400).send({error:'Seller bank verification requires an independent review note and bank/provider evidence reference (minimum 8 characters each)'});}
   proofMethod='manual_bank_review';proofVerifiedAt=new Date().toISOString();proofReference=evidence;
  }else if(req.body.decision==='verified'&&destination.destination_kind==='crypto'){
   if(destination.beneficiary_type!=='owner'||destination.ownership_proof_method!=='wallet_signature'||!destination.ownership_proof_verified_at){await client.query('ROLLBACK');return reply.code(409).send({error:'A valid signed wallet ownership challenge is required before admin review'});}
  }
  const result=await client.query("UPDATE marketplace_payout_destinations SET status=$1,ownership_proof_method=COALESCE($2,ownership_proof_method),ownership_proof_reference=COALESCE($3,ownership_proof_reference),ownership_proof_verified_at=COALESCE($4,ownership_proof_verified_at),ownership_verified_by=CASE WHEN $2 IS NOT NULL THEN $5 ELSE ownership_verified_by END,updated_at=now() WHERE id=$6 RETURNING id,beneficiary_type,status,destination_kind,ownership_proof_method,ownership_proof_verified_at",[req.body.decision,['manual_paypal_review','manual_bank_review','manual_payoneer_payee_review'].includes(proofMethod)?proofMethod:null,proofReference,['manual_paypal_review','manual_bank_review','manual_payoneer_payee_review'].includes(proofMethod)?proofVerifiedAt:null,req.user.id,req.params.id]);
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.payout_destination_reviewed','payout_destination',$2,$3::jsonb)",[req.user.id,req.params.id,JSON.stringify({decision:req.body.decision,note:req.body.note||null,proofMethod:proofMethod||null,proofReference})]);
  await client.query('COMMIT');return result.rows[0];
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
});
app.post('/api/v1/admin/payouts/:id/review',{schema:{body:{type:'object',additionalProperties:false,required:['decision'],properties:{decision:{type:'string',enum:['approve','cancel']},note:{type:'string',maxLength:500}}}}},async(req,reply)=>{
 if(req.user.role!=='admin')return reply.code(403).send({error:'Independent admin review required'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const payout=(await client.query("SELECT * FROM marketplace_payout_requests WHERE id=$1 FOR UPDATE",[req.params.id])).rows[0];
  if(!payout||payout.status!=='requested'){await client.query('ROLLBACK');return reply.code(409).send({error:'Payout request is unavailable'});}
  if(req.body.decision==='cancel'){
   await client.query("UPDATE marketplace_payout_requests SET status='cancelled',reviewed_by=$1,review_note=$2,processed_at=now() WHERE id=$3",[req.user.id,req.body.note||null,payout.id]);
  } else {
   if(payout.beneficiary_type==='owner'){
    const profile=(await client.query("SELECT payout_kyc_status,merchant_verification_status,entity_type FROM marketplace_owner_profiles WHERE owner_user_id=$1 FOR UPDATE",[payout.beneficiary_id])).rows[0];
    if(!profile||profile.entity_type!=='perseroan_perorangan'||profile.payout_kyc_status!=='verified'||profile.merchant_verification_status!=='verified'){
     await client.query('ROLLBACK');return reply.code(409).send({error:'Owner merchant KYC must remain verified at payout approval'});
    }
    const destination=(await client.query("SELECT id,provider,destination_kind,payout_currency,payout_asset,payout_network,ownership_proof_method,ownership_proof_verified_at FROM marketplace_payout_destinations WHERE id=$1 AND beneficiary_type='owner' AND beneficiary_id=$2 AND status='verified' FOR UPDATE",[payout.destination_id,payout.beneficiary_id])).rows[0];
    const bankOk=destination&&payout.payout_provider===destination.provider&&payout.currency==='IDR'&&destination.destination_kind==='bank'&&destination.payout_currency==='IDR'&&destination.provider==='bank_transfer';
    const paypalOk=destination&&payout.payout_provider===destination.provider&&payout.currency==='USD'&&destination.destination_kind==='paypal'&&destination.provider==='paypal_business'&&destination.payout_currency==='USD'&&destination.ownership_proof_method==='manual_paypal_review'&&destination.ownership_proof_verified_at;
    const payoneerOk=destination&&process.env.PAYONEER_OUTGOING_PAYOUT_ENABLED==='true'&&payout.payout_provider===destination.provider&&payout.currency==='USD'&&destination.destination_kind==='payoneer'&&destination.provider==='payoneer_business'&&destination.payout_currency==='USD'&&destination.ownership_proof_method==='manual_payoneer_payee_review'&&destination.ownership_proof_verified_at;
    const cryptoRails={usdt_trc20:['USDT','TRC20',6],usdt_bep20:['USDT','BEP20',18],usdc_solana:['USDC','SOLANA',6]};
    const cryptoExpected=destination&&cryptoRails[destination.provider];
    const cryptoOk=destination&&payout.payout_provider===destination.provider&&cryptoPayoutRailConfigReady(destination.provider)&&payout.currency==='USD'&&destination.destination_kind==='crypto'&&destination.payout_currency==='USD'&&cryptoExpected&&destination.payout_asset===cryptoExpected[0]&&destination.payout_network===cryptoExpected[1]&&payout.payout_asset===cryptoExpected[0]&&payout.payout_network===cryptoExpected[1]&&destination.ownership_proof_method==='wallet_signature'&&destination.ownership_proof_verified_at&&payout.payout_amount_units&&String(payout.payout_amount_units)===amountMinorToTokenUnits(Number(payout.amount_minor),cryptoExpected[2]);
    if(!bankOk&&!paypalOk&&!payoneerOk&&!cryptoOk){
     await client.query('ROLLBACK');return reply.code(409).send({error:'Payout destination rail, currency or ownership proof is no longer valid'});
    }
   } else if(payout.beneficiary_type==='developer'){
    const profile=(await client.query("SELECT id,verification_status FROM developer_profiles WHERE id=$1 FOR UPDATE",[payout.beneficiary_id])).rows[0];
    if(!profile||profile.verification_status!=='verified'){
     await client.query('ROLLBACK');return reply.code(409).send({error:'Seller identity must remain verified at payout approval'});
    }
    const destination=(await client.query("SELECT id,provider FROM marketplace_payout_destinations WHERE id=$1 AND beneficiary_type='developer' AND beneficiary_id=$2 AND status='verified' FOR UPDATE",[payout.destination_id,payout.beneficiary_id])).rows[0];
    if(!destination||destination.provider!==payout.payout_provider){
     await client.query('ROLLBACK');return reply.code(409).send({error:'Seller payout destination is no longer verified'});
    }
   } else {
    await client.query('ROLLBACK');return reply.code(409).send({error:'Unsupported payout beneficiary type'});
   }
   await client.query("SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))",[payout.beneficiary_type,payout.beneficiary_id]);
   const accountId=await ensureBillingAccount(client,{type:payout.beneficiary_type==='owner'?'owner_payable':'seller_payable',ownerRef:payout.beneficiary_id,currency:payout.currency,normalBalance:'credit'});
  const clearingId=await ensureBillingAccount(client,{type:'payout_clearing',currency:payout.currency,normalBalance:'credit'});
   await lockBillingAccounts(client,[accountId,clearingId]);
   const balance=BigInt(await getBillingBalance(client,{type:payout.beneficiary_type==='owner'?'owner_payable':'seller_payable',ownerRef:payout.beneficiary_id,currency:payout.currency}));
   if(balance<BigInt(payout.amount_minor)){await client.query('ROLLBACK');return reply.code(409).send({error:'Insufficient available balance at approval time'});}
   await postBalancedTransaction(client,{idempotencyKey:'payout-reserve:'+payout.id,source:payout.beneficiary_type==='owner'?'owner_payout':'seller_payout',description:'Reserve payout '+payout.id,createdBy:req.user.id,postings:[{accountId,debit:payout.amount_minor},{accountId:clearingId,credit:payout.amount_minor}]});
   await client.query("UPDATE marketplace_payout_requests SET status='approved',reviewed_by=$1,review_note=$2 WHERE id=$3",[req.user.id,req.body.note||null,payout.id]);
  }
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.payout_reviewed','payout_request',$2,$3::jsonb)",[req.user.id,req.params.id,JSON.stringify({decision:req.body.decision,note:req.body.note||null})]);
  await client.query('COMMIT');return {id:payout.id,status:req.body.decision==='approve'?'approved':'cancelled'};
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
});
async function verifyOwnerCryptoPayoutOnChain(payoutId,transactionHash,adminId){
 const payout=(await pool.query("SELECT p.id,p.beneficiary_type,p.beneficiary_id,p.destination_id,p.amount_minor,p.currency,p.payout_asset,p.payout_network,p.payout_amount_units,p.status,p.reviewed_by,p.execution_claimed_by,p.payout_provider,d.provider,d.destination_kind,d.payout_currency,d.payout_asset AS destination_asset,d.payout_network AS destination_network,d.payout_identifier_ciphertext,d.payout_identifier_fingerprint,d.status AS destination_status,d.ownership_proof_method,d.ownership_proof_verified_at,op.entity_type,op.payout_kyc_status,op.merchant_verification_status FROM marketplace_payout_requests p JOIN marketplace_payout_destinations d ON d.id=p.destination_id LEFT JOIN marketplace_owner_profiles op ON p.beneficiary_type='owner' AND op.owner_user_id=p.beneficiary_id WHERE p.id=$1",[payoutId])).rows[0];
 if(!payout)return {ok:false,status:404,error:'Payout request not found'};
 if(!payout.payout_asset)return {ok:false,status:400,error:'Blockchain transaction hashes are accepted only for crypto payouts'};
 // EVM and TRON transaction identifiers are hexadecimal and case-insensitive; canonicalize before verification and persistence.
 if(['BEP20','TRC20'].includes(payout.payout_network))transactionHash=transactionHash.toLowerCase();
 if(payout.status!=='processing'||payout.execution_claimed_by!==adminId||payout.beneficiary_type!=='owner'||payout.currency!=='USD'||payout.destination_kind!=='crypto'||payout.destination_status!=='verified')return {ok:false,status:409,error:'Claimed owner crypto payout and verified destination are required'};
 if(payout.reviewed_by===adminId)return {ok:false,status:403,error:'A different administrator must settle a payout approved by another administrator'};
 if(payout.entity_type!=='perseroan_perorangan'||payout.payout_kyc_status!=='verified'||payout.merchant_verification_status!=='verified')return {ok:false,status:409,error:'Owner merchant KYC must remain verified at payout settlement'};
 const rails={usdt_trc20:{asset:'USDT',network:'TRC20',decimals:6},usdt_bep20:{asset:'USDT',network:'BEP20',decimals:18},usdc_solana:{asset:'USDC',network:'SOLANA',decimals:6}};
 const rail=rails[payout.provider];
 if(!rail||payout.payout_provider!==payout.provider||payout.payout_currency!=='USD'||payout.destination_asset!==rail.asset||payout.destination_network!==rail.network||payout.payout_asset!==rail.asset||payout.payout_network!==rail.network||payout.ownership_proof_method!=='wallet_signature'||!payout.ownership_proof_verified_at||!payout.payout_amount_units||String(payout.payout_amount_units)!==amountMinorToTokenUnits(Number(payout.amount_minor),rail.decimals))return {ok:false,status:409,error:'Crypto payout rail, token amount or wallet ownership proof is invalid'};
 let recipient,verification;const expectedUnits=String(payout.payout_amount_units);
 try{
  recipient=decryptPayoutIdentifier(payout.payout_identifier_ciphertext);
  if(payout.provider==='usdt_bep20'){
   if(!/^0x[0-9a-f]{40}$/i.test(process.env.BEP20_PAYOUT_TREASURY_ADDRESS||''))throw new Error('BEP20 payout treasury address is not configured');
   verification=await verifyBep20Payment(transactionHash,{rpcUrl:process.env.BEP20_RPC_URL||process.env.USDT_BEP20_RPC_URL,contractAddress:'0x55d398326f99059fF775485246999027B3197955',recipientAddress:recipient,senderAddress:process.env.BEP20_PAYOUT_TREASURY_ADDRESS,expectedUnits});
  }else if(payout.provider==='usdt_trc20'){
   if(!process.env.TRON_PAYOUT_TREASURY_ADDRESS||!/^https:\/\//i.test(process.env.TRON_SOLIDITY_API_URL||''))throw new Error('TRON mainnet payout treasury and solidified API must be configured');
   verification=await verifyTrc20Payment(transactionHash,{apiUrl:process.env.TRON_SOLIDITY_API_URL,contractAddress:'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',recipientAddress:recipient,senderAddress:process.env.TRON_PAYOUT_TREASURY_ADDRESS,expectedUnits});
  }else{
   if(!process.env.SOLANA_PAYOUT_TREASURY_OWNER||!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(process.env.SOLANA_PAYOUT_TREASURY_OWNER))throw new Error('Solana mainnet payout treasury owner is not configured');
   verification=await verifySolanaPayment(transactionHash,{rpcUrl:process.env.SOLANA_RPC_URL||process.env.USDC_SOLANA_RPC_URL,mintAddress:'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',recipientOwner:recipient,senderOwner:process.env.SOLANA_PAYOUT_TREASURY_OWNER,expectedUnits});
  }
 }catch(error){return {ok:false,status:503,error:'Blockchain payout verification is unavailable; configure the correct mainnet RPC and treasury addresses'};}
 if(!verification?.verified)return {ok:false,status:409,error:'Blockchain transaction does not prove the exact outgoing payout',reason:verification?.reason||'verification_failed'};
 return {ok:true,transactionHash,destinationId:payout.destination_id,destinationFingerprint:payout.payout_identifier_fingerprint,provider:payout.provider,amountMinor:String(payout.amount_minor),currency:payout.currency,payoutAsset:payout.payout_asset,payoutNetwork:payout.payout_network,payoutAmountUnits:String(payout.payout_amount_units)};
}
app.post('/api/v1/admin/payouts/:id/settle',{schema:{body:{type:'object',additionalProperties:false,required:['status','evidenceReference'],properties:{status:{type:'string',enum:['paid','failed']},providerReference:{type:'string',minLength:3,maxLength:200},transactionHash:{type:'string',minLength:32,maxLength:120},evidenceReference:{type:'string',minLength:8,maxLength:500},failureCode:{type:'string',minLength:3,maxLength:80}}}}},async(req,reply)=>{
 if(req.user.role!=='admin')return reply.code(403).send({error:'Independent admin review required'});
 if(req.body.evidenceReference.trim().length<8)return reply.code(400).send({error:'Settlement evidence reference must contain at least 8 non-space characters'});
 if(req.body.status==='paid'&&req.body.providerReference!==undefined&&req.body.providerReference.trim().length<3)return reply.code(400).send({error:'Provider reference must contain at least 3 non-space characters'});
 if(req.body.status==='failed'&&(!req.body.failureCode||req.body.failureCode.trim().length<3))return reply.code(400).send({error:'A specific failure code and independently reconciled provider/bank evidence are required before releasing reserved payout funds'});
 if(req.body.status==='failed'&&req.body.failureCode.trim()!==req.body.failureCode)return reply.code(400).send({error:'Failure code must not contain surrounding whitespace'});
 if(req.body.status==='paid'&&req.body.transactionHash!==undefined&&req.body.transactionHash.trim()!==req.body.transactionHash)return reply.code(400).send({error:'Blockchain transaction hash must not contain surrounding whitespace'});
 let preverifiedCrypto=null;
 if(req.body.status==='paid'&&req.body.transactionHash){const checked=await verifyOwnerCryptoPayoutOnChain(req.params.id,req.body.transactionHash,req.user.id);if(!checked.ok)return reply.code(checked.status).send({error:checked.error,reason:checked.reason});preverifiedCrypto=checked;}
 let preverifiedPaypal=null;
 if(req.body.status==='paid'&&req.body.providerReference){
  const snapshot=(await pool.query("SELECT p.id,p.beneficiary_type,p.beneficiary_id,p.destination_id,p.amount_minor,p.currency,p.status,p.reviewed_by,p.execution_claimed_by,p.payout_provider,d.provider,d.destination_kind,d.payout_currency,d.payout_identifier_ciphertext,d.payout_identifier_fingerprint FROM marketplace_payout_requests p JOIN marketplace_payout_destinations d ON d.id=p.destination_id WHERE p.id=$1",[req.params.id])).rows[0];
  if(snapshot?.beneficiary_type==='owner'&&snapshot.provider==='paypal_business'&&snapshot.destination_kind==='paypal'){
   if(snapshot.status!=='processing'||snapshot.execution_claimed_by!==req.user.id||snapshot.reviewed_by===req.user.id)return reply.code(409).send({error:'A valid independent payout execution claim is required'});
   if(snapshot.payout_provider!==snapshot.provider||snapshot.currency!=='USD'||snapshot.payout_currency!=='USD'||!snapshot.payout_identifier_ciphertext||!snapshot.payout_identifier_fingerprint)return reply.code(409).send({error:'PayPal payout rail or destination is invalid'});
   let receiver;try{receiver=decryptPayoutIdentifier(snapshot.payout_identifier_ciphertext);}catch{return reply.code(503).send({error:'PayPal payout destination cannot be decrypted'});}
   try{
    const checked=await verifyPayPalPayoutBatch({batchId:req.body.providerReference,senderItemId:snapshot.id,receiver,amountMinor:Number(snapshot.amount_minor),currency:snapshot.currency});
    if(!checked.verified)return reply.code(409).send({error:'PayPal has not confirmed the exact payout item for this payout request as successful',reason:checked.reason});
    preverifiedPaypal={...checked,destinationId:snapshot.destination_id,beneficiaryId:snapshot.beneficiary_id,destinationFingerprint:snapshot.payout_identifier_fingerprint,amountMinor:String(snapshot.amount_minor),currency:snapshot.currency};
   }catch(error){req.log.warn({err:error},'PayPal payout verification unavailable');return reply.code(503).send({error:'PayPal Payouts API verification is unavailable; payout remains reserved'});}
  }
 }
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const payout=(await client.query("SELECT * FROM marketplace_payout_requests WHERE id=$1 FOR UPDATE",[req.params.id])).rows[0];
  if(!payout||payout.status!=='processing'){await client.query('ROLLBACK');return reply.code(409).send({error:'Payout must be claimed for execution before settlement'});}
  if(payout.execution_claimed_by!==req.user.id){await client.query('ROLLBACK');return reply.code(403).send({error:'Only the administrator holding the execution claim can settle this payout'});}
  if(preverifiedCrypto&&(payout.destination_id!==preverifiedCrypto.destinationId||String(payout.amount_minor)!==preverifiedCrypto.amountMinor||payout.currency!==preverifiedCrypto.currency||payout.payout_asset!==preverifiedCrypto.payoutAsset||payout.payout_network!==preverifiedCrypto.payoutNetwork||String(payout.payout_amount_units)!==preverifiedCrypto.payoutAmountUnits)){await client.query('ROLLBACK');return reply.code(409).send({error:'Payout details changed after blockchain verification; verify a new transaction'});}
  if(preverifiedPaypal&&(payout.destination_id!==preverifiedPaypal.destinationId||payout.beneficiary_id!==preverifiedPaypal.beneficiaryId||String(payout.amount_minor)!==preverifiedPaypal.amountMinor||payout.currency!==preverifiedPaypal.currency||payout.payout_provider!=='paypal_business')){await client.query('ROLLBACK');return reply.code(409).send({error:'Payout details changed after PayPal verification; verify the exact payout item again'});}
  if(payout.payout_provider==='wise_business'){await client.query('ROLLBACK');return reply.code(409).send({error:'Wise payouts are retired and cannot be newly settled; reconcile historical transfers separately'});}
  if(!['owner','developer'].includes(payout.beneficiary_type)){await client.query('ROLLBACK');return reply.code(409).send({error:'Unsupported payout beneficiary type'});}
  if(payout.reviewed_by===req.user.id){await client.query('ROLLBACK');return reply.code(403).send({error:'A different administrator must settle a payout approved by another administrator'});}
  let settlementReference=req.body.providerReference||null,verifiedTxHash=null;
  if(req.body.status==='paid'){
   if(payout.beneficiary_type==='owner'){
    const profile=(await client.query("SELECT entity_type,payout_kyc_status,merchant_verification_status FROM marketplace_owner_profiles WHERE owner_user_id=$1 FOR UPDATE",[payout.beneficiary_id])).rows[0];
    if(!profile||profile.entity_type!=='perseroan_perorangan'||profile.payout_kyc_status!=='verified'||profile.merchant_verification_status!=='verified'){await client.query('ROLLBACK');return reply.code(409).send({error:'Owner merchant KYC must remain verified at payout settlement'});}
    const destination=(await client.query("SELECT id,provider,destination_kind,payout_currency,payout_asset,payout_network,payout_identifier_ciphertext,payout_identifier_fingerprint,ownership_proof_method,ownership_proof_verified_at,status FROM marketplace_payout_destinations WHERE id=$1 AND beneficiary_type='owner' AND beneficiary_id=$2 FOR UPDATE",[payout.destination_id,payout.beneficiary_id])).rows[0];
    if(!destination||destination.status!=='verified'){await client.query('ROLLBACK');return reply.code(409).send({error:'Owner payout destination is no longer verified'});}
    if(preverifiedCrypto&&(destination.provider!==preverifiedCrypto.provider||destination.payout_identifier_fingerprint!==preverifiedCrypto.destinationFingerprint)){await client.query('ROLLBACK');return reply.code(409).send({error:'Crypto destination changed after on-chain verification; verify a new transaction'});}
    if(payout.currency==='IDR'){
     if(destination.provider!==payout.payout_provider||destination.destination_kind!=='bank'||destination.payout_currency!=='IDR'||!['bank_transfer'].includes(destination.provider)){await client.query('ROLLBACK');return reply.code(409).send({error:'Owner bank payout rail is no longer valid'});}
     if(!req.body.providerReference){await client.query('ROLLBACK');return reply.code(400).send({error:'Bank transfer reference is required'});}
     try{settlementReference=normalizeExternalReference(req.body.providerReference);}catch{await client.query('ROLLBACK');return reply.code(400).send({error:'Invalid bank transfer reference'});}
    }else if(payout.currency==='USD'&&destination.destination_kind==='payoneer'){
     if(process.env.PAYONEER_OUTGOING_PAYOUT_ENABLED!=='true'||destination.provider!==payout.payout_provider||destination.provider!=='payoneer_business'||destination.payout_currency!=='USD'||destination.payout_asset||destination.payout_network||destination.ownership_proof_method!=='manual_payoneer_payee_review'||!destination.ownership_proof_verified_at||payout.payout_asset){await client.query('ROLLBACK');return reply.code(409).send({error:'Payoneer Mass Payout payee or program eligibility is no longer valid'});}
     try{settlementReference=normalizeExternalReference(req.body.providerReference);}catch{await client.query('ROLLBACK');return reply.code(400).send({error:'Completed Payoneer payment/item reference is required; do not enter the shared batch ID'});}
    }else if(payout.currency==='USD'&&destination.destination_kind==='paypal'){
     if(destination.provider!==payout.payout_provider||destination.provider!=='paypal_business'||destination.payout_currency!=='USD'||destination.ownership_proof_method!=='manual_paypal_review'||!destination.ownership_proof_verified_at||payout.payout_asset){await client.query('ROLLBACK');return reply.code(409).send({error:'PayPal destination proof or payout currency is invalid'});}
     if(!preverifiedPaypal||payout.destination_id!==preverifiedPaypal.destinationId||payout.beneficiary_id!==preverifiedPaypal.beneficiaryId||preverifiedPaypal.destinationFingerprint!==destination.payout_identifier_fingerprint||preverifiedPaypal.amountMinor!==String(payout.amount_minor)||preverifiedPaypal.currency!==payout.currency){await client.query('ROLLBACK');return reply.code(409).send({error:'PayPal Payouts API did not verify this exact payout request, destination and amount'});}
     settlementReference=preverifiedPaypal.payoutItemId;
    }else if(payout.currency==='USD'&&destination.destination_kind==='crypto'&&payout.payout_asset){
     const rails={usdt_trc20:{asset:'USDT',network:'TRC20',decimals:6},usdt_bep20:{asset:'USDT',network:'BEP20',decimals:18},usdc_solana:{asset:'USDC',network:'SOLANA',decimals:6}};
     const rail=rails[destination.provider];
     if(!rail||destination.payout_asset!==rail.asset||destination.payout_network!==rail.network||payout.payout_asset!==rail.asset||payout.payout_network!==rail.network||destination.payout_currency!=='USD'||destination.ownership_proof_method!=='wallet_signature'||!destination.ownership_proof_verified_at||!payout.payout_amount_units||String(payout.payout_amount_units)!==amountMinorToTokenUnits(Number(payout.amount_minor),rail.decimals)){await client.query('ROLLBACK');return reply.code(409).send({error:'Crypto payout rail or wallet ownership proof is invalid'});}
     if(!req.body.transactionHash||!preverifiedCrypto){await client.query('ROLLBACK');return reply.code(400).send({error:'A verified outgoing blockchain transaction hash / signature is required'});}
     verifiedTxHash=preverifiedCrypto.transactionHash;settlementReference=preverifiedCrypto.transactionHash;
    }else{await client.query('ROLLBACK');return reply.code(409).send({error:'Owner payout currency does not match the selected destination rail'});}
   }else if(payout.beneficiary_type==='developer'){
    const profile=(await client.query("SELECT id,verification_status FROM developer_profiles WHERE id=$1 FOR UPDATE",[payout.beneficiary_id])).rows[0];
    if(!profile||profile.verification_status!=='verified'){await client.query('ROLLBACK');return reply.code(409).send({error:'Seller identity must remain verified at payout settlement'});}
    const destination=(await client.query("SELECT id,provider FROM marketplace_payout_destinations WHERE id=$1 AND beneficiary_type='developer' AND beneficiary_id=$2 AND status='verified' FOR UPDATE",[payout.destination_id,payout.beneficiary_id])).rows[0];
    if(!destination||destination.provider!==payout.payout_provider){await client.query('ROLLBACK');return reply.code(409).send({error:'Seller payout destination is no longer verified'});}
    if(!req.body.providerReference){await client.query('ROLLBACK');return reply.code(400).send({error:'Seller payout provider reference is required'});}
    try{settlementReference=normalizeExternalReference(req.body.providerReference);}catch{await client.query('ROLLBACK');return reply.code(400).send({error:'Invalid seller payout provider reference'});}
   }
  }
  const clearingId=await ensureBillingAccount(client,{type:'payout_clearing',currency:payout.currency,normalBalance:'credit'});
  if(req.body.status==='paid'){
   const cashId=await ensureBillingAccount(client,{type:'psp_clearing',ownerRef:providerClearingOwnerRef(payout.payout_provider),currency:payout.currency,normalBalance:'debit'});
   await postBalancedTransaction(client,{idempotencyKey:'payout-paid:'+payout.id,source:payout.beneficiary_type==='owner'?'owner_payout':'seller_payout',description:'Payout settled '+payout.id,metadata:{providerReference:settlementReference,payoutAsset:payout.payout_asset||null,payoutNetwork:payout.payout_network||null,transactionHash:verifiedTxHash},createdBy:req.user.id,postings:[{accountId:clearingId,debit:payout.amount_minor},{accountId:cashId,credit:payout.amount_minor}]});
   await client.query("UPDATE marketplace_payout_requests SET status='paid',provider_reference=$1,payout_transaction_hash=$2,payout_transaction_verified_at=CASE WHEN $2 IS NOT NULL THEN now() ELSE NULL END,settlement_evidence_reference=$3,settled_by=$4,processed_at=now() WHERE id=$5",[settlementReference,verifiedTxHash,req.body.evidenceReference,req.user.id,payout.id]);
  }else{
   // A typed failure code and free-text reference do not prove that no transfer occurred.
   // Keep reserved funds in payout_clearing until an independent provider/bank reconciliation resolves the outcome.
   await client.query("UPDATE marketplace_payout_requests SET status='reconciliation_hold',failure_code=$1,settlement_evidence_reference=$2,settled_by=$3,processed_at=now(),execution_claimed_by=NULL,execution_claimed_at=NULL WHERE id=$4",[req.body.failureCode,req.body.evidenceReference,req.user.id,payout.id]);
   await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.payout_failure_held','payout_request',$2,$3::jsonb)",[req.user.id,payout.id,JSON.stringify({failureCode:req.body.failureCode,evidenceReference:req.body.evidenceReference,requiresIndependentReconciliation:true,reservedFundsRetained:true})]);
   await client.query('COMMIT');
   return reply.code(202).send({id:payout.id,status:'reconciliation_hold',reconciliationRequired:true,reservedFundsRetained:true});
  }
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.payout_settled','payout_request',$2,$3::jsonb)",[req.user.id,req.params.id,JSON.stringify({status:req.body.status,providerReference:req.body.status==='paid'?settlementReference:null,providerBatchReference:preverifiedPaypal?.batchId||null,paypalTransactionId:preverifiedPaypal?.transactionId||null,paypalSenderItemId:preverifiedPaypal?.senderItemId||null,transactionHash:verifiedTxHash,evidenceReference:req.body.evidenceReference,failureCode:req.body.status==='failed'?(req.body.failureCode||'PAYOUT_FAILED'):null})]);
  await client.query('COMMIT');return {id:payout.id,status:req.body.status,transactionVerified:Boolean(verifiedTxHash)};
 }catch(error){await client.query('ROLLBACK');if(error.code==='23505')return reply.code(409).send({error:'Payout transaction hash or provider reference has already been used'});throw error;}finally{client.release();}
});

app.post('/api/v1/owner/settlement-accounts',{schema:{body:{type:'object',additionalProperties:false,required:['provider','payoutMethod','accountLabel','settlementCurrency'],properties:{provider:{type:'string',enum:['lemon_squeezy','payoneer_business']},payoutMethod:{type:'string',enum:['bank_transfer','paypal','receiving_account']},accountLabel:{type:'string',minLength:2,maxLength:120},externalAccountReference:{type:'string',maxLength:200},accountEmail:{type:'string',format:'email',maxLength:254},settlementCurrency:{type:'string',pattern:'^[A-Z]{3}$'}}}}},async(req,reply)=>{
 if(req.user.role!=='owner')return reply.code(403).send({error:'Owner role required'});
 if(req.body.provider==='payoneer_business'&&process.env.PAYONEER_RECEIVING_ACCOUNT_ENABLED!=='true')return reply.code(503).send({error:'Payoneer settlement account is disabled until receiving-account eligibility is confirmed'});
 const profile=(await pool.query("SELECT entity_type,merchant_verification_status FROM marketplace_owner_profiles WHERE owner_user_id=$1",[req.user.id])).rows[0];
 if(!profile||profile.entity_type!=='perseroan_perorangan'||profile.merchant_verification_status!=='verified')return reply.code(409).send({error:'Verified PT Perorangan merchant profile required'});
 if(req.body.provider==='lemon_squeezy'&&req.body.payoutMethod==='receiving_account')return reply.code(400).send({error:'Invalid Lemon Squeezy payout method'});
 if(req.body.provider==='payoneer_business'&&(req.body.payoutMethod!=='receiving_account'||req.body.settlementCurrency!=='USD'||String(req.body.externalAccountReference||'').trim().length<8||!req.body.accountEmail))return reply.code(400).send({error:'Payoneer Business settlement requires a USD receiving account reference and verified account email'});
 const {rows}=await pool.query("INSERT INTO marketplace_owner_settlement_accounts(owner_user_id,provider,payout_method,account_label,external_account_reference,account_email,settlement_currency) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(owner_user_id,provider,payout_method,settlement_currency) DO UPDATE SET account_label=EXCLUDED.account_label,external_account_reference=EXCLUDED.external_account_reference,account_email=EXCLUDED.account_email,eligibility_status='pending',verification_status='pending',updated_at=now() RETURNING id,provider,payout_method,account_label,external_account_reference,account_email,settlement_currency,eligibility_status,verification_status,created_at",[req.user.id,req.body.provider,req.body.payoutMethod,req.body.accountLabel.trim(),req.body.externalAccountReference||null,req.body.accountEmail||null,req.body.settlementCurrency]);
 return reply.code(201).send(rows[0]);
});
app.get('/api/v1/owner/settlement-accounts',async(req,reply)=>{
 if(req.user.role!=='owner')return reply.code(403).send({error:'Owner role required'});
 const accounts=(await pool.query("SELECT id,provider,payout_method,account_label,external_account_reference,account_email,settlement_currency,eligibility_status,verification_status,verified_at,review_note,created_at FROM marketplace_owner_settlement_accounts WHERE owner_user_id=$1 ORDER BY created_at DESC",[req.user.id])).rows;
 const settlements=(await pool.query("SELECT id,settlement_account_id,provider,external_payout_reference,gross_amount_minor,fee_amount_minor,net_amount_minor,currency,status,expected_arrival_at,settled_at,bank_statement_reference,evidence_reference,created_at FROM marketplace_owner_settlement_records WHERE owner_user_id=$1 ORDER BY created_at DESC LIMIT 100",[req.user.id])).rows;
 return {accounts,settlements};
});
app.get('/api/v1/admin/settlement-accounts',async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 if(req.user.role!=='admin')return reply.code(403).send({error:'Admin role required'});
 const status=String(req.query.status||'pending');
 const where=status==='all'?'':"WHERE a.eligibility_status='pending' OR a.verification_status='pending'";
 const {rows}=await pool.query("SELECT a.id,a.owner_user_id,p.legal_name,p.company_name,a.provider,a.payout_method,a.settlement_currency,a.account_label,a.external_account_reference,a.account_email,a.eligibility_status,a.verification_status,a.review_note,a.created_at FROM marketplace_owner_settlement_accounts a LEFT JOIN marketplace_owner_profiles p ON p.owner_user_id=a.owner_user_id "+where+" ORDER BY a.created_at ASC LIMIT 200");
 return {items:rows,payoneerReceivingAccountEnabled:process.env.PAYONEER_RECEIVING_ACCOUNT_ENABLED==='true'};
});
app.post('/api/v1/admin/settlement-accounts/:id/review',{schema:{body:{type:'object',additionalProperties:false,required:['eligibilityStatus','verificationStatus','note'],properties:{eligibilityStatus:{type:'string',enum:['eligible','ineligible','disabled']},verificationStatus:{type:'string',enum:['verified','rejected']},note:{type:'string',minLength:8,maxLength:500}}}}},async(req,reply)=>{
 if(req.user.role!=='admin')return reply.code(403).send({error:'Independent admin review required'});
 if(req.body.eligibilityStatus==='eligible'&&req.body.verificationStatus!=='verified')return reply.code(400).send({error:'Eligible accounts must be independently verified'});
 const existingAccount=(await pool.query("SELECT provider FROM marketplace_owner_settlement_accounts WHERE id=$1",[req.params.id])).rows[0];
 if(!existingAccount)return reply.code(404).send({error:'Settlement account not found'});
 if(existingAccount.provider==='wise_business'&&(req.body.eligibilityStatus==='eligible'||req.body.verificationStatus==='verified'))return reply.code(409).send({error:'Wise settlement accounts are retired and cannot be reactivated'});
 if(existingAccount.provider==='payoneer_business'&&req.body.eligibilityStatus==='eligible'&&process.env.PAYONEER_RECEIVING_ACCOUNT_ENABLED!=='true')return reply.code(503).send({error:'Payoneer receiving-account eligibility is not enabled'});
 const result=await pool.query("UPDATE marketplace_owner_settlement_accounts SET eligibility_status=$1,verification_status=$2,verified_at=CASE WHEN $2='verified' THEN now() ELSE NULL END,review_note=$3,updated_at=now() WHERE id=$4 RETURNING id,provider,eligibility_status,verification_status,verified_at",[req.body.eligibilityStatus,req.body.verificationStatus,req.body.note||null,req.params.id]);
 if(!result.rowCount)return reply.code(404).send({error:'Settlement account not found'});
 await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.settlement_account_reviewed','owner_settlement_account',$2,$3::jsonb)",[req.user.id,req.params.id,JSON.stringify({eligibilityStatus:req.body.eligibilityStatus,verificationStatus:req.body.verificationStatus,note:req.body.note||null})]);
 return result.rows[0];
});
app.post('/api/v1/admin/settlement-records',{schema:{body:{type:'object',additionalProperties:false,required:['settlementAccountId','externalPayoutReference','grossAmountMinor','feeAmountMinor','netAmountMinor','currency','idempotencyKey'],properties:{settlementAccountId:{type:'string',format:'uuid'},externalPayoutReference:{type:'string',minLength:2,maxLength:200},grossAmountMinor:{type:'integer',minimum:1,maximum:9007199254740991},feeAmountMinor:{type:'integer',minimum:0,maximum:9007199254740991},netAmountMinor:{type:'integer',minimum:1,maximum:9007199254740991},currency:{type:'string',pattern:'^[A-Z]{3}$'},idempotencyKey:{type:'string',minLength:8,maxLength:200},expectedArrivalAt:{type:'string',format:'date-time'},evidenceReference:{type:'string',maxLength:500}}}}},async(req,reply)=>{
 if(req.user.role!=='admin')return reply.code(403).send({error:'Admin role required'});
 if(req.body.grossAmountMinor-req.body.feeAmountMinor!==req.body.netAmountMinor)return reply.code(400).send({error:'Net settlement must equal gross less fees'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const account=(await client.query("SELECT id,owner_user_id,provider,settlement_currency,eligibility_status,verification_status FROM marketplace_owner_settlement_accounts WHERE id=$1 FOR UPDATE",[req.body.settlementAccountId])).rows[0];
  if(!account){await client.query('ROLLBACK');return reply.code(404).send({error:'Settlement account not found'});}
  if(account.provider==='wise_business'){await client.query('ROLLBACK');return reply.code(409).send({error:'Wise is retired; no new settlement records can be created for historical Wise accounts'});}
  if(account.eligibility_status!=='eligible'||account.verification_status!=='verified'){await client.query('ROLLBACK');return reply.code(409).send({error:'Settlement account is not eligible and verified'});}
  if(account.settlement_currency!==req.body.currency){await client.query('ROLLBACK');return reply.code(400).send({error:'Settlement currency mismatch'});}
  const {rows}=await client.query("INSERT INTO marketplace_owner_settlement_records(owner_user_id,settlement_account_id,provider,external_payout_reference,gross_amount_minor,fee_amount_minor,net_amount_minor,currency,status,expected_arrival_at,evidence_reference,idempotency_key,recorded_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'reported',$9,$10,$11,$12) ON CONFLICT(idempotency_key) DO NOTHING RETURNING id,provider,external_payout_reference,gross_amount_minor,fee_amount_minor,net_amount_minor,currency,status,created_at",[account.owner_user_id,account.id,account.provider,req.body.externalPayoutReference,req.body.grossAmountMinor,req.body.feeAmountMinor,req.body.netAmountMinor,req.body.currency,req.body.expectedArrivalAt||null,req.body.evidenceReference||null,req.body.idempotencyKey,req.user.id]);
  if(!rows[0]){await client.query('ROLLBACK');return reply.code(409).send({error:'Duplicate settlement record or idempotency key'});}
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.settlement_recorded','owner_settlement_record',$2,$3::jsonb)",[req.user.id,rows[0].id,JSON.stringify({provider:account.provider,externalPayoutReference:req.body.externalPayoutReference,netAmountMinor:req.body.netAmountMinor,currency:req.body.currency})]);
  await client.query('COMMIT');return reply.code(201).send(rows[0]);
 }catch(error){await client.query('ROLLBACK');if(error.code==='23505')return reply.code(409).send({error:'Settlement provider reference or idempotency key already exists'});throw error;}finally{client.release();}
});
app.post('/api/v1/admin/settlement-records/:id/reconcile',{schema:{body:{type:'object',additionalProperties:false,required:['bankStatementReference'],properties:{bankStatementReference:{type:'string',minLength:3,maxLength:200},settledAt:{type:'string',format:'date-time'}}}}},async(req,reply)=>{
 if(req.user.role!=='admin')return reply.code(403).send({error:'Independent admin reconciliation required'});
 const bankReference=String(req.body.bankStatementReference||'').trim();
 if(bankReference.length<3)return reply.code(400).send({error:'A non-empty bank statement line reference is required'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const record=(await client.query("SELECT * FROM marketplace_owner_settlement_records WHERE id=$1 FOR UPDATE",[req.params.id])).rows[0];
  if(!record||!['reported','in_transit'].includes(record.status)){await client.query('ROLLBACK');return reply.code(409).send({error:'Settlement record is not reconcilable'});}
  await client.query("SELECT pg_advisory_xact_lock(hashtext('owner-settlement'),hashtext($1))",[record.owner_user_id]);
  const account=(await client.query("SELECT id,owner_user_id,provider,settlement_currency,eligibility_status,verification_status FROM marketplace_owner_settlement_accounts WHERE id=$1 FOR UPDATE",[record.settlement_account_id])).rows[0];
  if(!account||account.owner_user_id!==record.owner_user_id||account.provider!==record.provider||account.settlement_currency!==record.currency||account.eligibility_status!=='eligible'||account.verification_status!=='verified'){
   await client.query('ROLLBACK');return reply.code(409).send({error:'Provider settlement account must remain eligible, verified and currency-matched'});
  }
  const gross=BigInt(record.gross_amount_minor),fee=BigInt(record.fee_amount_minor),net=BigInt(record.net_amount_minor);
  if(gross<=0n||fee<0n||gross-fee!==net||net<=0n){await client.query('ROLLBACK');return reply.code(409).send({error:'Settlement gross, fee and net amounts are inconsistent'});}
  const providerRef=providerClearingOwnerRef(record.provider);
  const clearingId=await ensureBillingAccount(client,{type:'psp_clearing',ownerRef:providerRef,currency:record.currency,normalBalance:'debit'});
  const bankId=await ensureBillingAccount(client,{type:'bank_cash',ownerRef:record.owner_user_id,currency:record.currency,normalBalance:'debit'});
  const clearingBalance=BigInt(await getBillingBalance(client,{type:'psp_clearing',ownerRef:providerRef,currency:record.currency}));
  if(clearingBalance<gross){await client.query('ROLLBACK');return reply.code(409).send({error:'Insufficient verified provider clearing balance; do not reconcile funds that have not been received'});}
  const postings=[{accountId:bankId,debit:net},{accountId:clearingId,credit:gross}];
  if(fee>0n){
   const feeId=await ensureBillingAccount(client,{type:'provider_fee_expense',ownerRef:providerRef,currency:record.currency,normalBalance:'debit'});
   postings.splice(1,0,{accountId:feeId,debit:fee});
  }
  await postBalancedTransaction(client,{idempotencyKey:'settlement-reconciled:'+record.id,source:'provider_settlement',description:'Provider settlement reconciled to PT bank account',metadata:{provider:record.provider,externalPayoutReference:record.external_payout_reference,grossAmountMinor:String(gross),feeAmountMinor:String(fee),netAmountMinor:String(net),bankStatementReference:bankReference},createdBy:req.user.id,postings});
  await client.query("UPDATE marketplace_owner_settlement_records SET status='reconciled',bank_statement_reference=$1,settled_at=$2,updated_at=now() WHERE id=$3",[bankReference,req.body.settledAt||new Date().toISOString(),record.id]);
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.settlement_reconciled','owner_settlement_record',$2,$3::jsonb)",[req.user.id,req.params.id,JSON.stringify({provider:record.provider,grossAmountMinor:String(gross),feeAmountMinor:String(fee),netAmountMinor:String(net),bankStatementReference:bankReference})]);
  await client.query('COMMIT');return {id:record.id,status:'reconciled',grossAmountMinor:String(gross),feeAmountMinor:String(fee),netAmountMinor:String(net)};
 }catch(error){await client.query('ROLLBACK');if(error.code==='23505')return reply.code(409).send({error:'Bank statement reference has already been used for another settlement'});throw error;}finally{client.release();}
});
app.post('/api/v1/integrations/lemon-squeezy/buyer-webhook',{config:{rawBody:true}},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const secret=process.env.LEMON_SQUEEZY_WEBHOOK_SECRET||'';
 if(!verifyLemonSqueezyWebhook(req.rawBody,req.headers['x-signature'],secret))return reply.code(401).send({error:'Invalid Lemon Squeezy webhook signature'});
 let body;try{body=JSON.parse(req.rawBody);}catch{return reply.code(400).send({error:'Invalid webhook JSON'});}
 const eventName=body?.meta?.event_name,headerEvent=String(req.headers['x-event-name']||'');
 if(typeof eventName!=='string'||!eventName||eventName.length>100||headerEvent!==eventName)return reply.code(400).send({error:'Webhook event header does not match the signed payload'});
 const hash=providerWebhookPayloadHash(req.rawBody),eventId=settlementEventIdentity('lemon_squeezy',body,null,hash);
 if(!eventId)return reply.code(400).send({error:'Missing Lemon Squeezy event identity'});
 if(eventName!=='order_created'){
  const refundEvents=['order_refunded','subscription_payment_refunded','dispute_created','dispute_resolved'];
  const resourceId=String(body?.data?.id||''),resourceType=String(body?.data?.type||'');
  const eventAttributes=body?.data?.attributes||{};
  const linkedOrderId=resourceType==='orders'?resourceId:String(eventAttributes.order_id||eventAttributes.order?.data?.id||'');
  const storeMatches=Boolean(process.env.LEMON_SQUEEZY_STORE_ID)&&String(eventAttributes.store_id||'')===String(process.env.LEMON_SQUEEZY_STORE_ID);
  const modeMatches=typeof eventAttributes.test_mode==='boolean'&&eventAttributes.test_mode===(process.env.LEMON_SQUEEZY_TEST_MODE==='true');
  const requiresPaymentReview=refundEvents.includes(eventName)&&/^[0-9]{1,24}$/.test(linkedOrderId)&&storeMatches&&modeMatches;
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   let linkedIntent=null;
   const customIntentId=String(body?.meta?.custom_data?.wallet_topup_intent_id||'');
   // Read only to discover the wallet lock key. Acquire the wallet lock before
   // taking the intent row lock so a concurrent Buyer debit cannot slip
   // between a refund event and its durable hold.
   if(/^[0-9a-f-]{36}$/i.test(customIntentId))linkedIntent=(await client.query("SELECT * FROM marketplace_alt_payment_intents WHERE id=$1 AND payment_method='lemon_squeezy'",[customIntentId])).rows[0];
   if(!linkedIntent&&requiresPaymentReview)linkedIntent=(await client.query("SELECT * FROM marketplace_alt_payment_intents WHERE payment_method='lemon_squeezy' AND transaction_reference=$1",[linkedOrderId])).rows[0];
   let walletHoldCreated=false;
   const canBindUnclaimedOrder=linkedIntent&&!linkedIntent.transaction_reference&&['pending','awaiting_payment','manual_review'].includes(linkedIntent.status);
   if(linkedIntent&&requiresPaymentReview&&(String(linkedIntent.transaction_reference||'')===linkedOrderId||canBindUnclaimedOrder)){
    await lockBuyerWalletForException(client,linkedIntent.customer_id,linkedIntent.wallet_currency||'USD');
    linkedIntent=(await client.query("SELECT * FROM marketplace_alt_payment_intents WHERE id=$1 AND payment_method='lemon_squeezy' FOR UPDATE",[linkedIntent.id])).rows[0];
    const orderStillMatches=linkedIntent&&(String(linkedIntent.transaction_reference||'')===linkedOrderId||(!linkedIntent.transaction_reference&&['pending','awaiting_payment','manual_review'].includes(linkedIntent.status)));
    if(orderStillMatches){
     await client.query("UPDATE marketplace_alt_payment_intents SET status='manual_review',transaction_reference=COALESCE(transaction_reference,$2),updated_at=now() WHERE id=$1 AND status IN ('pending','paid','awaiting_payment','manual_review')",[linkedIntent.id,linkedOrderId]);
     await client.query("INSERT INTO marketplace_alt_payment_events(payment_intent_id,provider,external_event_id,payload_hash,verification_method,verification_status) VALUES($1,'lemon_squeezy',$2,$3,'lemon_squeezy_webhook','pending') ON CONFLICT(provider,external_event_id) DO NOTHING",[linkedIntent.id,eventId,hash]);
     const holdInsert=await client.query("INSERT INTO marketplace_wallet_payment_holds(customer_id,payment_intent_id,provider,external_event_id,currency,amount_minor,reason,status) VALUES($1,$2,'lemon_squeezy',$3,$4,$5,$6,'active') ON CONFLICT(provider,external_event_id) DO NOTHING RETURNING id",[linkedIntent.customer_id,linkedIntent.id,eventId,linkedIntent.wallet_currency||'USD',linkedIntent.amount_minor,eventName]);
     walletHoldCreated=Boolean(holdInsert.rowCount);
    }
   }
   const webhookInsert=await client.query("INSERT INTO marketplace_provider_webhook_events(provider,external_event_id,event_type,payload_hash,signature_scheme,signature_valid,processing_status,related_order_id) VALUES('lemon_squeezy',$1,$2,$3,'hmac_sha256',true,'manual_review',$4) ON CONFLICT(provider,external_event_id) DO NOTHING RETURNING id",[eventId,eventName,hash,requiresPaymentReview?linkedOrderId:null]);
   if(!webhookInsert.rowCount){
    const priorWebhook=(await client.query("SELECT payload_hash,event_type FROM marketplace_provider_webhook_events WHERE provider='lemon_squeezy' AND external_event_id=$1 FOR UPDATE",[eventId])).rows[0];
    const incoming=Buffer.from(hash,'hex'),stored=Buffer.from(priorWebhook?.payload_hash||'','hex');
    if(!priorWebhook||priorWebhook.event_type!==eventName||incoming.length!==stored.length||!timingSafeEqual(incoming,stored)){await client.query('ROLLBACK');return reply.code(409).send({error:'Lemon Squeezy event identity was reused with a different payload'});}
   }
   await client.query('COMMIT');return {accepted:true,processing:'manual_review',walletHoldCreated};
  }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
 }
 const orderId=String(body?.data?.id||''),intentId=String(body?.meta?.custom_data?.wallet_topup_intent_id||'');
 if(!/^[0-9]{1,24}$/.test(orderId)||!/^[0-9a-f-]{36}$/i.test(intentId))return reply.code(400).send({error:'Invalid Lemon Squeezy order or payment intent reference'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const intent=(await client.query("SELECT * FROM marketplace_alt_payment_intents WHERE id=$1 FOR UPDATE",[intentId])).rows[0];
  if(!intent||intent.payment_method!=='lemon_squeezy'){await client.query('ROLLBACK');return {accepted:true,processing:'manual_review',reason:'payment_intent_not_found'};}
  const priorRefundEvents=(await client.query("SELECT external_event_id,event_type,payload_hash FROM marketplace_provider_webhook_events WHERE provider='lemon_squeezy' AND related_order_id=$1 AND event_type IN ('order_refunded','subscription_payment_refunded','dispute_created','dispute_resolved') ORDER BY external_event_id ASC FOR UPDATE",[orderId])).rows;
  if(priorRefundEvents.length){
   await lockBuyerWalletForException(client,intent.customer_id,intent.wallet_currency||'USD');
   await client.query("UPDATE marketplace_alt_payment_intents SET status='manual_review',transaction_reference=COALESCE(transaction_reference,$2),updated_at=now() WHERE id=$1",[intent.id,orderId]);
   let walletHoldCreated=false;
   for(const priorEvent of priorRefundEvents){
    await client.query("INSERT INTO marketplace_alt_payment_events(payment_intent_id,provider,external_event_id,payload_hash,verification_method,verification_status) VALUES($1,'lemon_squeezy',$2,$3,'lemon_squeezy_webhook','pending') ON CONFLICT(provider,external_event_id) DO NOTHING",[intent.id,priorEvent.external_event_id,priorEvent.payload_hash]);
    const holdInsert=await client.query("INSERT INTO marketplace_wallet_payment_holds(customer_id,payment_intent_id,provider,external_event_id,currency,amount_minor,reason,status) VALUES($1,$2,'lemon_squeezy',$3,$4,$5,$6,'active') ON CONFLICT(provider,external_event_id) DO NOTHING RETURNING id",[intent.customer_id,intent.id,priorEvent.external_event_id,intent.wallet_currency||'USD',intent.amount_minor,priorEvent.event_type]);
    walletHoldCreated=walletHoldCreated||Boolean(holdInsert.rowCount);
   }
   await client.query('COMMIT');return {accepted:true,processing:'manual_review',reason:'prior_refund_or_dispute_exception',walletHoldCreated};
  }
  const prior=(await client.query("SELECT payment_intent_id,payload_hash FROM marketplace_alt_payment_events WHERE provider='lemon_squeezy' AND external_event_id=$1 FOR UPDATE",[orderId])).rows[0];
  if(prior){
   if(String(prior.payment_intent_id)!==String(intent.id)||prior.payload_hash!==hash){await client.query('ROLLBACK');return reply.code(409).send({error:'Lemon Squeezy order identity was reused with a different payment intent or payload'});}
   if(intent.status==='paid'&&String(intent.transaction_reference)===orderId){await client.query('COMMIT');return {accepted:true,duplicate:true,status:'paid'};}
  }
  const testMode=process.env.LEMON_SQUEEZY_TEST_MODE==='true';
  const valid=validateLemonSqueezyWalletOrder(body,{storeId:process.env.LEMON_SQUEEZY_STORE_ID,variantId:process.env.LEMON_SQUEEZY_VARIANT_ID,amountMinor:Number(intent.amount_minor),intentId:intent.id,testMode});
  if(!valid.ok||!['pending','awaiting_payment'].includes(intent.status)||new Date(intent.expires_at).getTime()<Date.now()){
   if(['pending','awaiting_payment'].includes(intent.status))await client.query("UPDATE marketplace_alt_payment_intents SET status='manual_review',updated_at=now() WHERE id=$1",[intent.id]);
   await client.query("INSERT INTO marketplace_alt_payment_events(payment_intent_id,provider,external_event_id,payload_hash,verification_method,verification_status) VALUES($1,'lemon_squeezy',$2,$3,'lemon_squeezy_webhook','pending') ON CONFLICT(provider,external_event_id) DO NOTHING",[intent.id,orderId,hash]);
   await client.query('COMMIT');return {accepted:true,processing:'manual_review',reason:valid.reason||'intent_not_active'};
  }
  if(prior){await client.query('ROLLBACK');return reply.code(409).send({error:'Lemon Squeezy order was already associated with another processing attempt'});}
  const walletId=await ensureBillingAccount(client,{type:'buyer_wallet',ownerRef:intent.customer_id,currency:'USD',normalBalance:'credit'});
  const clearingId=await ensureBillingAccount(client,{type:'psp_clearing',ownerRef:providerClearingOwnerRef('lemon_squeezy'),currency:'USD',normalBalance:'debit'});
  await postBalancedTransaction(client,{idempotencyKey:'alt-wallet-topup:'+intent.id,source:'wallet_topup',description:'Lemon Squeezy wallet top-up',metadata:{provider:'lemon_squeezy',orderId,checkoutId:intent.provider_reference},postings:[{accountId:clearingId,debit:intent.amount_minor},{accountId:walletId,credit:intent.amount_minor}]});
  await client.query("INSERT INTO marketplace_alt_payment_events(payment_intent_id,provider,external_event_id,payload_hash,verification_method,verification_status) VALUES($1,'lemon_squeezy',$2,$3,'lemon_squeezy_webhook','verified')",[intent.id,orderId,hash]);
  await client.query("UPDATE marketplace_alt_payment_intents SET status='paid',transaction_reference=$1,paid_at=now(),updated_at=now() WHERE id=$2",[orderId,intent.id]);
  await client.query('COMMIT');return {accepted:true,status:'paid',walletCurrency:'USD',amountMinor:intent.amount_minor};
 }catch(error){await client.query('ROLLBACK');if(error.code==='23505')return reply.code(409).send({error:'Lemon Squeezy order has already been claimed'});throw error;}finally{client.release();}
});
app.get('/api/v1/admin/wallet-payments',async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 if(req.user.role!=='admin')return reply.code(403).send({error:'Admin role required'});
 await pool.query("UPDATE marketplace_alt_payment_intents SET status='expired',updated_at=now() WHERE payment_method='payoneer_transfer' AND status='awaiting_payment' AND expires_at<=now()");
 const {rows}=await pool.query("SELECT i.id,i.customer_id,c.email AS customer_email,i.wallet_currency,i.amount_minor,i.asset_code,i.asset_amount,i.provider_reference,i.status,i.expires_at,i.created_at,e.external_event_id AS late_transfer_reference,e.verification_status AS late_transfer_status FROM marketplace_alt_payment_intents i JOIN marketplace_customers c ON c.id=i.customer_id LEFT JOIN LATERAL (SELECT external_event_id,verification_status FROM marketplace_alt_payment_events WHERE payment_intent_id=i.id AND provider='payoneer_transfer' ORDER BY created_at DESC LIMIT 1) e ON true WHERE i.payment_method='payoneer_transfer' AND i.status IN ('awaiting_payment','expired','manual_review') ORDER BY i.created_at ASC LIMIT 100");
 return {items:rows};
});
app.post('/api/v1/admin/wallet-payments/:id/confirm',{schema:{body:{type:'object',additionalProperties:false,required:['bankStatementReference','payerApprovalReference','note'],properties:{bankStatementReference:{type:'string',minLength:3,maxLength:200},payerApprovalReference:{type:'string',minLength:3,maxLength:200},note:{type:'string',minLength:8,maxLength:500}}}}},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 if(req.user.role!=='admin')return reply.code(403).send({error:'Independent admin confirmation required'});
 if(process.env.PAYONEER_RECEIVING_ACCOUNT_ENABLED!=='true')return reply.code(503).send({error:'Payoneer receiving-account credits are disabled pending provider eligibility confirmation'});
 const bankReferenceRaw=String(req.body.bankStatementReference||'');
 let bankReference;try{bankReference=normalizeExternalReference(bankReferenceRaw);}catch{return reply.code(400).send({error:'Invalid bank statement reference'});}
 const payerApprovalReference=String(req.body.payerApprovalReference||'').normalize('NFKC').trim();
 const note=String(req.body.note||'').normalize('NFKC').trim();
 if(payerApprovalReference.length<3||note.length<8)return reply.code(400).send({error:'Independent payer approval reference and review note are required'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const intent=(await client.query("SELECT * FROM marketplace_alt_payment_intents WHERE id=$1 FOR UPDATE",[req.params.id])).rows[0];
  if(!intent||intent.payment_method!=='payoneer_transfer'||intent.status!=='awaiting_payment'){await client.query('ROLLBACK');return reply.code(409).send({error:'Payoneer transfer intent is not awaiting confirmation'});}
  if(new Date(intent.expires_at).getTime()<=Date.now()){
   await client.query("UPDATE marketplace_alt_payment_intents SET status='expired',updated_at=now() WHERE id=$1",[intent.id]);
   await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.payoneer_late_transfer_required','wallet_payment_intent',$2,$3::jsonb)",[req.user.id,intent.id,JSON.stringify({reason:'expired_before_admin_confirmation',bankStatementReference:bankReference})]);
   await client.query('COMMIT');return reply.code(409).send({error:'Payoneer transfer intent expired; use the late-transfer evidence review. No wallet credit was made.'});
  }
  await client.query("SELECT pg_advisory_xact_lock(hashtext('payoneer-bank-statement-reference'),hashtext($1))",[bankReference]);
  const reservedEvent=await client.query("INSERT INTO marketplace_alt_payment_events(payment_intent_id,provider,external_event_id,payload_hash,verification_method,verification_status) VALUES($1,'payoneer_transfer',$2,$3,'manual_bank_review','verified') ON CONFLICT(provider,external_event_id) DO NOTHING RETURNING payment_intent_id",[intent.id,bankReference,createHash('sha256').update(bankReference).digest('hex')]);
  if(!reservedEvent.rowCount){await client.query('ROLLBACK');return reply.code(409).send({error:'Payoneer bank statement reference has already been used'});}
  const walletId=await ensureBillingAccount(client,{type:'buyer_wallet',ownerRef:intent.customer_id,currency:'IDR',normalBalance:'credit'});
  const clearingId=await ensureBillingAccount(client,{type:'psp_clearing',ownerRef:providerClearingOwnerRef('payoneer_transfer'),currency:'IDR',normalBalance:'debit'});
  await postBalancedTransaction(client,{idempotencyKey:'alt-wallet-topup:'+intent.id,source:'wallet_topup',description:'Payoneer bank transfer wallet top-up',metadata:{bankStatementReference:bankReference,payerApprovalReference,note},createdBy:req.user.id,postings:[{accountId:clearingId,debit:intent.amount_minor},{accountId:walletId,credit:intent.amount_minor}]});
  await client.query("UPDATE marketplace_alt_payment_intents SET status='paid',transaction_reference=$1,paid_at=now(),updated_at=now() WHERE id=$2",[bankReference,intent.id]);
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.payoneer_transfer_confirmed','wallet_payment_intent',$2,$3::jsonb)",[req.user.id,intent.id,JSON.stringify({bankStatementReference:bankReference,payerApprovalReference,note})]);
  await client.query('COMMIT');return {id:intent.id,status:'paid'};
 }catch(error){await client.query('ROLLBACK');if(error.code==='23505')return reply.code(409).send({error:'Bank statement reference has already been used'});throw error;}finally{client.release();}
});
app.post('/api/v1/admin/wallet-payments/:id/late-review',{schema:{body:{type:'object',additionalProperties:false,required:['bankStatementReference','payerApprovalReference','note'],properties:{bankStatementReference:{type:'string',minLength:3,maxLength:200},payerApprovalReference:{type:'string',minLength:3,maxLength:200},note:{type:'string',minLength:8,maxLength:500}}}}},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 if(req.user.role!=='admin')return reply.code(403).send({error:'Independent admin review required'});
 if(process.env.PAYONEER_RECEIVING_ACCOUNT_ENABLED!=='true')return reply.code(503).send({error:'Payoneer receiving-account review is disabled'});
 let bankReference;try{bankReference=normalizeExternalReference(req.body.bankStatementReference);}catch{return reply.code(400).send({error:'Invalid bank statement reference'});}
 const payerApprovalReference=String(req.body.payerApprovalReference||'').normalize('NFKC').trim();
 const note=String(req.body.note||'').normalize('NFKC').trim();
 if(payerApprovalReference.length<3||note.length<8)return reply.code(400).send({error:'Independent payer approval reference and review note are required'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const intent=(await client.query("SELECT * FROM marketplace_alt_payment_intents WHERE id=$1 FOR UPDATE",[req.params.id])).rows[0];
  if(!intent||intent.payment_method!=='payoneer_transfer'){await client.query('ROLLBACK');return reply.code(404).send({error:'Payoneer transfer intent not found'});}
  if(intent.status==='awaiting_payment'&&new Date(intent.expires_at).getTime()<=Date.now()){
   await client.query("UPDATE marketplace_alt_payment_intents SET status='expired',updated_at=now() WHERE id=$1",[intent.id]);intent.status='expired';
  }
  if(!['expired','manual_review'].includes(intent.status)){await client.query('ROLLBACK');return reply.code(409).send({error:'Late-transfer evidence can only be recorded for expired or manual-review intents'});}
  await client.query("SELECT pg_advisory_xact_lock(hashtext('payoneer-bank-statement-reference'),hashtext($1))",[bankReference]);
  const inserted=await client.query("INSERT INTO marketplace_alt_payment_events(payment_intent_id,provider,external_event_id,payload_hash,verification_method,verification_status) VALUES($1,'payoneer_transfer',$2,$3,'manual_bank_review','pending') ON CONFLICT(provider,external_event_id) DO NOTHING RETURNING id",[intent.id,bankReference,createHash('sha256').update(bankReference).digest('hex')]);
  if(!inserted.rowCount){
   const prior=(await client.query("SELECT payment_intent_id,verification_status FROM marketplace_alt_payment_events WHERE provider='payoneer_transfer' AND external_event_id=$1 FOR UPDATE",[bankReference])).rows[0];
   if(prior?.payment_intent_id===intent.id&&prior.verification_status==='pending'){await client.query('COMMIT');return {id:intent.id,status:'manual_review',credited:false,duplicate:true};}
   await client.query('ROLLBACK');return reply.code(409).send({error:'Payoneer statement reference has already been recorded'});
  }
  await client.query("UPDATE marketplace_alt_payment_intents SET status='manual_review',updated_at=now() WHERE id=$1",[intent.id]);
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.payoneer_late_transfer_recorded','wallet_payment_intent',$2,$3::jsonb)",[req.user.id,intent.id,JSON.stringify({bankStatementReference:bankReference,payerApprovalReference,note,credited:false})]);
  await client.query('COMMIT');return {id:intent.id,status:'manual_review',credited:false};
 }catch(error){await client.query('ROLLBACK');if(error.code==='23505')return reply.code(409).send({error:'Payoneer statement reference has already been recorded'});throw error;}finally{client.release();}
});
app.get('/api/v1/admin/wallet-payment-holds',async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 if(req.user.role!=='admin')return reply.code(403).send({error:'Admin access required'});
 const items=(await pool.query("SELECT h.id,h.customer_id,c.email,h.payment_intent_id,h.provider,h.external_event_id,h.currency,h.amount_minor,h.reason,h.status,h.created_at FROM marketplace_wallet_payment_holds h JOIN marketplace_customers c ON c.id=h.customer_id WHERE h.status='active' ORDER BY h.created_at ASC LIMIT 200")).rows;
 const unlinkedEvents=(await pool.query("SELECT e.external_event_id,e.event_type,e.processing_status FROM marketplace_provider_webhook_events e WHERE e.provider='lemon_squeezy' AND e.processing_status='manual_review' AND e.event_type IN ('order_refunded','subscription_payment_refunded','dispute_created','dispute_resolved') AND NOT EXISTS(SELECT 1 FROM marketplace_wallet_payment_holds h WHERE h.provider=e.provider AND h.external_event_id=e.external_event_id) AND NOT EXISTS(SELECT 1 FROM marketplace_wallet_payment_exception_reviews r WHERE r.provider=e.provider AND r.external_event_id=e.external_event_id) ORDER BY e.external_event_id ASC LIMIT 100")).rows;
 return {items,unlinkedEvents};
});
app.post('/api/v1/admin/wallet-payment-exceptions/:eventId/resolve',{schema:{params:{type:'object',additionalProperties:false,required:['eventId'],properties:{eventId:{type:'string',minLength:1,maxLength:255}}},body:{type:'object',additionalProperties:false,required:['resolutionReference','resolutionNote'],properties:{resolutionReference:{type:'string',minLength:3,maxLength:500,pattern:'.*\\S.*'},resolutionNote:{type:'string',minLength:8,maxLength:1000,pattern:'.*\\S.*'}}}}},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 if(req.user.role!=='admin')return reply.code(403).send({error:'Admin access required'});
 if(req.body.resolutionReference.trim().length<3||req.body.resolutionNote.trim().length<8)return reply.code(400).send({error:'Resolution reference must contain 3 characters and note must contain 8 characters after trimming'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const event=(await client.query("SELECT * FROM marketplace_provider_webhook_events WHERE provider='lemon_squeezy' AND external_event_id=$1 AND event_type IN ('order_refunded','subscription_payment_refunded','dispute_created','dispute_resolved') AND processing_status='manual_review' FOR UPDATE",[req.params.eventId])).rows[0];
  if(!event){await client.query('ROLLBACK');return reply.code(404).send({error:'Unlinked provider exception not found or already resolved'});}
  const hold=(await client.query("SELECT id FROM marketplace_wallet_payment_holds WHERE provider='lemon_squeezy' AND external_event_id=$1",[req.params.eventId])).rows[0];
  if(hold){await client.query('ROLLBACK');return reply.code(409).send({error:'This provider event has a linked wallet hold; resolve the hold instead'});}
  const inserted=await client.query("INSERT INTO marketplace_wallet_payment_exception_reviews(provider,external_event_id,event_type,resolution_reference,resolution_note,resolved_by) VALUES('lemon_squeezy',$1,$2,$3,$4,$5) ON CONFLICT(provider,external_event_id) DO NOTHING RETURNING id",[req.params.eventId,event.event_type,req.body.resolutionReference.trim(),req.body.resolutionNote.trim(),req.user.id]);
  if(!inserted.rowCount){await client.query('ROLLBACK');return reply.code(409).send({error:'Provider exception has already been resolved'});}
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.wallet_payment_exception_resolved','provider_webhook_event',$2,$3::jsonb)",[req.user.id,req.params.eventId,JSON.stringify({provider:'lemon_squeezy',eventType:event.event_type,resolutionReference:req.body.resolutionReference.trim(),resolutionNote:req.body.resolutionNote.trim()})]);
  await client.query('COMMIT');return {externalEventId:req.params.eventId,status:'resolved'};
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
});
app.post('/api/v1/admin/wallet-payment-holds/:id/release',{schema:{params:{type:'object',additionalProperties:false,required:['id'],properties:{id:{type:'string',format:'uuid'}}},body:{type:'object',additionalProperties:false,required:['resolutionReference','resolutionNote'],properties:{resolutionReference:{type:'string',minLength:3,maxLength:500,pattern:'.*\\S.*'},resolutionNote:{type:'string',minLength:8,maxLength:1000,pattern:'.*\\S.*'}}}}},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 if(req.user.role!=='admin')return reply.code(403).send({error:'Admin access required'});
 if(req.body.resolutionReference.trim().length<3||req.body.resolutionNote.trim().length<8)return reply.code(400).send({error:'Resolution reference must contain 3 characters and note must contain 8 characters after trimming'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const hold=(await client.query("SELECT * FROM marketplace_wallet_payment_holds WHERE id=$1 FOR UPDATE",[req.params.id])).rows[0];
  if(!hold){await client.query('ROLLBACK');return reply.code(404).send({error:'Wallet payment hold not found'});}
  if(hold.status==='released'){await client.query('COMMIT');return {id:hold.id,status:'released',duplicate:true};}
  await client.query("UPDATE marketplace_wallet_payment_holds SET status='released',released_at=now(),released_by=$1,resolution_reference=$2,resolution_note=$3 WHERE id=$4",[req.user.id,req.body.resolutionReference.trim(),req.body.resolutionNote.trim(),hold.id]);
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.wallet_payment_hold_released','wallet_payment_hold',$2,$3::jsonb)",[req.user.id,hold.id,JSON.stringify({provider:hold.provider,externalEventId:hold.external_event_id,currency:hold.currency,amountMinor:hold.amount_minor,resolutionReference:req.body.resolutionReference.trim(),resolutionNote:req.body.resolutionNote.trim()})]);
  await client.query('COMMIT');return {id:hold.id,status:'released'};
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
});
app.post('/api/v1/integrations/settlements/lemon-squeezy/webhook',{config:{rawBody:true}},async(req,reply)=>{
 const secret=process.env.LEMON_SQUEEZY_WEBHOOK_SECRET||'';
 if(!verifyLemonSqueezyWebhook(req.rawBody,req.headers['x-signature'],secret))return reply.code(401).send({error:'Invalid Lemon Squeezy webhook signature'});
 let body;try{body=JSON.parse(req.rawBody);}catch{return reply.code(400).send({error:'Invalid webhook JSON'});}
 const hash=providerWebhookPayloadHash(req.rawBody),eventId=settlementEventIdentity('lemon_squeezy',body,null,hash);
 if(!eventId)return reply.code(400).send({error:'Missing Lemon Squeezy event identity'});
 const result=await pool.query("INSERT INTO marketplace_provider_webhook_events(provider,external_event_id,event_type,payload_hash,signature_scheme,signature_valid,processing_status) VALUES('lemon_squeezy',$1,$2,$3,'hmac_sha256',true,'manual_review') ON CONFLICT(provider,external_event_id) DO NOTHING RETURNING id",[eventId,body.meta.event_name,hash]);
 if(!result.rowCount){
  const prior=(await pool.query("SELECT payload_hash FROM marketplace_provider_webhook_events WHERE provider='lemon_squeezy' AND external_event_id=$1",[eventId])).rows[0];
  if(!prior)return reply.code(409).send({error:'Settlement event conflict'});
  const incoming=Buffer.from(hash,'hex'),stored=Buffer.from(prior.payload_hash,'hex');
  if(incoming.length!==stored.length||!timingSafeEqual(incoming,stored))return reply.code(409).send({error:'Lemon Squeezy event identity was reused with a different payload'});
 }
 return {accepted:true,duplicate:!result.rowCount,processing:'manual_review'};
});
app.get('/api/v1/admin/marketplace-refunds',async(req,reply)=>{
 if(req.user.role!=='admin')return reply.code(403).send({error:'Independent admin review required'});
 const jobs=(await pool.query(
  "SELECT u.id AS usage_id,COALESCE(j.entitlement_id,u.entitlement_id) AS entitlement_id,j.amount_minor,j.currency, " +
  "CASE WHEN j.status='manual_review' THEN j.status ELSE 'manual_review' END AS status, " +
  "COALESCE(j.attempts,0) AS attempts,COALESCE(j.last_error,'Upstream outcome unknown; manual reconciliation required') AS last_error, " +
  "u.occurred_at AS created_at,COALESCE(j.updated_at,i.updated_at) AS updated_at,(j.usage_id IS NOT NULL) AS billable " +
  "FROM marketplace_mcp_call_idempotency i JOIN marketplace_buyer_tool_usage u ON u.id=i.usage_id " +
  "LEFT JOIN marketplace_call_refund_jobs j ON j.usage_id=u.id " +
  "WHERE (i.status='unknown' AND u.outcome='pending' AND (j.usage_id IS NULL OR j.status='manual_review')) " +
  "OR (j.status='manual_review' AND u.outcome='failure') " +
  "ORDER BY COALESCE(j.updated_at,i.updated_at) ASC LIMIT 100"
 )).rows;
 return {jobs};
});
app.post('/api/v1/admin/marketplace-refunds/:usageId/resolve',{schema:{body:{type:'object',additionalProperties:false,required:['decision','note'],properties:{decision:{type:'string',enum:['refund','no_refund','failure','success']},note:{type:'string',minLength:8,maxLength:500}}}}},async(req,reply)=>{
 if(req.user.role!=='admin')return reply.code(403).send({error:'Independent admin review required'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const usage=(await client.query(
   "SELECT u.id,u.outcome,u.entitlement_id,i.id AS idempotency_id,i.status AS idempotency_status " +
   "FROM marketplace_buyer_tool_usage u JOIN marketplace_mcp_call_idempotency i ON i.usage_id=u.id " +
   "WHERE u.id=$1 FOR UPDATE OF u,i",[req.params.usageId]
  )).rows[0];
  if(!usage){await client.query('ROLLBACK');return reply.code(409).send({error:'Usage or idempotency record is missing; reconcile before resolving'});}
  const job=(await client.query("SELECT usage_id,status,entitlement_id FROM marketplace_call_refund_jobs WHERE usage_id=$1 FOR UPDATE",[usage.id])).rows[0]||null;
  const isUnknown=usage.idempotency_status==='unknown'&&usage.outcome==='pending';
  if(isUnknown&&job&&job.status!=='manual_review'){await client.query('ROLLBACK');return reply.code(409).send({error:'Billable call has not entered manual review; refresh the queue before resolving'});}
  const retryFailedRefund=Boolean(job&&job.status==='manual_review'&&usage.outcome==='failure');
  if(!isUnknown&&!retryFailedRefund){await client.query('ROLLBACK');return reply.code(409).send({error:'Only unresolved calls or exhausted confirmed refunds can be resolved'});}
  const billable=Boolean(job);
  let status=job?.status||'not_required';
  let outcome=usage.outcome;
  if(isUnknown){
   if(billable&& !['refund','no_refund'].includes(req.body.decision)){await client.query('ROLLBACK');return reply.code(400).send({error:'Billable calls require a refund or no_refund decision'});}
   if(!billable&& !['failure','success'].includes(req.body.decision)){await client.query('ROLLBACK');return reply.code(400).send({error:'Unbilled calls require a failure or success decision'});}
   const failedOutcome=billable?req.body.decision==='refund':req.body.decision==='failure';
   outcome=failedOutcome?'failure':'success';
   status=billable?(failedOutcome?'pending':'not_required'):'not_required';
   if(outcome==='failure'){
    const entitlementId=job?.entitlement_id||usage.entitlement_id;
    if(!entitlementId){await client.query('ROLLBACK');return reply.code(409).send({error:'The consumed entitlement is missing; quota restoration is blocked pending ledger review'});}
    const restored=await client.query("UPDATE api_purchase_entitlements SET calls_used=GREATEST(calls_used-1,0) WHERE id=$1 AND calls_used>0 RETURNING id",[entitlementId]);
    if(!restored.rowCount){await client.query('ROLLBACK');return reply.code(409).send({error:'Entitlement quota was already restored or is inconsistent; manual accounting review required'});}
   }
   await client.query("UPDATE marketplace_buyer_tool_usage SET outcome=$1 WHERE id=$2 AND outcome='pending'",[outcome,usage.id]);
   await client.query(
    "UPDATE marketplace_mcp_call_idempotency SET status='completed',response=$1::jsonb,updated_at=now() WHERE id=$2 AND status='unknown'",
    [JSON.stringify(outcome==='failure'
      ?{jsonrpc:'2.0',id:null,error:{code:-32007,message:billable?'Administrator confirmed failure; refund processing has been initiated.':'Administrator confirmed failure; the included/free quota has been restored.'}}
      :{jsonrpc:'2.0',id:null,result:{content:[{type:'text',text:'Administrator reconciled this call as successful. The original upstream response is unavailable.'}],reconciled:true}}),usage.idempotency_id]
   );
  }else{
   if(req.body.decision!=='refund'){await client.query('ROLLBACK');return reply.code(409).send({error:'A confirmed failed billable call must be refunded; only retrying the refund is permitted'});}
   status='pending';
  }
  if(job){
   await client.query("UPDATE marketplace_call_refund_jobs SET status=$1,attempts=0,next_attempt_at=now(),last_error=$2,updated_at=now() WHERE usage_id=$3",[status,'Admin review: '+req.body.note,usage.id]);
  }
  await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'billing.marketplace_call_reconciled','marketplace_buyer_tool_usage',$2,$3::jsonb)",[req.user.id,usage.id,JSON.stringify({decision:req.body.decision,note:req.body.note,previousOutcome:usage.outcome,resolvedOutcome:outcome,billable})]);
  await client.query('COMMIT');
  if(status==='pending')processDueMarketplaceRefunds(pool,req.log,{limit:1}).catch(error=>req.log.error({err:error,usageId:usage.id},'Admin-approved refund attempt failed'));
  return {usageId:usage.id,status,outcome,billable};
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
});
app.setNotFoundHandler((req,reply)=>req.url.startsWith('/api/')?reply.code(404).send({error:'Not found'}):reply.code(404).type('text/plain').send('Not found'));
app.addHook('onClose', async()=>{ if(refundWorkerTimer)clearInterval(refundWorkerTimer); await runtime.closeAll(); if(pool) await pool.end(); });
try {
  if (pool) {
    await initDatabase();
    await bootstrapOwner({
      pool,
      ownerEmail,
      bootstrapEmail: process.env.BOOTSTRAP_ADMIN_EMAIL,
      bootstrapPassword: process.env.BOOTSTRAP_ADMIN_PASSWORD,
      hashPassword
    });
    const adminCount=Number((await pool.query("SELECT count(*)::int AS n FROM admin_users WHERE is_active=true AND role IN ('owner','admin')")).rows[0].n);
    if(runtimeConfig.production&&adminCount===0)throw new Error('Production startup blocked: create an active owner/admin identity before release.');
    if(runtimeConfig.production&&!Number((await pool.query("SELECT count(*)::int AS n FROM admin_users WHERE role='owner' AND is_active=true AND lower(email)=lower($1)",[ownerEmail])).rows[0].n))throw new Error('Production startup blocked: an active Owner account matching OWNER_EMAIL is required.');
    const saved=(await pool.query("SELECT id,name,transport,endpoint,secret_ref AS \"secretEnv\",enabled,status,created_at AS \"createdAt\" FROM mcp_connections WHERE transport='streamable-http' AND endpoint IS NOT NULL")).rows;
    for (const row of saved) { try { runtime.register({...row,secretEnv:row.secretEnv,enabled:false,status:'registered'}); } catch {} }
  } else if(runtimeConfig.production) {
    throw new Error('Production startup blocked: DATABASE_URL is required.');
  }
  await app.listen({ port, host });
  if(pool){
   refundWorkerTimer=setInterval(()=>processDueMarketplaceRefunds(pool,app.log).catch(error=>app.log.error({err:error},'Marketplace refund worker failed')),15000);
   refundWorkerTimer.unref();
   processDueMarketplaceRefunds(pool,app.log).catch(error=>app.log.error({err:error},'Initial marketplace refund recovery failed'));
  }
} catch (error) { app.log.error(error); process.exit(1); }

for (const signal of ['SIGINT','SIGTERM']) {
 process.once(signal, async () => {
  app.log.info({signal},'Graceful shutdown requested');
  try { await app.close(); process.exit(0); }
  catch (error) { app.log.error({err:error},'Graceful shutdown failed'); process.exit(1); }
 });
}
