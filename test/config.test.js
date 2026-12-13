import test from 'node:test';
import assert from 'node:assert/strict';
import { getRuntimeConfig } from '../src/config.js';

const valid = {
 NODE_ENV:'production', PORT:'3000', DATABASE_URL:'postgresql://app:secret@db.internal/app',
 DATABASE_SSL:'true', CORS_ORIGINS:'https://market.example,https://www.market.example',
 APP_PUBLIC_URL:'https://market.example', TRUST_PROXY_HOPS:'1', OWNER_EMAIL:'neestees10@gmail.com'
};

test('production config requires encrypted database transport and explicit HTTPS origins',()=>{
 assert.equal(getRuntimeConfig(valid).production,true);
 assert.equal(getRuntimeConfig(valid).ownerEmail,'neestees10@gmail.com');
 for(const patch of [
  {DATABASE_URL:''},{DATABASE_SSL:'false'},{CORS_ORIGINS:'*'},
  {CORS_ORIGINS:'http://market.example'},{APP_PUBLIC_URL:'http://market.example'},
  {TRUST_PROXY:'true'},{TRUST_PROXY_HOPS:'999'},{OWNER_EMAIL:'not-an-email'}
 ]) assert.throws(()=>getRuntimeConfig({...valid,...patch}));
});

test('development defaults to loopback and does not trust forwarded headers',()=>{
 const config=getRuntimeConfig({NODE_ENV:'development'});
 assert.equal(config.host,'127.0.0.1');
 assert.equal(config.trustProxyHops,0);
 assert.equal(config.ownerEmail,'');
});

test('container production defaults to all interfaces with bounded proxy trust',()=>{
 const config=getRuntimeConfig(valid);
 assert.equal(config.host,'0.0.0.0');
 assert.equal(config.trustProxyHops,1);
});

test('invalid ports and proxy hop counts fail closed',()=>{
 assert.throws(()=>getRuntimeConfig({PORT:'0'}));
 assert.throws(()=>getRuntimeConfig({TRUST_PROXY_HOPS:'true'}));
});
