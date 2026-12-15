-- Retire the legacy checkout provider without rewriting immutable migration history.
-- Existing paid transactions, webhook evidence, holds, reviews, and ledger postings remain auditable.
-- Pending legacy intents are expired; new inserts/provider changes are rejected at the database boundary.

UPDATE marketplace_alt_payment_intents
SET status='expired', updated_at=now()
WHERE payment_method='lemon_squeezy'
  AND status IN ('pending','awaiting_payment');

UPDATE marketplace_owner_settlement_accounts
SET eligibility_status='disabled', verification_status='disabled', updated_at=now()
WHERE provider='lemon_squeezy'
  AND (eligibility_status<>'disabled' OR verification_status<>'disabled');

CREATE OR REPLACE FUNCTION reject_retired_legacy_payment_provider() RETURNS trigger AS $$
BEGIN
  IF (to_jsonb(NEW)->>'payment_method') = 'lemon_squeezy'
     OR (to_jsonb(NEW)->>'provider') = 'lemon_squeezy'
     OR (to_jsonb(NEW)->>'verification_method') = 'lemon_squeezy_webhook' THEN
    RAISE EXCEPTION 'Retired payment provider is not accepted';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS reject_retired_provider_alt_intents ON marketplace_alt_payment_intents;
CREATE TRIGGER reject_retired_provider_alt_intents
BEFORE INSERT OR UPDATE OF payment_method ON marketplace_alt_payment_intents
FOR EACH ROW EXECUTE FUNCTION reject_retired_legacy_payment_provider();

DROP TRIGGER IF EXISTS reject_retired_provider_alt_events ON marketplace_alt_payment_events;
CREATE TRIGGER reject_retired_provider_alt_events
BEFORE INSERT OR UPDATE OF provider, verification_method ON marketplace_alt_payment_events
FOR EACH ROW EXECUTE FUNCTION reject_retired_legacy_payment_provider();

DROP TRIGGER IF EXISTS reject_retired_provider_webhook_events ON marketplace_provider_webhook_events;
CREATE TRIGGER reject_retired_provider_webhook_events
BEFORE INSERT OR UPDATE OF provider ON marketplace_provider_webhook_events
FOR EACH ROW EXECUTE FUNCTION reject_retired_legacy_payment_provider();

DROP TRIGGER IF EXISTS reject_retired_provider_wallet_holds ON marketplace_wallet_payment_holds;
CREATE TRIGGER reject_retired_provider_wallet_holds
BEFORE INSERT OR UPDATE OF provider ON marketplace_wallet_payment_holds
FOR EACH ROW EXECUTE FUNCTION reject_retired_legacy_payment_provider();

DROP TRIGGER IF EXISTS reject_retired_provider_exception_reviews ON marketplace_wallet_payment_exception_reviews;
CREATE TRIGGER reject_retired_provider_exception_reviews
BEFORE INSERT OR UPDATE OF provider ON marketplace_wallet_payment_exception_reviews
FOR EACH ROW EXECUTE FUNCTION reject_retired_legacy_payment_provider();

DROP TRIGGER IF EXISTS reject_retired_provider_owner_settlement_accounts ON marketplace_owner_settlement_accounts;
CREATE TRIGGER reject_retired_provider_owner_settlement_accounts
BEFORE INSERT OR UPDATE OF provider ON marketplace_owner_settlement_accounts
FOR EACH ROW EXECUTE FUNCTION reject_retired_legacy_payment_provider();

DROP TRIGGER IF EXISTS reject_retired_provider_owner_settlement_records ON marketplace_owner_settlement_records;
CREATE TRIGGER reject_retired_provider_owner_settlement_records
BEFORE INSERT OR UPDATE OF provider ON marketplace_owner_settlement_records
FOR EACH ROW EXECUTE FUNCTION reject_retired_legacy_payment_provider();

COMMENT ON FUNCTION reject_retired_legacy_payment_provider() IS
'Blocks new use of the retired legacy checkout provider while preserving immutable historical payment evidence.';
