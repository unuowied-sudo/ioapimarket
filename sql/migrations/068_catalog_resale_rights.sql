-- Resale and repackaging rights declared by the Seller when claiming a catalog API.
-- Sellers enter these; the platform records the written proof and enforces the scope.
ALTER TABLE marketplace_api_catalog_claims
  ADD COLUMN IF NOT EXISTS rights_basis text CHECK (rights_basis IS NULL OR rights_basis IN ('owner','licensed','reseller_agreement')),
  ADD COLUMN IF NOT EXISTS license_proof_url text CHECK (license_proof_url IS NULL OR license_proof_url LIKE 'https://%'),
  ADD COLUMN IF NOT EXISTS commercial_resale_allowed boolean,
  ADD COLUMN IF NOT EXISTS modification_allowed boolean,
  ADD COLUMN IF NOT EXISTS attribution_required boolean,
  ADD COLUMN IF NOT EXISTS attribution_text text CHECK (attribution_text IS NULL OR length(trim(attribution_text)) BETWEEN 3 AND 300),
  ADD COLUMN IF NOT EXISTS rights_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS seller_terms_version text,
  ADD COLUMN IF NOT EXISTS seller_terms_accepted_at timestamptz;

ALTER TABLE api_listings
  ADD COLUMN IF NOT EXISTS resale_rights jsonb,
  ADD COLUMN IF NOT EXISTS attribution_text text,
  ADD COLUMN IF NOT EXISTS rights_expires_at timestamptz;

-- Claims approved before rights were declared and not yet imported cannot be imported any more.
-- Withdraw them and reopen the catalog entry so the Seller can claim again with the license scope.
WITH legacy AS (
  UPDATE marketplace_api_catalog_claims c
     SET status='withdrawn', review_note=COALESCE(c.review_note||' ','')||'[Withdrawn: claim again and declare resale rights]'
   WHERE c.status='approved' AND c.seller_terms_version IS NULL
     AND EXISTS (SELECT 1 FROM marketplace_api_catalog_entries e WHERE e.id=c.catalog_entry_id AND e.status='claimed' AND e.linked_listing_id IS NULL)
  RETURNING c.catalog_entry_id
)
UPDATE marketplace_api_catalog_entries e SET status='discovered', updated_at=now()
 WHERE e.id IN (SELECT catalog_entry_id FROM legacy);
