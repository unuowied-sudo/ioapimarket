-- Enforce payout destination/provider consistency before enabling additional rails.
-- Crypto amounts are represented as USD-equivalent ledger minor units plus exact token units.
ALTER TABLE marketplace_payout_destinations
  ADD CONSTRAINT marketplace_payout_destination_rail_integrity_check CHECK (
    (
      provider IN ('bank_transfer','wise_business')
      AND destination_kind='bank'
      AND payout_currency='IDR'
      AND payout_asset IS NULL
      AND payout_network IS NULL
      AND payout_identifier_ciphertext IS NULL
      AND payout_identifier_fingerprint IS NULL
      AND bank_code IS NOT NULL
      AND account_name IS NOT NULL
      AND account_last4 IS NOT NULL
      AND account_number_ciphertext IS NOT NULL
      AND account_fingerprint IS NOT NULL
    )
    OR
    (
      provider='paypal_business'
      AND destination_kind='paypal'
      AND payout_currency='USD'
      AND payout_asset IS NULL
      AND payout_network IS NULL
      AND payout_identifier_ciphertext IS NOT NULL
      AND payout_identifier_fingerprint IS NOT NULL
      AND payout_identifier_masked IS NOT NULL
      AND account_fingerprint IS NOT NULL
    )
    OR
    (
      provider IN ('usdt_trc20','usdt_bep20','usdc_solana')
      AND destination_kind='crypto'
      AND payout_currency='USD'
      AND payout_asset=CASE WHEN provider IN ('usdt_trc20','usdt_bep20') THEN 'USDT' ELSE 'USDC' END
      AND payout_network=CASE provider
        WHEN 'usdt_trc20' THEN 'TRC20'
        WHEN 'usdt_bep20' THEN 'BEP20'
        WHEN 'usdc_solana' THEN 'SOLANA'
      END
      AND payout_identifier_ciphertext IS NOT NULL
      AND payout_identifier_fingerprint IS NOT NULL
      AND payout_identifier_masked IS NOT NULL
      AND account_fingerprint IS NOT NULL
    )
  );

ALTER TABLE marketplace_payout_requests
  ADD CONSTRAINT marketplace_payout_request_asset_integrity_check CHECK (
    (
      payout_asset IS NULL
      AND payout_network IS NULL
      AND payout_amount_units IS NULL
      AND payout_transaction_hash IS NULL
      AND payout_transaction_verified_at IS NULL
    )
    OR
    (
      payout_asset IN ('USDT','USDC')
      AND payout_network IN ('TRC20','BEP20','SOLANA')
      AND payout_amount_units IS NOT NULL
      AND payout_amount_units > 0
      AND currency='USD'
      AND (
        (payout_asset='USDT' AND payout_network IN ('TRC20','BEP20'))
        OR (payout_asset='USDC' AND payout_network='SOLANA')
      )
    )
  ),
  ADD CONSTRAINT marketplace_payout_request_fee_currency_check CHECK (
    payout_fee_currency IS NULL OR payout_fee_currency ~ '^[A-Z]{3}$'
  );

CREATE INDEX IF NOT EXISTS marketplace_owner_payout_asset_status_idx
  ON marketplace_payout_requests(beneficiary_id,payout_asset,payout_network,status,requested_at DESC)
  WHERE beneficiary_type='owner' AND payout_asset IS NOT NULL;
