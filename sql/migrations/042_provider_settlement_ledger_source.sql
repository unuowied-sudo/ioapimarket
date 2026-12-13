-- Give provider settlement recognition its own auditable ledger source.
ALTER TABLE marketplace_ledger_transactions
 DROP CONSTRAINT IF EXISTS marketplace_ledger_transactions_source_check;

ALTER TABLE marketplace_ledger_transactions
 ADD CONSTRAINT marketplace_ledger_transactions_source_check
 CHECK (source IN (
  'wallet_topup',
  'api_usage',
  'marketplace_purchase',
  'refund',
  'owner_payout',
  'seller_payout',
  'manual_adjustment',
  'marketplace_call_usage',
  'marketplace_call_refund',
  'provider_settlement'
 ));
