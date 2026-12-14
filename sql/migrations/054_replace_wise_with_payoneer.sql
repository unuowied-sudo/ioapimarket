-- Replace the active Wise rail with Payoneer without relabelling historical Wise transactions.
-- Historical Wise records remain identifiable for audit; database trigger 049 blocks new/changed Wise references.
ALTER TABLE marketplace_alt_payment_intents
  DROP CONSTRAINT IF EXISTS marketplace_alt_payment_intents_payment_method_check;
UPDATE marketplace_alt_payment_intents
SET status='expired',updated_at=now()
WHERE payment_method='wise_transfer' AND status IN ('pending','awaiting_payment');
ALTER TABLE marketplace_alt_payment_intents
  ADD CONSTRAINT marketplace_alt_payment_intents_payment_method_check
  CHECK(payment_method IN ('paypal','lemon_squeezy','usdt_trc20','usdt_bep20','usdc_solana','payoneer_transfer','wise_transfer'));

ALTER TABLE marketplace_payout_destinations
  DROP CONSTRAINT IF EXISTS marketplace_payout_destinations_provider_check,
  DROP CONSTRAINT IF EXISTS marketplace_payout_destination_rail_integrity_check;
UPDATE marketplace_payout_destinations
SET status='disabled',is_default=false,updated_at=now()
WHERE provider='wise_business' AND status<>'disabled';

-- Requested Wise payouts have not been executed; cancel them. Approved/processing payouts have uncertain external outcomes.
UPDATE marketplace_payout_requests
SET status='cancelled',execution_claimed_by=NULL,execution_claimed_at=NULL,
    review_note=COALESCE(review_note,'') || CASE WHEN COALESCE(review_note,'')='' THEN '' ELSE E'\n' END || 'Wise provider retired; unexecuted request cancelled.'
WHERE payout_provider='wise_business' AND status='requested';

UPDATE marketplace_payout_requests
SET status='reconciliation_hold',execution_claimed_by=NULL,execution_claimed_at=NULL
WHERE payout_provider='wise_business' AND status IN ('approved','processing');

ALTER TABLE marketplace_payout_destinations
  DROP CONSTRAINT IF EXISTS marketplace_payout_destinations_destination_kind_check;
ALTER TABLE marketplace_payout_destinations
  ADD CONSTRAINT marketplace_payout_destinations_destination_kind_check
  CHECK(destination_kind IN ('bank','paypal','crypto','payoneer'));

ALTER TABLE marketplace_payout_destinations
  ADD CONSTRAINT marketplace_payout_destinations_provider_check
  CHECK(provider IN ('bank_transfer','payoneer_business','wise_business','paypal_business','usdt_trc20','usdt_bep20','usdc_solana')),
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
      provider='payoneer_business'
      AND destination_kind='payoneer'
      AND payout_currency='USD'
      AND payout_asset IS NULL
      AND payout_network IS NULL
      AND payout_identifier_ciphertext IS NOT NULL
      AND payout_identifier_fingerprint IS NOT NULL
      AND payout_identifier_masked IS NOT NULL
      AND bank_code IS NULL
      AND account_name IS NULL
      AND account_last4 IS NULL
      AND account_number_ciphertext IS NULL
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
UPDATE marketplace_owner_settlement_accounts
SET eligibility_status='disabled',updated_at=now()
WHERE provider='wise_business' AND eligibility_status<>'disabled';
ALTER TABLE marketplace_owner_settlement_accounts
  ADD CONSTRAINT marketplace_owner_settlement_accounts_provider_check
  CHECK(provider IN ('lemon_squeezy','payoneer_business','wise_business')),
  ADD CONSTRAINT marketplace_owner_settlement_accounts_payout_method_check
  CHECK(payout_method IN ('bank_transfer','paypal','receiving_account','wise_balance'));

ALTER TABLE marketplace_owner_settlement_records
  DROP CONSTRAINT IF EXISTS marketplace_owner_settlement_records_provider_check;
ALTER TABLE marketplace_owner_settlement_records
  ADD CONSTRAINT marketplace_owner_settlement_records_provider_check
  CHECK(provider IN ('lemon_squeezy','payoneer_business','wise_business'));

ALTER TABLE marketplace_payout_destinations
  DROP CONSTRAINT IF EXISTS marketplace_payout_destination_ownership_proof_check;
ALTER TABLE marketplace_payout_destinations
  ADD CONSTRAINT marketplace_payout_destination_ownership_proof_check CHECK (
    destination_kind='bank'
    OR status<>'verified'
    OR (
      ownership_proof_verified_at IS NOT NULL
      AND ownership_proof_method IS NOT NULL
      AND (
        (destination_kind='paypal' AND ownership_proof_method='manual_paypal_review' AND ownership_proof_reference IS NOT NULL)
        OR (destination_kind='crypto' AND ownership_proof_method='wallet_signature')
        OR (destination_kind='payoneer' AND ownership_proof_method='manual_payoneer_payee_review' AND ownership_proof_reference IS NOT NULL)
      )
    )
  );
DROP INDEX IF EXISTS marketplace_payout_destination_ownership_review_idx;
CREATE INDEX marketplace_payout_destination_ownership_review_idx
  ON marketplace_payout_destinations(status,destination_kind,created_at)
  WHERE beneficiary_type='owner' AND destination_kind IN ('paypal','crypto','payoneer');

ALTER TABLE marketplace_provider_webhook_events
  DROP CONSTRAINT IF EXISTS marketplace_provider_webhook_events_provider_check;
ALTER TABLE marketplace_provider_webhook_events
  ADD CONSTRAINT marketplace_provider_webhook_events_provider_check
  CHECK(provider IN ('lemon_squeezy','payoneer_business','wise_business'));
