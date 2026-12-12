-- Publisher Portal foundation: developer onboarding, API listings, pricing, review and payout destinations.
-- Payment collection and actual payout execution are deliberately separate integrations.
CREATE TABLE IF NOT EXISTS developer_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id uuid NOT NULL UNIQUE REFERENCES admin_users(id) ON DELETE RESTRICT,
  legal_name text NOT NULL CHECK (length(trim(legal_name)) BETWEEN 2 AND 200),
  display_name text NOT NULL CHECK (length(trim(display_name)) BETWEEN 2 AND 120),
  technical_email text NOT NULL,
  support_url text,
  documentation_url text,
  verification_status text NOT NULL DEFAULT 'unverified'
    CHECK (verification_status IN ('unverified','pending','verified','rejected','suspended')),
  verification_notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS developer_payout_methods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  developer_id uuid NOT NULL REFERENCES developer_profiles(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('paypal','wise','usdt_bep20','usdc_solana')),
  network text CHECK (network IN ('bep20','solana')),
  asset text CHECK (asset IN ('USDT','USDC')),
  -- Destination must be encrypted by the application using a managed key before insert.
  destination_ciphertext text NOT NULL,
  destination_fingerprint text NOT NULL,
  destination_label text,
  is_default boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','verified','disabled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (provider='paypal' AND network IS NULL AND asset IS NULL) OR
    (provider='wise' AND network IS NULL AND asset IS NULL) OR
    (provider='usdt_bep20' AND network='bep20' AND asset='USDT') OR
    (provider='usdc_solana' AND network='solana' AND asset='USDC')
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS developer_payout_default_idx
  ON developer_payout_methods(developer_id) WHERE is_default=true AND status <> 'disabled';

CREATE TABLE IF NOT EXISTS api_listings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  developer_id uuid NOT NULL REFERENCES developer_profiles(id) ON DELETE RESTRICT,
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 160),
  category text NOT NULL,
  description text NOT NULL CHECK (length(trim(description)) BETWEEN 20 AND 4000),
  use_cases jsonb NOT NULL DEFAULT '[]'::jsonb,
  icon_url text,
  base_url text NOT NULL,
  health_check_url text NOT NULL,
  openapi_document jsonb NOT NULL,
  skill_manifest text,
  upstream_auth_ref text NOT NULL,
  rate_limit_per_minute integer NOT NULL CHECK (rate_limit_per_minute BETWEEN 1 AND 100000),
  timeout_ms integer NOT NULL CHECK (timeout_ms BETWEEN 1000 AND 120000),
  privacy_declaration jsonb NOT NULL,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','submitted','reviewing','approved','rejected','suspended')),
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS api_listings_developer_status_idx ON api_listings(developer_id,status);
CREATE INDEX IF NOT EXISTS api_listings_public_idx ON api_listings(status,published_at DESC);

CREATE TABLE IF NOT EXISTS api_listing_pricing (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id uuid NOT NULL REFERENCES api_listings(id) ON DELETE CASCADE,
  model text NOT NULL CHECK (model IN ('freemium','subscription','pay_as_you_go')),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  unit_amount_minor bigint NOT NULL DEFAULT 0 CHECK (unit_amount_minor >= 0),
  billing_interval text CHECK (billing_interval IN ('month','year')),
  included_calls integer NOT NULL DEFAULT 0 CHECK (included_calls >= 0),
  price_per_call_minor bigint NOT NULL DEFAULT 0 CHECK (price_per_call_minor >= 0),
  free_calls integer NOT NULL DEFAULT 0 CHECK (free_calls >= 0),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((model='subscription' AND billing_interval IS NOT NULL) OR model <> 'subscription')
);
CREATE INDEX IF NOT EXISTS api_listing_pricing_active_idx ON api_listing_pricing(listing_id) WHERE is_active=true;

CREATE TABLE IF NOT EXISTS api_listing_examples (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id uuid NOT NULL REFERENCES api_listings(id) ON DELETE CASCADE,
  title text NOT NULL,
  input_payload jsonb NOT NULL,
  expected_output jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS api_listing_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id uuid NOT NULL REFERENCES api_listings(id) ON DELETE CASCADE,
  reviewer_id uuid REFERENCES admin_users(id),
  decision text NOT NULL CHECK (decision IN ('pass','conditional','fail')),
  checklist jsonb NOT NULL,
  findings jsonb NOT NULL DEFAULT '[]'::jsonb,
  evidence_url text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS api_listing_reviews_listing_idx ON api_listing_reviews(listing_id,created_at DESC);

-- Financial ledger records amounts in integer minor units. No direct balance edits.
CREATE TABLE IF NOT EXISTS marketplace_ledger_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id uuid REFERENCES api_listings(id) ON DELETE RESTRICT,
  developer_id uuid REFERENCES developer_profiles(id) ON DELETE RESTRICT,
  entry_type text NOT NULL CHECK (entry_type IN ('buyer_charge','platform_fee','developer_earning','refund','payout','payout_reversal','adjustment')),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  amount_minor bigint NOT NULL CHECK (amount_minor <> 0),
  external_reference text,
  idempotency_key text NOT NULL UNIQUE,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS marketplace_ledger_developer_idx ON marketplace_ledger_entries(developer_id,created_at DESC);

CREATE TABLE IF NOT EXISTS developer_payouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  developer_id uuid NOT NULL REFERENCES developer_profiles(id) ON DELETE RESTRICT,
  payout_method_id uuid NOT NULL REFERENCES developer_payout_methods(id) ON DELETE RESTRICT,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  status text NOT NULL DEFAULT 'requested'
    CHECK (status IN ('requested','approved','processing','paid','failed','cancelled')),
  external_reference text,
  idempotency_key text NOT NULL UNIQUE,
  requested_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz
);
CREATE INDEX IF NOT EXISTS developer_payouts_status_idx ON developer_payouts(status,requested_at);
