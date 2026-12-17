// Resale and repackaging rights a Seller declares when claiming a catalog API.
// The Seller enters these themselves; the platform only records and enforces them.
export const SELLER_RESALE_TERMS_VERSION = 'seller-resale-v1';
export const RIGHTS_BASES = ['owner', 'licensed', 'reseller_agreement'];

export const resaleRightsSchema = {
  rightsBasis: { type: 'string', enum: RIGHTS_BASES },
  licenseProofUrl: { type: 'string', format: 'uri', maxLength: 2048 },
  commercialResaleAllowed: { type: 'boolean' },
  modificationAllowed: { type: 'boolean' },
  attributionRequired: { type: 'boolean' },
  attributionText: { type: 'string', maxLength: 300 },
  rightsExpiresAt: { type: 'string', format: 'date' },
  sellerTermsAccepted: { type: 'boolean' }
};
export const resaleRightsRequired = ['rightsBasis', 'commercialResaleAllowed', 'modificationAllowed', 'attributionRequired', 'sellerTermsAccepted'];

function httpsUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.toString() : null;
  } catch { return null; }
}

/** Validate a Seller's declared rights. Returns { ok:true, rights } or { ok:false, error }. */
export function validateResaleRights(body = {}, now = new Date()) {
  if (body.sellerTermsAccepted !== true) return { ok: false, error: 'Accept the Seller resale terms: you are responsible for holding the rights to sell this API.' };
  if (!RIGHTS_BASES.includes(body.rightsBasis)) return { ok: false, error: 'Choose how you hold the rights: owner, licensed, or reseller agreement.' };
  if (body.commercialResaleAllowed !== true) return { ok: false, error: 'This API can only be sold when its license or permission allows commercial resale.' };
  if (typeof body.modificationAllowed !== 'boolean' || typeof body.attributionRequired !== 'boolean') return { ok: false, error: 'State whether modification is allowed and whether attribution is required.' };
  let licenseProofUrl = null;
  if (body.licenseProofUrl !== undefined && body.licenseProofUrl !== null && body.licenseProofUrl !== '') {
    licenseProofUrl = httpsUrl(body.licenseProofUrl);
    if (!licenseProofUrl) return { ok: false, error: 'License or permission proof must be an HTTPS URL.' };
  }
  if (body.rightsBasis !== 'owner' && !licenseProofUrl) return { ok: false, error: 'A link to the written license or permission is required when you are not the API owner.' };
  const attributionText = typeof body.attributionText === 'string' ? body.attributionText.trim() : '';
  if (body.attributionRequired && (attributionText.length < 3 || attributionText.length > 300)) return { ok: false, error: 'Enter the attribution text the license requires (3-300 characters).' };
  let rightsExpiresAt = null;
  if (body.rightsExpiresAt) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(body.rightsExpiresAt)) return { ok: false, error: 'Rights expiry must be a date (YYYY-MM-DD).' };
    const date = new Date(body.rightsExpiresAt + 'T23:59:59Z');
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== body.rightsExpiresAt) return { ok: false, error: 'Rights expiry must be a valid date.' };
    if (date <= now) return { ok: false, error: 'Rights expiry must be in the future.' };
    rightsExpiresAt = date.toISOString();
  }
  return {
    ok: true,
    rights: {
      rightsBasis: body.rightsBasis,
      licenseProofUrl,
      commercialResaleAllowed: true,
      modificationAllowed: body.modificationAllowed,
      attributionRequired: body.attributionRequired,
      attributionText: body.attributionRequired ? attributionText : null,
      rightsExpiresAt,
      termsVersion: SELLER_RESALE_TERMS_VERSION
    }
  };
}

/** Review item added to the modernization record when the license forbids changing the API. */
export function modificationReviewItem(modificationAllowed) {
  return modificationAllowed === false
    ? { code: 'license_no_modification', severity: 'review', detail: 'The Seller declared that the license does not allow modification. Confirm the repackaged tools only wrap the API and do not change its behaviour or content before approval.' }
    : null;
}
