-- Prevent one normalized external transfer reference from settling multiple payouts.
-- Scope uniqueness by provider, but across both Owner and Seller beneficiaries.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM marketplace_payout_requests
    WHERE payout_provider IS NOT NULL
      AND provider_reference IS NOT NULL
      AND length(regexp_replace(trim(provider_reference), '\\s+', '', 'g'))=0
  ) THEN
    RAISE EXCEPTION 'Blank payout provider references exist; reconcile them before applying migration 053';
  END IF;

  IF EXISTS (
    SELECT payout_provider,
           lower(regexp_replace(trim(provider_reference), '\\s+', '', 'g')) AS canonical_reference
    FROM marketplace_payout_requests
    WHERE payout_provider IS NOT NULL
      AND provider_reference IS NOT NULL
    GROUP BY payout_provider, lower(regexp_replace(trim(provider_reference), '\\s+', '', 'g'))
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Duplicate normalized payout provider references exist; reconcile them before applying migration 053';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS marketplace_payout_provider_reference_global_uq
  ON marketplace_payout_requests(
    payout_provider,
    lower(regexp_replace(trim(provider_reference), '\\s+', '', 'g'))
  )
  WHERE payout_provider IS NOT NULL
    AND provider_reference IS NOT NULL;
