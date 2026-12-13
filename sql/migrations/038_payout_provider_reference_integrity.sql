-- Persist the selected payout rail on the request and prevent PayPal reference reuse.
ALTER TABLE marketplace_payout_requests
  ADD COLUMN IF NOT EXISTS payout_provider text;

UPDATE marketplace_payout_requests p
SET payout_provider=d.provider
FROM marketplace_payout_destinations d
WHERE p.destination_id=d.id
  AND p.payout_provider IS NULL;

CREATE INDEX IF NOT EXISTS marketplace_payout_request_provider_idx
  ON marketplace_payout_requests(beneficiary_type,beneficiary_id,payout_provider,status,requested_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS marketplace_paypal_payout_reference_uq
  ON marketplace_payout_requests(provider_reference)
  WHERE payout_provider='paypal_business' AND provider_reference IS NOT NULL;
