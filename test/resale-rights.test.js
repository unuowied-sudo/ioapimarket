import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateResaleRights, modificationReviewItem, SELLER_RESALE_TERMS_VERSION } from '../src/marketplace/resale-rights.js';

const now = new Date('2026-12-17T00:00:00Z');
const base = { rightsBasis: 'licensed', licenseProofUrl: 'https://vendor.example/license.pdf', commercialResaleAllowed: true, modificationAllowed: true, attributionRequired: false, sellerTermsAccepted: true };

test('accepts a licensed API with written proof and records the terms version', () => {
  const r = validateResaleRights(base, now);
  assert.equal(r.ok, true);
  assert.equal(r.rights.termsVersion, SELLER_RESALE_TERMS_VERSION);
  assert.equal(r.rights.licenseProofUrl, 'https://vendor.example/license.pdf');
  assert.equal(r.rights.attributionText, null);
});

test('refuses non-commercial licenses and unaccepted terms', () => {
  assert.equal(validateResaleRights({ ...base, commercialResaleAllowed: false }, now).ok, false);
  assert.equal(validateResaleRights({ ...base, sellerTermsAccepted: false }, now).ok, false);
});

test('requires written proof unless the Seller is the owner', () => {
  assert.equal(validateResaleRights({ ...base, licenseProofUrl: undefined }, now).ok, false);
  assert.equal(validateResaleRights({ ...base, rightsBasis: 'reseller_agreement', licenseProofUrl: 'http://insecure.example/x' }, now).ok, false);
  assert.equal(validateResaleRights({ ...base, rightsBasis: 'owner', licenseProofUrl: undefined }, now).ok, true);
});

test('requires attribution text when attribution is required', () => {
  assert.equal(validateResaleRights({ ...base, attributionRequired: true }, now).ok, false);
  const r = validateResaleRights({ ...base, attributionRequired: true, attributionText: '  Data by Vendor Inc.  ' }, now);
  assert.equal(r.ok, true);
  assert.equal(r.rights.attributionText, 'Data by Vendor Inc.');
});

test('rejects invalid or past expiry dates', () => {
  assert.equal(validateResaleRights({ ...base, rightsExpiresAt: '2026-12-01' }, now).ok, false);
  assert.equal(validateResaleRights({ ...base, rightsExpiresAt: '2027-02-30' }, now).ok, false);
  assert.equal(validateResaleRights({ ...base, rightsExpiresAt: '2027-06-30' }, now).rights.rightsExpiresAt, '2027-06-30T23:59:59.000Z');
});

test('no-modification licenses force a modernization review item', () => {
  assert.equal(modificationReviewItem(true), null);
  assert.equal(modificationReviewItem(false).code, 'license_no_modification');
});

test('server enforces declared rights on claim, approval, import, storefront and purchase', () => {
  const server = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  assert.match(server, /required:\['evidenceUrl','attestation',\.\.\.resaleRightsRequired\]/);
  assert.match(server, /has no declared resale permission/);
  assert.match(server, /modificationReviewItem\(rightsClaim\.modification_allowed\)/);
  const expiryFilters = server.match(/l\.rights_expires_at IS NULL OR l\.rights_expires_at>now\(\)/g) || [];
  assert.ok(expiryFilters.length >= 5, 'storefront list, popular, detail, purchase and buyer tools filter expired rights');
  const migration = readFileSync(new URL('../sql/migrations/068_catalog_resale_rights.sql', import.meta.url), 'utf8');
  assert.match(migration, /commercial_resale_allowed boolean/);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS resale_rights jsonb/);
});
