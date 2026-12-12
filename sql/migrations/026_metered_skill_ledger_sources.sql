-- Permit explicit double-entry ledger sources for metered Skill calls and refunds.
ALTER TABLE marketplace_ledger_transactions
 DROP CONSTRAINT IF EXISTS marketplace_ledger_transactions_source_check;
ALTER TABLE marketplace_ledger_transactions
 ADD CONSTRAINT marketplace_ledger_transactions_source_check
 CHECK(source IN ('wallet_topup','api_usage','marketplace_purchase','marketplace_call_usage','marketplace_call_refund','refund','owner_payout','seller_payout','manual_adjustment'));
