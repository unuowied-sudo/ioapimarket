-- Customer reviews, verified-purchase entitlements and trusted gateway metering.
-- Keep these separate from api_listing_reviews, which is the internal security-review record.
CREATE TABLE IF NOT EXISTS marketplace_customers (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 email text NOT NULL UNIQUE,
 password_hash text NOT NULL,
 display_name text NOT NULL CHECK(length(trim(display_name)) BETWEEN 2 AND 80),
 is_active boolean NOT NULL DEFAULT true,
 email_verified_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS marketplace_customer_sessions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 customer_id uuid NOT NULL REFERENCES marketplace_customers(id) ON DELETE CASCADE,
 token_hash text NOT NULL UNIQUE,
 expires_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS marketplace_customer_sessions_expiry_idx ON marketplace_customer_sessions(expires_at);

CREATE TABLE IF NOT EXISTS marketplace_orders (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 customer_id uuid NOT NULL REFERENCES marketplace_customers(id) ON DELETE RESTRICT,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid','failed','refunded','cancelled')),
 currency text NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
 total_minor bigint NOT NULL CHECK(total_minor >= 0),
 provider text NOT NULL,
 provider_reference text,
 paid_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(provider,provider_reference)
);
CREATE TABLE IF NOT EXISTS marketplace_order_items (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 order_id uuid NOT NULL REFERENCES marketplace_orders(id) ON DELETE CASCADE,
 listing_id uuid NOT NULL REFERENCES api_listings(id) ON DELETE RESTRICT,
 quantity integer NOT NULL DEFAULT 1 CHECK(quantity > 0),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(order_id,listing_id)
);
CREATE TABLE IF NOT EXISTS api_purchase_entitlements (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 customer_id uuid NOT NULL REFERENCES marketplace_customers(id) ON DELETE RESTRICT,
 listing_id uuid NOT NULL REFERENCES api_listings(id) ON DELETE RESTRICT,
 order_item_id uuid NOT NULL UNIQUE REFERENCES marketplace_order_items(id) ON DELETE RESTRICT,
 status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','revoked','refunded')),
 granted_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(customer_id,listing_id,order_item_id)
);
CREATE INDEX IF NOT EXISTS api_purchase_entitlements_customer_listing_idx
 ON api_purchase_entitlements(customer_id,listing_id,status);

CREATE TABLE IF NOT EXISTS api_customer_reviews (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 listing_id uuid NOT NULL REFERENCES api_listings(id) ON DELETE CASCADE,
 customer_id uuid NOT NULL REFERENCES marketplace_customers(id) ON DELETE RESTRICT,
 entitlement_id uuid NOT NULL REFERENCES api_purchase_entitlements(id) ON DELETE RESTRICT,
 rating smallint NOT NULL CHECK(rating BETWEEN 1 AND 5),
 title text NOT NULL CHECK(length(trim(title)) BETWEEN 3 AND 120),
 body text NOT NULL CHECK(length(trim(body)) BETWEEN 10 AND 3000),
 status text NOT NULL DEFAULT 'published' CHECK(status IN ('published','hidden','flagged')),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(listing_id,customer_id)
);
CREATE INDEX IF NOT EXISTS api_customer_reviews_public_idx
 ON api_customer_reviews(listing_id,created_at DESC) WHERE status='published';

CREATE TABLE IF NOT EXISTS api_usage_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 event_id text NOT NULL UNIQUE,
 listing_id uuid NOT NULL REFERENCES api_listings(id) ON DELETE RESTRICT,
 outcome text NOT NULL CHECK(outcome IN ('success','failure')),
 buyer_fingerprint text NOT NULL,
 occurred_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS api_usage_events_listing_time_idx ON api_usage_events(listing_id,occurred_at DESC);
CREATE TABLE IF NOT EXISTS api_listing_usage_daily (
 listing_id uuid NOT NULL REFERENCES api_listings(id) ON DELETE CASCADE,
 usage_date date NOT NULL,
 successful_calls bigint NOT NULL DEFAULT 0 CHECK(successful_calls >= 0),
 failed_calls bigint NOT NULL DEFAULT 0 CHECK(failed_calls >= 0),
 unique_buyers bigint NOT NULL DEFAULT 0 CHECK(unique_buyers >= 0),
 revenue_minor bigint NOT NULL DEFAULT 0 CHECK(revenue_minor >= 0),
 currency text NOT NULL DEFAULT 'USD' CHECK(currency ~ '^[A-Z]{3}$'),
 PRIMARY KEY(listing_id,usage_date)
);
CREATE TABLE IF NOT EXISTS api_usage_daily_buyers (
 listing_id uuid NOT NULL,
 usage_date date NOT NULL,
 buyer_fingerprint text NOT NULL,
 PRIMARY KEY(listing_id,usage_date,buyer_fingerprint),
 FOREIGN KEY(listing_id,usage_date) REFERENCES api_listing_usage_daily(listing_id,usage_date) ON DELETE CASCADE
);
