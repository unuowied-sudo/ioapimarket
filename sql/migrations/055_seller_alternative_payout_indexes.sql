-- Add seller-side indexes for the alternative payout rails now supported by the publisher portal.
-- These are additive; ownership and payout status remain governed by the existing constraints.
CREATE INDEX IF NOT EXISTS marketplace_seller_payout_destination_ownership_review_idx
  ON marketplace_payout_destinations(status,destination_kind,created_at)
  WHERE beneficiary_type='developer' AND destination_kind IN ('paypal','crypto');

CREATE INDEX IF NOT EXISTS marketplace_seller_usd_payout_request_idx
  ON marketplace_payout_requests(beneficiary_id,currency,status,requested_at DESC)
  WHERE beneficiary_type='developer' AND currency='USD';
