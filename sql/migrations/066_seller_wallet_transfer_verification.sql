-- Seller payout wallets can be proven without a wallet-browser signature.
--  * verification_transfer: the Seller sent a unique small amount from the wallet to the platform deposit
--    address; ownership_proof_reference holds the on-chain transaction id (unique, cannot be reused).
--  * address_confirmation: the Seller typed the address twice and accepted the risk (no ownership proof).
-- Both are allowed only for Seller (developer) wallets. Owner wallets still require wallet_signature.
-- Every newly verified Seller wallet gets a cooling period before its first payout, and a label.

ALTER TABLE marketplace_payout_destinations
  ADD COLUMN IF NOT EXISTS label text,
  ADD COLUMN IF NOT EXISTS payout_cooling_until timestamptz,
  ADD COLUMN IF NOT EXISTS transfer_challenge_units text,
  ADD COLUMN IF NOT EXISTS transfer_challenge_display text,
  ADD COLUMN IF NOT EXISTS transfer_challenge_deposit_address text,
  ADD COLUMN IF NOT EXISTS transfer_challenge_issued_at timestamptz,
  ADD COLUMN IF NOT EXISTS transfer_challenge_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS transfer_scan_cursor text,
  ADD COLUMN IF NOT EXISTS transfer_last_checked_at timestamptz;

ALTER TABLE marketplace_payout_destinations
  DROP CONSTRAINT IF EXISTS marketplace_payout_destination_label_check;
ALTER TABLE marketplace_payout_destinations
  ADD CONSTRAINT marketplace_payout_destination_label_check CHECK (label IS NULL OR char_length(label) BETWEEN 1 AND 60);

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
        OR (destination_kind='crypto' AND beneficiary_type='developer' AND ownership_proof_method='verification_transfer' AND ownership_proof_reference IS NOT NULL)
        OR (destination_kind='crypto' AND beneficiary_type='developer' AND ownership_proof_method='address_confirmation')
        OR (destination_kind='payoneer' AND ownership_proof_method='manual_payoneer_payee_review' AND ownership_proof_reference IS NOT NULL)
      )
    )
  );

CREATE UNIQUE INDEX IF NOT EXISTS marketplace_payout_destination_transfer_proof_uq
  ON marketplace_payout_destinations(ownership_proof_reference)
  WHERE ownership_proof_method='verification_transfer';

CREATE INDEX IF NOT EXISTS marketplace_payout_destination_transfer_pending_idx
  ON marketplace_payout_destinations(transfer_challenge_expires_at)
  WHERE status='pending' AND transfer_challenge_units IS NOT NULL;

ALTER TABLE marketplace_ledger_transactions
 DROP CONSTRAINT IF EXISTS marketplace_ledger_transactions_source_check;
ALTER TABLE marketplace_ledger_transactions
 ADD CONSTRAINT marketplace_ledger_transactions_source_check
 CHECK (source IN (
  'wallet_topup',
  'api_usage',
  'marketplace_purchase',
  'refund',
  'owner_payout',
  'seller_payout',
  'manual_adjustment',
  'marketplace_call_usage',
  'marketplace_call_refund',
  'provider_settlement',
  'seller_wallet_verification'
 ));
