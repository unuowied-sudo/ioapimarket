-- Durable admin disposition for signed provider refund/dispute events that cannot be linked to a wallet intent.
CREATE TABLE IF NOT EXISTS marketplace_wallet_payment_exception_reviews (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 provider text NOT NULL CHECK(provider IN ('lemon_squeezy')),
 external_event_id text NOT NULL,
 event_type text NOT NULL CHECK(event_type IN ('order_refunded','subscription_payment_refunded','dispute_created','dispute_resolved')),
 resolution_reference text NOT NULL CHECK(length(trim(resolution_reference))>=3),
 resolution_note text NOT NULL CHECK(length(trim(resolution_note))>=8),
 resolved_by uuid NOT NULL REFERENCES admin_users(id) ON DELETE RESTRICT,
 resolved_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT marketplace_wallet_payment_exception_reviews_provider_event_unique UNIQUE(provider,external_event_id)
);
COMMENT ON TABLE marketplace_wallet_payment_exception_reviews IS
 'Audited admin dispositions for signed Lemon Squeezy refund/dispute webhooks that could not be safely linked to an internal Buyer wallet intent.';

CREATE OR REPLACE FUNCTION reject_marketplace_wallet_payment_exception_review_mutation() RETURNS trigger AS $$
BEGIN
 RAISE EXCEPTION 'Wallet payment exception review records are immutable';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS reject_marketplace_wallet_payment_exception_review_mutation ON marketplace_wallet_payment_exception_reviews;
CREATE TRIGGER reject_marketplace_wallet_payment_exception_review_mutation
 BEFORE UPDATE OR DELETE ON marketplace_wallet_payment_exception_reviews
 FOR EACH ROW EXECUTE FUNCTION reject_marketplace_wallet_payment_exception_review_mutation();
