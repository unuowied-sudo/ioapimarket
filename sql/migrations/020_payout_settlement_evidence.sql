-- Payout settlement evidence and four-eyes operator attribution.
ALTER TABLE marketplace_payout_requests
 ADD COLUMN IF NOT EXISTS settlement_evidence_reference text,
 ADD COLUMN IF NOT EXISTS settled_by uuid REFERENCES admin_users(id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS marketplace_payout_requests_settled_by_idx
 ON marketplace_payout_requests(settled_by,processed_at DESC) WHERE settled_by IS NOT NULL;
