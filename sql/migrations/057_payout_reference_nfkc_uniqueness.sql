-- Harden global payout-reference uniqueness against Unicode compatibility variants.
-- Application writes already use NFKC normalization; this index makes the invariant
-- hold even for historical rows or future privileged SQL paths that bypass the app.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM marketplace_payout_requests
    WHERE payout_provider IS NOT NULL
      AND provider_reference IS NOT NULL
      AND length(regexp_replace(normalize(trim(provider_reference), NFKC), '\\s+', '', 'g'))=0
  ) THEN
    RAISE EXCEPTION 'Blank canonical payout provider references exist; reconcile them before applying migration 057';
  END IF;

  IF EXISTS (
    SELECT payout_provider,
           lower(regexp_replace(normalize(trim(provider_reference), NFKC), '\\s+', '', 'g')) AS canonical_reference
    FROM marketplace_payout_requests
    WHERE payout_provider IS NOT NULL
      AND provider_reference IS NOT NULL
    GROUP BY payout_provider, lower(regexp_replace(normalize(trim(provider_reference), NFKC), '\\s+', '', 'g'))
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Unicode-equivalent payout provider references already exist; reconcile them before applying migration 057';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS marketplace_payout_provider_reference_nfkc_uq
  ON marketplace_payout_requests(
    payout_provider,
    lower(regexp_replace(normalize(trim(provider_reference), NFKC), '\\s+', '', 'g'))
  )
  WHERE payout_provider IS NOT NULL
    AND provider_reference IS NOT NULL;
