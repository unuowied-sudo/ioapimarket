-- Provider-neutral owner settlement accounts and reconciliation records.
CREATE TABLE IF NOT EXISTS marketplace_owner_settlement_accounts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 owner_user_id uuid NOT NULL REFERENCES marketplace_owner_profiles(owner_user_id) ON DELETE RESTRICT,
 provider text NOT NULL CHECK(provider IN ('lemon_squeezy','wise_business')),
 payout_method text NOT NULL CHECK(payout_method IN ('bank_transfer','paypal','wise_balance')),
 account_label text NOT NULL CHECK(length(trim(account_label)) BETWEEN 2 AND 120),
 external_account_reference text,
 account_email text,
 settlement_currency text NOT NULL CHECK(settlement_currency ~ '^[A-Z]{3}$'),
 eligibility_status text NOT NULL DEFAULT 'pending'
  CHECK(eligibility_status IN ('pending','eligible','ineligible','disabled')),
 verification_status text NOT NULL DEFAULT 'pending'
  CHECK(verification_status IN ('pending','verified','rejected')),
 provider_onboarding_reference text,
 verified_at timestamptz,
 review_note text,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(owner_user_id,provider,payout_method,settlement_currency)
);
CREATE INDEX IF NOT EXISTS marketplace_owner_settlement_accounts_owner_idx
 ON marketplace_owner_settlement_accounts(owner_user_id,created_at DESC);

CREATE TABLE IF NOT EXISTS marketplace_owner_settlement_records (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 owner_user_id uuid NOT NULL REFERENCES marketplace_owner_profiles(owner_user_id) ON DELETE RESTRICT,
 settlement_account_id uuid NOT NULL REFERENCES marketplace_owner_settlement_accounts(id) ON DELETE RESTRICT,
 provider text NOT NULL CHECK(provider IN ('lemon_squeezy','wise_business')),
 external_payout_reference text NOT NULL,
 gross_amount_minor numeric(20,0) NOT NULL CHECK(gross_amount_minor>0),
 fee_amount_minor numeric(20,0) NOT NULL DEFAULT 0 CHECK(fee_amount_minor>=0),
 net_amount_minor numeric(20,0) NOT NULL CHECK(net_amount_minor>0),
 currency text NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
 status text NOT NULL DEFAULT 'reported'
  CHECK(status IN ('reported','in_transit','paid','failed','reconciled','disputed')),
 expected_arrival_at timestamptz,
 settled_at timestamptz,
 bank_statement_reference text,
 evidence_reference text,
 idempotency_key text NOT NULL UNIQUE,
 metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
 recorded_by uuid REFERENCES admin_users(id),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(provider,external_payout_reference),
 CHECK(net_amount_minor=gross_amount_minor-fee_amount_minor)
);
CREATE INDEX IF NOT EXISTS marketplace_owner_settlement_records_owner_idx
 ON marketplace_owner_settlement_records(owner_user_id,created_at DESC);

CREATE TABLE IF NOT EXISTS marketplace_provider_webhook_events (
 id bigserial PRIMARY KEY,
 provider text NOT NULL CHECK(provider IN ('lemon_squeezy','wise_business')),
 external_event_id text NOT NULL,
 event_type text NOT NULL,
 payload_hash text NOT NULL,
 signature_scheme text NOT NULL CHECK(signature_scheme IN ('hmac_sha256','rsa_sha256')),
 signature_valid boolean NOT NULL,
 processing_status text NOT NULL DEFAULT 'received'
  CHECK(processing_status IN ('received','processed','rejected','manual_review')),
 received_at timestamptz NOT NULL DEFAULT now(),
 processed_at timestamptz,
 UNIQUE(provider,external_event_id)
);

ALTER TABLE marketplace_billing_accounts DROP CONSTRAINT IF EXISTS marketplace_billing_accounts_account_type_check;
ALTER TABLE marketplace_billing_accounts ADD CONSTRAINT marketplace_billing_accounts_account_type_check CHECK(account_type IN ('buyer_wallet','seller_payable','owner_payable','platform_revenue','psp_clearing','payout_clearing','settlement_receivable','bank_cash'));
