-- Alternative buyer wallet top-up rails. Provider secrets and RPC credentials remain outside PostgreSQL.
CREATE TABLE IF NOT EXISTS marketplace_alt_payment_intents (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 customer_id uuid NOT NULL REFERENCES marketplace_customers(id) ON DELETE RESTRICT,
 payment_method text NOT NULL CHECK(payment_method IN ('paypal','usdt_bep20','usdc_solana','wise_transfer')),
 wallet_currency text NOT NULL CHECK(wallet_currency IN ('IDR','USD')),
 amount_minor bigint NOT NULL CHECK(amount_minor>=100),
 asset_code text NOT NULL CHECK(asset_code IN ('USD','USDT','USDC','IDR')),
 asset_amount text NOT NULL,
 provider_reference text UNIQUE,
 checkout_url text,
 deposit_address text,
 network text,
 token_contract_or_mint text,
 expected_asset_units numeric(40,0),
 transaction_reference text UNIQUE,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','awaiting_payment','paid','expired','failed','manual_review')),
 expires_at timestamptz NOT NULL,
 paid_at timestamptz,
 metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS marketplace_alt_payment_intents_customer_idx
 ON marketplace_alt_payment_intents(customer_id,created_at DESC);
CREATE INDEX IF NOT EXISTS marketplace_alt_payment_intents_pending_idx
 ON marketplace_alt_payment_intents(status,expires_at) WHERE status IN ('pending','awaiting_payment');

CREATE TABLE IF NOT EXISTS marketplace_alt_payment_events (
 id bigserial PRIMARY KEY,
 payment_intent_id uuid NOT NULL REFERENCES marketplace_alt_payment_intents(id) ON DELETE RESTRICT,
 provider text NOT NULL,
 external_event_id text NOT NULL,
 payload_hash text NOT NULL,
 verification_method text NOT NULL CHECK(verification_method IN ('paypal_api_capture','bsc_rpc','solana_rpc','manual_bank_review')),
 verification_status text NOT NULL CHECK(verification_status IN ('verified','rejected','pending')),
 received_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(provider,external_event_id)
);
