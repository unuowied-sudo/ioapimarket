-- Record the independent chain of custody for payout reconciliation holds.
-- Historical holds intentionally retain NULL provenance and cannot be auto-released by the new workflow.
ALTER TABLE marketplace_payout_requests
  ADD COLUMN IF NOT EXISTS reconciliation_hold_created_by uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reconciliation_hold_created_at timestamptz,
  ADD COLUMN IF NOT EXISTS reconciliation_hold_previous_executor uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reconciliation_hold_evidence_reference text,
  ADD COLUMN IF NOT EXISTS reconciliation_hold_note text,
  ADD COLUMN IF NOT EXISTS reconciliation_resolved_by uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reconciliation_resolved_at timestamptz,
  ADD COLUMN IF NOT EXISTS reconciliation_outcome text,
  ADD COLUMN IF NOT EXISTS reconciliation_resolution_reference text,
  ADD COLUMN IF NOT EXISTS reconciliation_resolution_note text,
  ADD COLUMN IF NOT EXISTS reconciliation_provider_batch_reference text,
  ADD CONSTRAINT marketplace_payout_reconciliation_outcome_check
    CHECK(reconciliation_outcome IS NULL OR reconciliation_outcome IN ('not_sent','paid'));

CREATE INDEX IF NOT EXISTS marketplace_payout_reconciliation_provenance_idx
  ON marketplace_payout_requests(reconciliation_hold_created_at,requested_at)
  WHERE status='reconciliation_hold';
