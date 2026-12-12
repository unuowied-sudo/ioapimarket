import test from 'node:test';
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
test('ID token validation rejects audience, issuer, nonce and unverified email',async()=>{
 const valid={aud:'client-id',iss:'https://accounts.google.com',sub:'google-sub',email:'buyer@example.com',email_verified:true,nonce:'nonce',exp:String(Math.floor(Date.now()/1000)+300),name:'Buyer'};
 const fetchImpl=async()=>({ok:true,json:async()=>valid});
 assert.deepEqual(await verifyGoogleIdToken('signed-token',{clientId:'client-id',expectedNonce:'nonce',fetchImpl}),{subject:'google-sub',email:'buyer@example.com',name:'Buyer'});
 for(const patch of [{aud:'other'},{iss:'https://evil.test'},{nonce:'wrong'},{email_verified:false},{exp:'1'}]) {
  await assert.rejects(()=>verifyGoogleIdToken('signed-token',{clientId:'client-id',expectedNonce:'nonce',fetchImpl:async()=>({ok:true,json:async()=>({...valid,...patch})})}));
 }
});
