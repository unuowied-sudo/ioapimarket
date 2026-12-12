-- Public storefront discovery and per-listing buyer reviews.
CREATE TABLE IF NOT EXISTS api_listing_reviews (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 listing_id uuid NOT NULL REFERENCES api_listings(id) ON DELETE CASCADE,
 reviewer_id uuid NOT NULL REFERENCES admin_users(id) ON DELETE RESTRICT,
 rating smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
 title text NOT NULL CHECK (length(trim(title)) BETWEEN 3 AND 120),
 body text NOT NULL CHECK (length(trim(body)) BETWEEN 10 AND 3000),
 status text NOT NULL DEFAULT 'published' CHECK (status IN ('published','hidden','flagged')),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(listing_id,reviewer_id)
);
CREATE INDEX IF NOT EXISTS api_listing_reviews_public_idx
 ON api_listing_reviews(listing_id,created_at DESC) WHERE status='published';

CREATE TABLE IF NOT EXISTS api_listing_usage_daily (
 listing_id uuid NOT NULL REFERENCES api_listings(id) ON DELETE CASCADE,
 usage_date date NOT NULL,
 successful_calls bigint NOT NULL DEFAULT 0 CHECK (successful_calls >= 0),
 failed_calls bigint NOT NULL DEFAULT 0 CHECK (failed_calls >= 0),
 unique_buyers bigint NOT NULL DEFAULT 0 CHECK (unique_buyers >= 0),
 revenue_minor bigint NOT NULL DEFAULT 0 CHECK (revenue_minor >= 0),
 currency text NOT NULL DEFAULT 'USD' CHECK (currency ~ '^[A-Z]{3}$'),
 PRIMARY KEY(listing_id,usage_date)
);
CREATE INDEX IF NOT EXISTS api_listing_usage_popular_idx ON api_listing_usage_daily(usage_date DESC,successful_calls DESC);
