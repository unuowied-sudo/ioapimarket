-- Double-entry billing, buyer wallet top-ups and owner/seller payout requests.
CREATE TABLE IF NOT EXISTS marketplace_billing_accounts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 account_type text NOT NULL CHECK(account_type IN ('buyer_wallet','seller_payable','owner_payable','platform_revenue','psp_clearing','payout_clearing')),
 owner_ref uuid,
 currency text NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
 normal_balance text NOT NULL CHECK(normal_balance IN ('debit','credit')),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS marketplace_billing_account_owner_uq
 ON marketplace_billing_accounts(account_type,owner_ref,currency) WHERE owner_ref IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS marketplace_billing_account_global_uq
 ON marketplace_billing_accounts(account_type,currency) WHERE owner_ref IS NULL;

CREATE TABLE IF NOT EXISTS marketplace_ledger_transactions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 idempotency_key text NOT NULL UNIQUE,
 source text NOT NULL CHECK(source IN ('wallet_topup','api_usage','marketplace_purchase','refund','owner_payout','seller_payout','manual_adjustment')),
 external_reference text,
 description text NOT NULL,
 metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
 status text NOT NULL DEFAULT 'posted' CHECK(status IN ('posted','reversed')),
 created_by uuid REFERENCES admin_users(id),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS marketplace_ledger_postings (
 id bigserial PRIMARY KEY,
 transaction_id uuid NOT NULL REFERENCES marketplace_ledger_transactions(id) ON DELETE RESTRICT,
 account_id uuid NOT NULL REFERENCES marketplace_billing_accounts(id) ON DELETE RESTRICT,
 debit_minor numeric(20,0) NOT NULL DEFAULT 0 CHECK(debit_minor>=0),
 credit_minor numeric(20,0) NOT NULL DEFAULT 0 CHECK(credit_minor>=0),
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK ((debit_minor>0 AND credit_minor=0) OR (credit_minor>0 AND debit_minor=0))
);
CREATE INDEX IF NOT EXISTS marketplace_ledger_postings_account_idx ON marketplace_ledger_postings(account_id,created_at DESC);
CREATE INDEX IF NOT EXISTS marketplace_ledger_postings_tx_idx ON marketplace_ledger_postings(transaction_id);

CREATE OR REPLACE FUNCTION ensure_marketplace_ledger_balanced() RETURNS trigger AS $$
DECLARE tx uuid; deb numeric(20,0); cred numeric(20,0);
BEGIN
 tx := COALESCE(NEW.transaction_id,OLD.transaction_id);
 SELECT COALESCE(sum(debit_minor),0),COALESCE(sum(credit_minor),0) INTO deb,cred
 FROM marketplace_ledger_postings WHERE transaction_id=tx;
 IF deb<>cred THEN RAISE EXCEPTION 'Unbalanced marketplace ledger transaction %: debit %, credit %',tx,deb,cred; END IF;
 RETURN NULL;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS marketplace_ledger_balanced_trigger ON marketplace_ledger_postings;
CREATE CONSTRAINT TRIGGER marketplace_ledger_balanced_trigger
AFTER INSERT OR UPDATE OR DELETE ON marketplace_ledger_postings
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ensure_marketplace_ledger_balanced();

CREATE TABLE IF NOT EXISTS marketplace_payment_intents (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 customer_id uuid NOT NULL REFERENCES marketplace_customers(id) ON DELETE RESTRICT,
 provider text NOT NULL CHECK(provider IN ('xendit')),
 provider_reference text NOT NULL UNIQUE,
 amount_minor bigint NOT NULL CHECK(amount_minor>=10000),
 currency text NOT NULL CHECK(currency='IDR'),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid','expired','failed','refunded')),
 checkout_url text NOT NULL,
 expires_at timestamptz,
 paid_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS marketplace_payment_intents_customer_idx ON marketplace_payment_intents(customer_id,created_at DESC);
CREATE TABLE IF NOT EXISTS marketplace_payment_webhook_events (
 id bigserial PRIMARY KEY,
 provider text NOT NULL,
 provider_event_id text NOT NULL,
 payload_hash text NOT NULL,
 received_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(provider,provider_event_id)
);

CREATE TABLE IF NOT EXISTS marketplace_payout_destinations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 beneficiary_type text NOT NULL CHECK(beneficiary_type IN ('owner','developer')),
 beneficiary_id uuid NOT NULL,
 provider text NOT NULL CHECK(provider IN ('bank_transfer','wise_business')),
 bank_code text NOT NULL CHECK(bank_code ~ '^[A-Z0-9_-]{2,32}$'),
 account_name text NOT NULL CHECK(length(trim(account_name)) BETWEEN 2 AND 160),
 account_last4 char(4) NOT NULL CHECK(account_last4 ~ '^[0-9]{4}$'),
 account_number_ciphertext text NOT NULL,
 account_fingerprint text NOT NULL,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','verified','disabled')),
 is_default boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS marketplace_payout_destination_fingerprint_uq ON marketplace_payout_destinations(beneficiary_type,beneficiary_id,account_fingerprint);
CREATE UNIQUE INDEX IF NOT EXISTS marketplace_payout_destination_default_uq
 ON marketplace_payout_destinations(beneficiary_type,beneficiary_id) WHERE is_default=true AND status='verified';
CREATE TABLE IF NOT EXISTS marketplace_payout_requests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 beneficiary_type text NOT NULL CHECK(beneficiary_type IN ('owner','developer')),
 beneficiary_id uuid NOT NULL,
 destination_id uuid NOT NULL REFERENCES marketplace_payout_destinations(id) ON DELETE RESTRICT,
 amount_minor bigint NOT NULL CHECK(amount_minor>=10000),
 currency text NOT NULL CHECK(currency='IDR'),
 status text NOT NULL DEFAULT 'requested' CHECK(status IN ('requested','approved','processing','paid','failed','cancelled')),
 idempotency_key text NOT NULL UNIQUE,
 provider_reference text UNIQUE,
 failure_code text,
 requested_at timestamptz NOT NULL DEFAULT now(),
 processed_at timestamptz,
 reviewed_by uuid REFERENCES admin_users(id),
 review_note text
);
CREATE INDEX IF NOT EXISTS marketplace_payout_requests_beneficiary_idx ON marketplace_payout_requests(beneficiary_type,beneficiary_id,requested_at DESC);
CREATE TABLE IF NOT EXISTS marketplace_owner_profiles (
 owner_user_id uuid PRIMARY KEY REFERENCES admin_users(id) ON DELETE RESTRICT,
 legal_name text NOT NULL CHECK(length(trim(legal_name)) BETWEEN 2 AND 200),
 email text NOT NULL,
 payout_kyc_status text NOT NULL DEFAULT 'pending' CHECK(payout_kyc_status IN ('pending','verified','rejected')),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
),
 account_number_ciphertext text NOT NULL,
 account_fingerprint text NOT NULL,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','verified','disabled')),
 is_default boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS marketplace_payout_destination_default_uq
 ON marketplace_payout_destinations(beneficiary_type,beneficiary_id) WHERE is_default=true AND status='verified';
CREATE TABLE IF NOT EXISTS marketplace_payout_requests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 beneficiary_type text NOT NULL CHECK(beneficiary_type IN ('owner','developer')),
 beneficiary_id uuid NOT NULL,
 destination_id uuid NOT NULL REFERENCES marketplace_payout_destinations(id) ON DELETE RESTRICT,
 amount_minor bigint NOT NULL CHECK(amount_minor>=10000),
 currency text NOT NULL CHECK(currency='IDR'),
 status text NOT NULL DEFAULT 'requested' CHECK(status IN ('requested','approved','processing','paid','failed','cancelled')),
 idempotency_key text NOT NULL UNIQUE,
 provider_reference text UNIQUE,
 failure_code text,
 requested_at timestamptz NOT NULL DEFAULT now(),
 processed_at timestamptz,
 reviewed_by uuid REFERENCES admin_users(id),
 review_note text
);
CREATE INDEX IF NOT EXISTS marketplace_payout_requests_beneficiary_idx ON marketplace_payout_requests(beneficiary_type,beneficiary_id,requested_at DESC);
CREATE TABLE IF NOT EXISTS marketplace_owner_profiles (
 owner_user_id uuid PRIMARY KEY REFERENCES admin_users(id) ON DELETE RESTRICT,
 legal_name text NOT NULL CHECK(length(trim(legal_name)) BETWEEN 2 AND 200),
 email text NOT NULL,
 payout_kyc_status text NOT NULL DEFAULT 'pending' CHECK(payout_kyc_status IN ('pending','verified','rejected')),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
),
 account_number_ciphertext text NOT NULL,
 account_fingerprint text NOT NULL,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','verified','disabled')),
 is_default boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS marketplace_payout_destination_fingerprint_uq ON marketplace_payout_destinations(beneficiary_type,beneficiary_id,account_fingerprint);
CREATE UNIQUE INDEX IF NOT EXISTS marketplace_payout_destination_default_uq
 ON marketplace_payout_destinations(beneficiary_type,beneficiary_id) WHERE is_default=true AND status='verified';
CREATE TABLE IF NOT EXISTS marketplace_payout_requests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 beneficiary_type text NOT NULL CHECK(beneficiary_type IN ('owner','developer')),
 beneficiary_id uuid NOT NULL,
 destination_id uuid NOT NULL REFERENCES marketplace_payout_destinations(id) ON DELETE RESTRICT,
 amount_minor bigint NOT NULL CHECK(amount_minor>=10000),
 currency text NOT NULL CHECK(currency='IDR'),
 status text NOT NULL DEFAULT 'requested' CHECK(status IN ('requested','approved','processing','paid','failed','cancelled')),
 idempotency_key text NOT NULL UNIQUE,
 provider_reference text UNIQUE,
 failure_code text,
 requested_at timestamptz NOT NULL DEFAULT now(),
 processed_at timestamptz,
 reviewed_by uuid REFERENCES admin_users(id),
 review_note text
);
CREATE INDEX IF NOT EXISTS marketplace_payout_requests_beneficiary_idx ON marketplace_payout_requests(beneficiary_type,beneficiary_id,requested_at DESC);
CREATE TABLE IF NOT EXISTS marketplace_owner_profiles (
 owner_user_id uuid PRIMARY KEY REFERENCES admin_users(id) ON DELETE RESTRICT,
 legal_name text NOT NULL CHECK(length(trim(legal_name)) BETWEEN 2 AND 200),
 email text NOT NULL,
 payout_kyc_status text NOT NULL DEFAULT 'pending' CHECK(payout_kyc_status IN ('pending','verified','rejected')),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
),
 account_number_ciphertext text NOT NULL,
 account_fingerprint text NOT NULL,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','verified','disabled')),
 is_default boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS marketplace_payout_destination_default_uq
 ON marketplace_payout_destinations(beneficiary_type,beneficiary_id) WHERE is_default=true AND status='verified';
CREATE TABLE IF NOT EXISTS marketplace_payout_requests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 beneficiary_type text NOT NULL CHECK(beneficiary_type IN ('owner','developer')),
 beneficiary_id uuid NOT NULL,
 destination_id uuid NOT NULL REFERENCES marketplace_payout_destinations(id) ON DELETE RESTRICT,
 amount_minor bigint NOT NULL CHECK(amount_minor>=10000),
 currency text NOT NULL CHECK(currency='IDR'),
 status text NOT NULL DEFAULT 'requested' CHECK(status IN ('requested','approved','processing','paid','failed','cancelled')),
 idempotency_key text NOT NULL UNIQUE,
 provider_reference text UNIQUE,
 failure_code text,
 requested_at timestamptz NOT NULL DEFAULT now(),
 processed_at timestamptz,
 reviewed_by uuid REFERENCES admin_users(id),
 review_note text
);
CREATE INDEX IF NOT EXISTS marketplace_payout_requests_beneficiary_idx ON marketplace_payout_requests(beneficiary_type,beneficiary_id,requested_at DESC);
CREATE TABLE IF NOT EXISTS marketplace_owner_profiles (
 owner_user_id uuid PRIMARY KEY REFERENCES admin_users(id) ON DELETE RESTRICT,
 legal_name text NOT NULL CHECK(length(trim(legal_name)) BETWEEN 2 AND 200),
 email text NOT NULL,
 payout_kyc_status text NOT NULL DEFAULT 'pending' CHECK(payout_kyc_status IN ('pending','verified','rejected')),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
