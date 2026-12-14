import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { normalizeExternalReference } from '../src/marketplace/provider-references.js';

const migration=await readFile(new URL('../sql/migrations/053_global_payout_provider_reference_uniqueness.sql',import.meta.url),'utf8');
const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');

test('global payout reference index canonicalizes case and internal whitespace across beneficiaries',()=>{
 assert.match(migration,/CREATE UNIQUE INDEX IF NOT EXISTS marketplace_payout_provider_reference_global_uq/);
 assert.match(migration,/lower\(regexp_replace\(trim\(provider_reference\), '\\s\+', '', 'g'\)\)/);
 assert.match(migration,/Duplicate normalized payout provider references exist/);
 assert.match(migration,/Blank payout provider references exist/);
});

test('Payoneer statement references use the same canonical identity before reservation and locking',()=>{
 assert.equal(normalizeExternalReference('  abc 123 '),'ABC123');
 assert.equal(normalizeExternalReference('ＡＢＣ１２３'),'ABC123');
 assert.match(server,/normalizeExternalReference\(bankReferenceRaw\)/);
 assert.match(server,/pg_advisory_xact_lock\(hashtext\('payoneer-bank-statement-reference'\)/);
});

test('all payout settlement provider references are normalized before persistence where applicable',()=>{
 assert.match(server,/normalizeExternalReference\(req\.body\.providerReference\)/);
});
