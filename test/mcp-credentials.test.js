import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { encryptMcpCredential, decryptMcpCredential } from '../src/mcp/credentials.js';

const key = randomBytes(32).toString('base64');

test('MCP credentials encrypt and decrypt using AES-256-GCM',()=>{
 const record=encryptMcpCredential('secret-token',key);
 assert.notEqual(record.ciphertext,'secret-token');
 assert.equal(decryptMcpCredential(record,key),'secret-token');
});

test('MCP credential ciphertext tampering is rejected',()=>{
 const record=encryptMcpCredential('secret-token',key);
 record.ciphertext=Buffer.from('tampered').toString('base64');
 assert.throws(()=>decryptMcpCredential(record,key));
});

test('MCP credential key must be a canonical base64 32-byte key',()=>{
 assert.throws(()=>encryptMcpCredential('secret-token','bad'));
 assert.throws(()=>encryptMcpCredential('secret-token',randomBytes(16).toString('base64')));
});

test('MCP credential plaintext length is bounded',()=>{
 assert.throws(()=>encryptMcpCredential('',key));
 assert.throws(()=>encryptMcpCredential('x'.repeat(8193),key));
});


test('MCP credential envelope rejects malformed or non-canonical base64 fields before decryption',()=>{
 const record=encryptMcpCredential('secret-token',key);
 for (const field of ['nonce','tag','ciphertext']) {
  const malformed={...record,[field]:'%%%not-base64%%%'};
  assert.throws(()=>decryptMcpCredential(malformed,key));
 }
 assert.throws(()=>decryptMcpCredential({...record,nonce:Buffer.alloc(11).toString('base64')},key));
 assert.throws(()=>decryptMcpCredential({...record,tag:Buffer.alloc(15).toString('base64')},key));
 assert.throws(()=>decryptMcpCredential({...record,ciphertext:Buffer.alloc(32769).toString('base64')},key));
});
