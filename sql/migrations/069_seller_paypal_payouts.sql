-- Seller payouts through the PayPal Payouts API.
--  * seller_paypal_email: the Seller typed their own PayPal email twice and confirmed it. Allowed only
--    for Seller (developer) destinations; the usual payout cooling period applies.
--  * auto_send_attempt: PayPal batch attempt number. PayPal processes one sender_batch_id once within
--    30 days; the number only moves on after PayPal rejected a request outright (nothing was sent).
--  * auto_send_tx_hash keeps the PayPal payout_batch_id for PayPal payouts.

ALTER TABLE marketplace_payout_requests
  ADD COLUMN IF NOT EXISTS auto_send_attempt integer NOT NULL DEFAULT 0;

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
        OR (destination_kind='paypal' AND beneficiary_type='developer' AND ownership_proof_method='seller_paypal_email')
        OR (destination_kind='crypto' AND ownership_proof_method='wallet_signature')
        OR (destination_kind='crypto' AND beneficiary_type='developer' AND ownership_proof_method='verification_transfer' AND ownership_proof_reference IS NOT NULL)
        OR (destination_kind='crypto' AND beneficiary_type='developer' AND ownership_proof_method='address_confirmation')
        OR (destination_kind='payoneer' AND ownership_proof_method='manual_payoneer_payee_review' AND ownership_proof_reference IS NOT NULL)
      )
    )
  );
