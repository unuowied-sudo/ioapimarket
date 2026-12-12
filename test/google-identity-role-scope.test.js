import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('Google OAuth resolves identity only within the explicitly selected portal role', async()=>{
 const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');
 assert.match(server,/WHERE provider='google' AND subject=\$1 AND account_type=\$2 FOR UPDATE/);
 assert.doesNotMatch(server,/Google account already belongs to another account type/);
});

test('Google identity schema permits one subject to have separate Buyer and Seller mappings',async()=>{
 const migration=await readFile(new URL('../sql/migrations/024_google_identity_per_account_type.sql',import.meta.url),'utf8');
 assert.match(migration,/DROP INDEX IF EXISTS marketplace_auth_identity_subject_uq/);
 assert.match(migration,/ON marketplace_auth_identities\(provider,subject,account_type\)/);
});
