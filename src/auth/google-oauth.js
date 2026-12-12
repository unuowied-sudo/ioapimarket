import { createHash, randomBytes, timingSafeEqual, createPublicKey, verify as verifySignature } from 'node:crypto';

const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const GOOGLE_JWKS = 'https://www.googleapis.com/oauth2/v3/certs';
let jwksCache=null,jwksCacheUntil=0;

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
// Verify Google ID tokens locally against Google's published signing keys.
export async function verifyGoogleIdToken(idToken,{clientId,expectedNonce,fetchImpl=fetch,now=Date.now()}) {
  if(typeof idToken!=='string'||idToken.length>10000) throw new Error('Invalid Google ID token');
  const parts=idToken.split('.');
  if(parts.length!==3) throw new Error('Malformed Google ID token');
  let header,claims;
  try { header=JSON.parse(Buffer.from(parts[0],'base64url').toString('utf8')); claims=JSON.parse(Buffer.from(parts[1],'base64url').toString('utf8')); }
  catch { throw new Error('Malformed Google ID token'); }
  if(header.alg!=='RS256'||typeof header.kid!=='string') throw new Error('Unsupported Google ID token signing algorithm');
  if(!jwksCache||jwksCacheUntil<=now) {
    const response=await fetchImpl(GOOGLE_JWKS,{headers:{accept:'application/json'},signal:AbortSignal.timeout(10000)});
    if(!response.ok) throw new Error('Unable to retrieve Google signing keys');
    const data=await response.json();
    if(!Array.isArray(data.keys)) throw new Error('Invalid Google signing-key response');
    jwksCache=data.keys;
    const cacheControl=response.headers?.get?.('cache-control')||'';
    const maxAge=Number(/max-age=(\\d+)/i.exec(cacheControl)?.[1]||3600);
    jwksCacheUntil=now+Math.min(Math.max(maxAge,60),86400)*1000;
  }
  const jwk=jwksCache.find(key=>key.kid===header.kid&&key.kty==='RSA'&&(!key.use||key.use==='sig'));
  if(!jwk) { jwksCache=null;jwksCacheUntil=0;throw new Error('Unknown Google signing key'); }
  const publicKey=createPublicKey({key:jwk,format:'jwk'});
  const signingInput=Buffer.from(parts[0]+'.'+parts[1]);
  const signature=Buffer.from(parts[2],'base64url');
  if(!verifySignature('RSA-SHA256',signingInput,publicKey,signature)) throw new Error('Invalid Google ID token signature');
  if(![ 'accounts.google.com','https://accounts.google.com' ].includes(claims.iss)) throw new Error('Google ID token issuer mismatch');
  if(claims.aud!==clientId) throw new Error('Google ID token audience mismatch');
  if(claims.azp&&claims.azp!==clientId) throw new Error('Google ID token authorized-party mismatch');
  if(!claims.sub||typeof claims.sub!=='string'||claims.sub.length>255) throw new Error('Google subject is missing');
  if(claims.email_verified!==true) throw new Error('Google email is not verified');
  if(typeof claims.email!=='string'||claims.email.length>254||!claims.email.includes('@')) throw new Error('Google email claim is invalid');
  if(!claims.nonce||!safeEqualText(claims.nonce,expectedNonce)) throw new Error('Google ID token nonce mismatch');
  const expiry=Number(claims.exp)*1000,issued=Number(claims.iat)*1000;
  if(!Number.isFinite(expiry)||expiry<=now||expiry>now+3600_000||!Number.isFinite(issued)||issued>now+300_000||issued<now-3600_000)
    throw new Error('Google ID token has an invalid lifetime');
  if(claims.nbf!==undefined&&Number(claims.nbf)*1000>now+300_000) throw new Error('Google ID token is not yet valid');
  return {subject:claims.sub,email:claims.email.toLowerCase(),name:typeof claims.name==='string'?claims.name.slice(0,120):''};
}
