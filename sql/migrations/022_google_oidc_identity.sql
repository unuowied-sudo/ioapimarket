-- Google identities are unique across buyer and seller roles to prevent cross-role reuse.
CREATE TABLE IF NOT EXISTS marketplace_auth_identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL CHECK (provider='google'),
  subject text NOT NULL CHECK (length(subject) BETWEEN 1 AND 255),
  account_type text NOT NULL CHECK (account_type IN ('buyer','seller')),
  buyer_customer_id uuid REFERENCES marketplace_customers(id) ON DELETE CASCADE,
  seller_user_id uuid REFERENCES admin_users(id) ON DELETE CASCADE,
  email text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_authenticated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT marketplace_auth_identity_owner_check CHECK (
    (account_type='buyer' AND buyer_customer_id IS NOT NULL AND seller_user_id IS NULL) OR
    (account_type='seller' AND seller_user_id IS NOT NULL AND buyer_customer_id IS NULL)
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS marketplace_auth_identity_subject_uq
  ON marketplace_auth_identities(provider,subject);
CREATE UNIQUE INDEX IF NOT EXISTS marketplace_auth_identity_buyer_uq
  ON marketplace_auth_identities(buyer_customer_id) WHERE buyer_customer_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS marketplace_auth_identity_seller_uq
  ON marketplace_auth_identities(seller_user_id) WHERE seller_user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS marketplace_oauth_transactions (
  state_hash text PRIMARY KEY,
  account_type text NOT NULL CHECK (account_type IN ('buyer','seller')),
  nonce text NOT NULL,
  code_verifier text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  CHECK (expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS marketplace_oauth_transactions_expiry_idx
  ON marketplace_oauth_transactions(expires_at);
