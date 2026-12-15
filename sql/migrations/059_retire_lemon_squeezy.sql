-- Retire Lemon Squeezy from new marketplace activity while preserving financial history.
-- Historical intents, ledger postings, clearing accounts and provider events remain immutable.
UPDATE marketplace_alt_payment_intents
   SET status='expired', updated_at=now()
 WHERE payment_method='lemon_squeezy'
   AND status IN ('pending','awaiting_payment');

UPDATE marketplace_owner_settlement_accounts
   SET eligibility_status='disabled', verification_status='disabled', updated_at=now()
 WHERE provider='lemon_squeezy'
   AND (eligibility_status<>'disabled' OR verification_status<>'disabled');
