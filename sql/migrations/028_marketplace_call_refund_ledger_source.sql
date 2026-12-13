-- Allow the durable failed-call refund worker to record its own balanced ledger source.
-- Keep the original source values and add the worker's dedicated source.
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
    'marketplace_call_refund'
  ));
