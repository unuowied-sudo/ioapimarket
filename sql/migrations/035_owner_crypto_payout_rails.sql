-- Owner payout rails: PayPal Business, USDT TRC-20, USDT BEP-20 and USDC Solana.
-- Additive and backward-compatible with existing bank/Wise destinations.
ALTER TABLE marketplace_payout_destinations
  DROP CONSTRAINT IF EXISTS marketplace_payout_destinations_provider_check;
ALTER TABLE marketplace_payout_destinations
  ALTER COLUMN bank_code DROP NOT NULL,
  ALTER COLUMN account_name DROP NOT NULL,
  ALTER COLUMN account_last4 DROP NOT NULL,
  ALTER COLUMN account_number_ciphertext DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS destination_kind text NOT NULL DEFAULT 'bank'
    CHECK(destination_kind IN ('bank','paypal','crypto')),
  ADD COLUMN IF NOT EXISTS payout_currency text NOT NULL DEFAULT 'IDR'
    CHECK(payout_currency ~ '^[A-Z]{3}$'),
  ADD COLUMN IF NOT EXISTS payout_asset text,
  ADD COLUMN IF NOT EXISTS payout_network text,
  ADD COLUMN IF NOT EXISTS payout_identifier_ciphertext text,
  ADD COLUMN IF NOT EXISTS payout_identifier_fingerprint text,
  ADD COLUMN IF NOT EXISTS payout_identifier_masked text;

ALTER TABLE marketplace_payout_destinations
  ADD CONSTRAINT marketplace_payout_destinations_provider_check
  CHECK(provider IN ('bank_transfer','wise_business','paypal_business','usdt_trc20','usdt_bep20','usdc_solana'));

CREATE UNIQUE INDEX IF NOT EXISTS marketplace_payout_destination_identifier_uq
  ON marketplace_payout_destinations(beneficiary_type,beneficiary_id,provider,payout_identifier_fingerprint)
  WHERE payout_identifier_fingerprint IS NOT NULL;

ALTER TABLE marketplace_payout_requests
  DROP CONSTRAINT IF EXISTS marketplace_payout_requests_currency_check,
  DROP CONSTRAINT IF EXISTS marketplace_payout_requests_amount_minor_check;
ALTER TABLE marketplace_payout_requests
  ADD CONSTRAINT marketplace_payout_requests_currency_check CHECK(currency ~ '^[A-Z]{3}$'),
  ADD CONSTRAINT marketplace_payout_requests_amount_minor_check CHECK(amount_minor > 0),
  ADD COLUMN IF NOT EXISTS payout_asset text,
  ADD COLUMN IF NOT EXISTS payout_network text,
  ADD COLUMN IF NOT EXISTS payout_amount_units numeric(40,0),
  ADD COLUMN IF NOT EXISTS payout_fee_minor bigint NOT NULL DEFAULT 0 CHECK(payout_fee_minor >= 0),
  ADD COLUMN IF NOT EXISTS payout_fee_currency text,
  ADD COLUMN IF NOT EXISTS payout_transaction_hash text,
  ADD COLUMN IF NOT EXISTS payout_transaction_verified_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS marketplace_payout_transaction_hash_uq
  ON marketplace_payout_requests(payout_network,payout_transaction_hash)
  WHERE payout_transaction_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS marketplace_owner_payout_destination_rail_idx
  ON marketplace_payout_destinations(beneficiary_type,beneficiary_id,provider,status)
  WHERE beneficiary_type='owner';
