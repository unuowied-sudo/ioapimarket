import test from 'node:test';
import { generateKeyPairSync, sign } from 'node:crypto';
import assert from 'node:assert/strict';
import {buildGoogleAuthorizationUrl,pkceChallenge,randomSecret,safeEqualText,verifyGoogleIdToken} from '../src/auth/google-oauth.js';

test('Google authorization URL uses OIDC, state, nonce and S256 PKCE',()=>{
 const verifier=randomSecret(),state=randomSecret(),nonce=randomSecret();
 const url=new URL(buildGoogleAuthorizationUrl({clientId:'client-id',redirectUri:'https://example.test/callback',state,nonce,codeVerifier:verifier}));
 assert.equal(url.origin,'https://accounts.google.com');
 assert.equal(url.searchParams.get('response_type'),'code');
 assert.equal(url.searchParams.get('scope'),'openid email profile');
 assert.equal(url.searchParams.get('state'),state);
 assert.equal(url.searchParams.get('nonce'),nonce);
 assert.equal(url.searchParams.get('code_challenge_method'),'S256');
 assert.equal(url.searchParams.get('code_challenge'),pkceChallenge(verifier));
});
test('constant-time comparison rejects different or missing values',()=>{
 assert.equal(safeEqualText('same','same'),true);
 assert.equal(safeEqualText('same','diff'),false);
 assert.equal(safeEqualText(undefined,'diff'),false);
});
test('ID token validation verifies Google JWKS signature and rejects invalid claims',async()=>{
 const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
 const jwk=publicKey.export({format:'jwk'});
 const key={...jwk,kid:'test-key',kty:'RSA',use:'sig',alg:'RS256'};
 const fetchImpl=async()=>({ok:true,headers:{get:()=> 'public, max-age=3600'},json:async()=>({keys:[key]})});
 const base={aud:'client-id',iss:'https://accounts.google.com',sub:'google-sub',email:'buyer@example.com',email_verified:true,nonce:'nonce',exp:Math.floor(Date.now()/1000)+300,iat:Math.floor(Date.now()/1000),name:'Buyer'};
 const makeToken=claims=>{
  const h=Buffer.from(JSON.stringify({alg:'RS256',kid:'test-key',typ:'JWT'})).toString('base64url');
  const p=Buffer.from(JSON.stringify(claims)).toString('base64url');
  const input=h+'.'+p;
  return input+'.'+sign('RSA-SHA256',Buffer.from(input),privateKey).toString('base64url');
 };
 const valid=makeToken(base);
 assert.deepEqual(await verifyGoogleIdToken(valid,{clientId:'client-id',expectedNonce:'nonce',fetchImpl}),{subject:'google-sub',email:'buyer@example.com',name:'Buyer'});
 for(const patch of [{aud:'other'},{iss:'https://evil.test'},{nonce:'wrong'},{email_verified:false},{exp:1},{azp:'other'}]) {
  await assert.rejects(()=>verifyGoogleIdToken(makeToken({...base,...patch}),{clientId:'client-id',expectedNonce:'nonce',fetchImpl}));
 }
 const parts=valid.split('.');parts[2]=Buffer.alloc(256).toString('base64url');
 await assert.rejects(()=>verifyGoogleIdToken(parts.join('.'),{clientId:'client-id',expectedNonce:'nonce',fetchImpl}));
});
