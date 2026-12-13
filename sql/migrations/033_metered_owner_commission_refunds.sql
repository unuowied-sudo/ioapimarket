-- Preserve the owner-payable account used by each metered call so failed-call refunds
-- can reverse the matching owner commission allocation exactly.
ALTER TABLE marketplace_call_refund_jobs
 ADD COLUMN IF NOT EXISTS owner_account_id uuid
 REFERENCES marketplace_billing_accounts(id) ON DELETE RESTRICT;
