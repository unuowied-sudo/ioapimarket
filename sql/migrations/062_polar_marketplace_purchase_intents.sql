-- Durable, idempotent Polar checkout intents for paid marketplace subscriptions.
-- Verification deliberately stops at manual review: no entitlement or ledger posting is created here.
CREATE TABLE IF NOT EXISTS marketplace_polar_purchase_intents (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 customer_id uuid NOT NULL REFERENCES marketplace_customers(id),
 listing_id uuid NOT NULL REFERENCES api_listings(id),
 plan_id uuid NULL REFERENCES api_listing_plans(id),
 idempotency_key text NOT NULL,
 request_hash text NOT NULL CHECK(request_hash ~ '^[0-9a-f]{64}$'),
 pricing_snapshot jsonb NOT NULL CHECK(jsonb_typeof(pricing_snapshot)='object'),
 amount_minor bigint NOT NULL CHECK(amount_minor BETWEEN 1000 AND 99999999),
 currency text NOT NULL CHECK(currency='USD'),
 billing_interval text NOT NULL CHECK(billing_interval IN ('month','year')),
 provider_checkout_id uuid NULL,
 checkout_url text NULL,
 polar_order_id uuid NULL,
 status text NOT NULL DEFAULT 'pending'
  CHECK(status IN ('pending','manual_review','manual_review_verified','failed','expired')),
 expires_at timestamptz NOT NULL DEFAULT (now()+interval '30 minutes'),
 polar_order_verified_at timestamptz NULL,
 metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(metadata)='object'),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(customer_id,idempotency_key),
 UNIQUE(provider_checkout_id),
 UNIQUE(polar_order_id),
 CHECK((provider_checkout_id IS NULL)=(checkout_url IS NULL))
);
CREATE INDEX IF NOT EXISTS marketplace_polar_purchase_intents_customer_created_idx
 ON marketplace_polar_purchase_intents(customer_id,created_at DESC);
CREATE INDEX IF NOT EXISTS marketplace_polar_purchase_intents_review_idx
 ON marketplace_polar_purchase_intents(status,created_at)
 WHERE status IN ('manual_review','manual_review_verified');
COMMENT ON TABLE marketplace_polar_purchase_intents IS
 'Polar hosted checkout for paid USD marketplace subscriptions. Verified payments remain manual_review until refund/dispute and balanced ledger settlement workflows are approved.';
