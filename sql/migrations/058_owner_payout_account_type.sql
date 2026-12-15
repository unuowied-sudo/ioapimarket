-- Explicitly distinguish Owner payout destination account ownership type.
-- This is Owner-only metadata; Seller destination handling remains unchanged.
ALTER TABLE marketplace_payout_destinations
  ADD COLUMN IF NOT EXISTS owner_account_type text;

UPDATE marketplace_payout_destinations
SET owner_account_type = CASE
  WHEN provider='paypal_business' THEN 'business'
  WHEN provider='bank_transfer' THEN 'business'
  WHEN provider IN ('payoneer_business','usdt_trc20','usdt_bep20','usdc_solana') THEN 'personal'
  ELSE 'personal'
END
WHERE beneficiary_type='owner' AND owner_account_type IS NULL;

ALTER TABLE marketplace_payout_destinations
  ADD CONSTRAINT marketplace_owner_payout_account_type_check
  CHECK (
    (beneficiary_type='owner' AND owner_account_type IN ('personal','business'))
    OR
    (beneficiary_type<>'owner' AND owner_account_type IS NULL)
  );
