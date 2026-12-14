-- Prevent the same external transfer reference from settling more than one payout.
-- Scope uniqueness by provider because references are provider-specific; include both Owner and Seller.
DO $$
BEGIN
  IF EXISTS (
    SELECT payout_provider, provider_reference
    FROM marketplace_payout_requests
    WHERE payout_provider IS NOT NULL
      AND provider_reference IS NOT NULL
    GROUP BY payout_provider, provider_reference
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Duplicate payout provider references exist; reconcile them before applying migration 052';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS marketplace_payout_provider_reference_global_uq
  ON marketplace_payout_requests(payout_provider, provider_reference)
  WHERE payout_provider IS NOT NULL
    AND provider_reference IS NOT NULL;
