import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeExternalReference } from '../src/marketplace/provider-references.js';

test('provider references normalize case, Unicode compatibility and whitespace consistently',()=>{
 assert.equal(normalizeExternalReference('  abC  123 '),'ABC123');
 assert.equal(normalizeExternalReference('ＡＢＣ１２３'),'ABC123');
 assert.equal(normalizeExternalReference('abc\t123'),'ABC123');
});

test('provider reference normalization rejects empty, control-only, and out-of-range values',()=>{
 assert.throws(()=>normalizeExternalReference('   '));
 assert.throws(()=>normalizeExternalReference('ab'));
 assert.throws(()=>normalizeExternalReference('A'.repeat(201)));
 assert.throws(()=>normalizeExternalReference('ABC\n123'));
 assert.throws(()=>normalizeExternalReference(null));
});
