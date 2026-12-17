-- Automatic Seller payouts from the server hot wallet.
-- The signed transaction id is stored before broadcasting, so a retry re-verifies that same
-- transaction instead of sending a second one. auto_send_nonce records the BEP20 nonce for audits.
ALTER TABLE marketplace_payout_requests
  ADD COLUMN IF NOT EXISTS auto_send_tx_hash text,
  ADD COLUMN IF NOT EXISTS auto_send_nonce bigint,
  ADD COLUMN IF NOT EXISTS auto_send_started_at timestamptz,
  ADD COLUMN IF NOT EXISTS auto_send_by uuid;

CREATE UNIQUE INDEX IF NOT EXISTS marketplace_payout_requests_auto_send_tx_hash_key
  ON marketplace_payout_requests (auto_send_tx_hash) WHERE auto_send_tx_hash IS NOT NULL;
