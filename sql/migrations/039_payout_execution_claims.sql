-- Single-executor claim for manually executed owner and seller payouts.
ALTER TABLE marketplace_payout_requests
  ADD COLUMN IF NOT EXISTS execution_claimed_by uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS execution_claimed_at timestamptz;

CREATE INDEX IF NOT EXISTS marketplace_payout_execution_claim_idx
  ON marketplace_payout_requests(status,execution_claimed_by,execution_claimed_at)
  WHERE status='processing';
