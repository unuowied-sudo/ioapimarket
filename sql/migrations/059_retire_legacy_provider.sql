-- Retire the legacy checkout provider without rewriting immutable migration history.
-- Existing paid transactions, webhook evidence, holds, reviews, and ledger postings remain auditable.
-- Pending legacy intents are expired; new inserts/provider changes are rejected at the database boundary.

UPDATE marketplace_alt_payment_intents
SET status='expired', updated_at=now()
WHERE payment_method='lemon_squeezy'
  AND status IN ('pending','awaiting_payment');

UPDATE marketplace_owner_settlement_accounts
SET eligibility_status='disabled', updated_at=now()
WHERE provider='lemon_squeezy'
  AND (eligibility_status<>'disabled' OR verification_status<>'disabled');

CREATE OR REPLACE FUNCTION reject_retired_legacy_payment_provider() RETURNS trigger AS $$
DECLARE
  new_row jsonb := to_jsonb(NEW);
  old_row jsonb := CASE WHEN TG_OP='UPDATE' THEN to_jsonb(OLD) ELSE '{}'::jsonb END;
BEGIN
  IF (
       (new_row->>'payment_method'='lemon_squeezy'
        AND (TG_OP='INSERT' OR new_row->>'payment_method' IS DISTINCT FROM old_row->>'payment_method'))
    OR (new_row->>'provider'='lemon_squeezy'
        AND (TG_OP='INSERT' OR new_row->>'provider' IS DISTINCT FROM old_row->>'provider'))
    OR (new_row->>'verification_method'='lemon_squeezy_webhook'
        AND (TG_OP='INSERT' OR new_row->>'verification_method' IS DISTINCT FROM old_row->>'verification_method'))
  ) THEN
    RAISE EXCEPTION 'Retired payment provider is not accepted';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS reject_retired_provider_alt_intents ON marketplace_alt_payment_intents;
CREATE TRIGGER reject_retired_provider_alt_intents
BEFORE INSERT OR UPDATE ON marketplace_alt_payment_intents
FOR EACH ROW EXECUTE FUNCTION reject_retired_legacy_payment_provider();

DROP TRIGGER IF EXISTS reject_retired_provider_alt_events ON marketplace_alt_payment_events;
CREATE TRIGGER reject_retired_provider_alt_events
BEFORE INSERT OR UPDATE ON marketplace_alt_payment_events
FOR EACH ROW EXECUTE FUNCTION reject_retired_legacy_payment_provider();

DROP TRIGGER IF EXISTS reject_retired_provider_webhook_events ON marketplace_provider_webhook_events;
CREATE TRIGGER reject_retired_provider_webhook_events
BEFORE INSERT OR UPDATE ON marketplace_provider_webhook_events
FOR EACH ROW EXECUTE FUNCTION reject_retired_legacy_payment_provider();

DROP TRIGGER IF EXISTS reject_retired_provider_wallet_holds ON marketplace_wallet_payment_holds;
CREATE TRIGGER reject_retired_provider_wallet_holds
BEFORE INSERT OR UPDATE ON marketplace_wallet_payment_holds
FOR EACH ROW EXECUTE FUNCTION reject_retired_legacy_payment_provider();

DROP TRIGGER IF EXISTS reject_retired_provider_exception_reviews ON marketplace_wallet_payment_exception_reviews;
CREATE TRIGGER reject_retired_provider_exception_reviews
BEFORE INSERT OR UPDATE ON marketplace_wallet_payment_exception_reviews
FOR EACH ROW EXECUTE FUNCTION reject_retired_legacy_payment_provider();

DROP TRIGGER IF EXISTS reject_retired_provider_owner_settlement_accounts ON marketplace_owner_settlement_accounts;
CREATE TRIGGER reject_retired_provider_owner_settlement_accounts
BEFORE INSERT OR UPDATE ON marketplace_owner_settlement_accounts
FOR EACH ROW EXECUTE FUNCTION reject_retired_legacy_payment_provider();

DROP TRIGGER IF EXISTS reject_retired_provider_owner_settlement_records ON marketplace_owner_settlement_records;
CREATE TRIGGER reject_retired_provider_owner_settlement_records
BEFORE INSERT OR UPDATE ON marketplace_owner_settlement_records
FOR EACH ROW EXECUTE FUNCTION reject_retired_legacy_payment_provider();

COMMENT ON FUNCTION reject_retired_legacy_payment_provider() IS
'Blocks new use of the retired legacy checkout provider while preserving immutable historical payment evidence.';
