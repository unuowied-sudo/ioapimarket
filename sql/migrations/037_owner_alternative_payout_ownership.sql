-- Ownership proof and independent verification for alternative owner payout destinations.
ALTER TABLE marketplace_payout_destinations
  ADD COLUMN IF NOT EXISTS ownership_proof_method text,
  ADD COLUMN IF NOT EXISTS ownership_proof_reference text,
  ADD COLUMN IF NOT EXISTS ownership_proof_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS ownership_verified_by uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS ownership_challenge_hash text,
  ADD COLUMN IF NOT EXISTS ownership_challenge_expires_at timestamptz;

ALTER TABLE marketplace_payout_destinations
  ADD CONSTRAINT marketplace_payout_destination_ownership_proof_check CHECK (
    destination_kind='bank'
    OR status<>'verified'
    OR (
      ownership_proof_verified_at IS NOT NULL
      AND ownership_proof_method IS NOT NULL
      AND (
        (destination_kind='paypal' AND ownership_proof_method='manual_paypal_review' AND ownership_proof_reference IS NOT NULL)
        OR (destination_kind='crypto' AND ownership_proof_method='wallet_signature')
      )
    )
  );

CREATE INDEX IF NOT EXISTS marketplace_payout_destination_ownership_review_idx
  ON marketplace_payout_destinations(status,destination_kind,created_at)
  WHERE beneficiary_type='owner' AND destination_kind IN ('paypal','crypto');

CREATE INDEX IF NOT EXISTS marketplace_owner_usd_payout_request_idx
  ON marketplace_payout_requests(beneficiary_id,currency,status,requested_at DESC)
  WHERE beneficiary_type='owner' AND currency='USD';
