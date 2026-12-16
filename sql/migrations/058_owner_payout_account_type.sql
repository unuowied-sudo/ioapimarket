-- Explicitly distinguish Owner payout destination account ownership type.
-- This is Owner-only metadata; Seller destination handling remains unchanged.
ALTER TABLE marketplace_payout_destinations
  ADD COLUMN IF NOT EXISTS owner_account_type text;

-- Fail closed for an unrecognised legacy Owner provider. Never silently classify it.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM marketplace_payout_destinations
    WHERE beneficiary_type='owner'
      AND owner_account_type IS NULL
      AND provider NOT IN (
        'paypal_business','bank_transfer','wise_business',
        'payoneer_business','usdt_trc20','usdt_bep20','usdc_solana'
      )
  ) THEN
    RAISE EXCEPTION 'Unknown Owner payout provider exists; classify it explicitly before applying migration 058';
  END IF;
END $$;

UPDATE marketplace_payout_destinations
SET owner_account_type = CASE
  WHEN provider IN ('paypal_business','bank_transfer','wise_business') THEN 'business'
  WHEN provider IN ('payoneer_business','usdt_trc20','usdt_bep20','usdc_solana') THEN 'personal'
END
WHERE beneficiary_type='owner' AND owner_account_type IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname='marketplace_owner_payout_account_type_check'
      AND conrelid='marketplace_payout_destinations'::regclass
  ) THEN
    ALTER TABLE marketplace_payout_destinations
      ADD CONSTRAINT marketplace_owner_payout_account_type_check
      CHECK (
        (beneficiary_type='owner' AND owner_account_type IN ('personal','business'))
        OR
        (beneficiary_type<>'owner' AND owner_account_type IS NULL)
      );
  END IF;
END $$;
