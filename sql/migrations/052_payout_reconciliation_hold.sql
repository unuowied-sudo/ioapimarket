-- A payout with an uncertain external transfer outcome must never become executable again automatically.
-- Keep its reserved ledger funds in payout_clearing while an independent reconciliation is pending.
ALTER TABLE marketplace_payout_requests
  DROP CONSTRAINT IF EXISTS marketplace_payout_requests_status_check;

ALTER TABLE marketplace_payout_requests
  ADD CONSTRAINT marketplace_payout_requests_status_check
  CHECK (status IN ('requested','approved','processing','reconciliation_hold','paid','failed','cancelled'));

CREATE INDEX IF NOT EXISTS marketplace_payout_reconciliation_hold_idx
  ON marketplace_payout_requests(requested_at)
  WHERE status='reconciliation_hold';
