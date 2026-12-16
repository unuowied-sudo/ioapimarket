-- Record the explicit provider/network fee disclosure each USD PayPal, Payoneer and crypto payout
-- request was confirmed under. The platform applies no flat payout deduction; provider and network
-- fees are disclosed, not quoted, and the requester must acknowledge them before the request is created.
ALTER TABLE marketplace_payout_requests
  ADD COLUMN IF NOT EXISTS provider_fee_disclosure_version text,
  ADD COLUMN IF NOT EXISTS provider_fee_acknowledged_at timestamptz;
ALTER TABLE marketplace_payout_requests
  DROP CONSTRAINT IF EXISTS marketplace_payout_requests_fee_ack_pair_check;
ALTER TABLE marketplace_payout_requests
  ADD CONSTRAINT marketplace_payout_requests_fee_ack_pair_check
  CHECK ((provider_fee_disclosure_version IS NULL) = (provider_fee_acknowledged_at IS NULL));
