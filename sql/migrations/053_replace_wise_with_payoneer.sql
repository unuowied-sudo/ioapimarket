-- Replace the Wise rail with Payoneer across active payment and payout configuration.
-- Historical audit events and immutable ledger descriptions are intentionally preserved.
-- Existing Wise destinations/intents are migrated to Payoneer labels; verify their account details before use.
ALTER TABLE marketplace_alt_payment_intents
  DROP CONSTRAINT IF EXISTS marketplace_alt_payment_intents_payment_method_check;
UPDATE marketplace_alt_payment_intents SET payment_method='payoneer_transfer' WHERE payment_method='wise_transfer';
ALTER TABLE marketplace_alt_payment_intents
  ADD CONSTRAINT marketplace_alt_payment_intents_payment_method_check
  CHECK(payment_method IN ('paypal','usdt_bep20','usdc_solana','usdt_trc20','lemon_squeezy','payoneer_transfer'));

UPDATE marketplace_alt_payment_events SET provider='payoneer_transfer' WHERE provider='wise_transfer';

ALTER TABLE marketplace_payout_destinations
  DROP CONSTRAINT IF EXISTS marketplace_payout_destinations_provider_check,
  DROP CONSTRAINT IF EXISTS marketplace_payout_destination_rail_integrity_check;
UPDATE marketplace_payout_destinations SET provider='payoneer_business' WHERE provider='wise_business';
UPDATE marketplace_payout_requests SET payout_provider='payoneer_business' WHERE payout_provider='wise_business';
ALTER TABLE marketplace_payout_destinations
  ADD CONSTRAINT marketplace_payout_destinations_provider_check
  CHECK(provider IN ('bank_transfer','payoneer_business','paypal_business','usdt_trc20','usdt_bep20','usdc_solana')),
  ADD CONSTRAINT marketplace_payout_destination_rail_integrity_check CHECK (
    (
      provider IN ('bank_transfer','payoneer_business')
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

ALTER TABLE marketplace_owner_settlement_accounts
  DROP CONSTRAINT IF EXISTS marketplace_owner_settlement_accounts_provider_check,
  DROP CONSTRAINT IF EXISTS marketplace_owner_settlement_accounts_payout_method_check;
UPDATE marketplace_owner_settlement_accounts SET provider='payoneer_business' WHERE provider='wise_business';
UPDATE marketplace_owner_settlement_accounts SET payout_method='receiving_account' WHERE payout_method='wise_balance';
ALTER TABLE marketplace_owner_settlement_accounts
  ADD CONSTRAINT marketplace_owner_settlement_accounts_provider_check
  CHECK(provider IN ('lemon_squeezy','payoneer_business')),
  ADD CONSTRAINT marketplace_owner_settlement_accounts_payout_method_check
  CHECK(payout_method IN ('bank_transfer','paypal','receiving_account'));

ALTER TABLE marketplace_owner_settlement_records
  DROP CONSTRAINT IF EXISTS marketplace_owner_settlement_records_provider_check;
UPDATE marketplace_owner_settlement_records SET provider='payoneer_business' WHERE provider='wise_business';
ALTER TABLE marketplace_owner_settlement_records
  ADD CONSTRAINT marketplace_owner_settlement_records_provider_check
  CHECK(provider IN ('lemon_squeezy','payoneer_business'));

ALTER TABLE marketplace_provider_webhook_events
  DROP CONSTRAINT IF EXISTS marketplace_provider_webhook_events_provider_check;
UPDATE marketplace_provider_webhook_events SET provider='payoneer_business' WHERE provider='wise_business';
ALTER TABLE marketplace_provider_webhook_events
  ADD CONSTRAINT marketplace_provider_webhook_events_provider_check
  CHECK(provider IN ('lemon_squeezy','payoneer_business'));
