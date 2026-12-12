import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const GOOGLE_TOKENINFO = 'https://oauth2.googleapis.com/tokeninfo';

export const randomSecret = (bytes=32) => randomBytes(bytes).toString('base64url');
export const sha256 = value => createHash('sha256').update(value).digest('hex');
export const pkceChallenge = verifier => createHash('sha256').update(verifier).digest('base64url');
export function safeEqualText(a,b) {
  if(typeof a!=='string'||typeof b!=='string') return false;
  const x=Buffer.from(a), y=Buffer.from(b);
  return x.length===y.length && timingSafeEqual(x,y);
}
export function buildGoogleAuthorizationUrl({clientId,redirectUri,state,nonce,codeVerifier}) {
  if(!clientId||!redirectUri||!state||!nonce||!codeVerifier) throw new Error('Google OAuth parameters are required');
  const url=new URL(GOOGLE_AUTH);
  for(const [key,value] of Object.entries({
    client_id:clientId,redirect_uri:redirectUri,response_type:'code',scope:'openid email profile',
    state,nonce,code_challenge:pkceChallenge(codeVerifier),code_challenge_method:'S256',
    prompt:'select_account'
  })) url.searchParams.set(key,value);
  return url.toString();
}
export async function exchangeGoogleCode({code,codeVerifier,clientId,clientSecret,redirectUri,fetchImpl=fetch}) {
  const response=await fetchImpl(GOOGLE_TOKEN,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded',accept:'application/json'},
    body:new URLSearchParams({code,code_verifier:codeVerifier,client_id:clientId,client_secret:clientSecret,redirect_uri:redirectUri,grant_type:'authorization_code'}),
    signal:AbortSignal.timeout(10000)});
  if(!response.ok) throw new Error('Google authorization code exchange failed');
  const data=await response.json();
  if(typeof data.id_token!=='string'||!data.id_token) throw new Error('Google did not return an OpenID ID token');
  return data;
}
// Google tokeninfo validates the signed ID token with Google's issuer keys and returns verified claims.
export async function verifyGoogleIdToken(idToken,{clientId,expectedNonce,fetchImpl=fetch,now=Date.now()}) {
  if(typeof idToken!=='string'||idToken.length>10000) throw new Error('Invalid Google ID token');
  const response=await fetchImpl(GOOGLE_TOKENINFO+'?id_token='+encodeURIComponent(idToken),{headers:{accept:'application/json'},signal:AbortSignal.timeout(10000)});
  if(!response.ok) throw new Error('Google ID token verification failed');
  const claims=await response.json();
  const audience=claims.aud;
  const audiences=Array.isArray(audience)?audience:[audience];
  if(!audiences.includes(clientId)) throw new Error('Google ID token audience mismatch');
  if(!['accounts.google.com','https://accounts.google.com'].includes(claims.iss)) throw new Error('Google ID token issuer mismatch');
  if(!claims.sub||typeof claims.sub!=='string'||claims.sub.length>255) throw new Error('Google subject is missing');
  if(claims.email_verified!==true&&claims.email_verified!=='true') throw new Error('Google email is not verified');
  if(typeof claims.email!=='string'||claims.email.length>254||!claims.email.includes('@')) throw new Error('Google email claim is invalid');
  if(!claims.nonce||!safeEqualText(claims.nonce,expectedNonce)) throw new Error('Google ID token nonce mismatch');
  const expiry=Number(claims.exp)*1000;
  if(!Number.isFinite(expiry)||expiry<=now||expiry>now+3600_000) throw new Error('Google ID token is expired or has an invalid lifetime');
  return {subject:claims.sub,email:claims.email.toLowerCase(),name:typeof claims.name==='string'?claims.name.slice(0,120):''};
}
