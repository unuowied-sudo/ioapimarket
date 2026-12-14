-- Retire Xendit and Wise at the database boundary.
-- Keep historical provider rows and ledger evidence immutable for audit/reconciliation.
-- Pending intents are expired and existing payout destinations/accounts are disabled.

UPDATE marketplace_payment_intents
   SET status='expired', updated_at=now()
 WHERE provider='xendit' AND status='pending';

UPDATE marketplace_alt_payment_intents
   SET status='expired', updated_at=now()
 WHERE payment_method='wise_transfer' AND status IN ('pending','awaiting_payment');

UPDATE marketplace_payout_destinations
   SET status='disabled', is_default=false, updated_at=now()
 WHERE provider='wise_business' AND status<>'disabled';

UPDATE marketplace_owner_settlement_accounts
   SET eligibility_status='disabled', verification_status='rejected',
       verified_at=NULL, review_note='Provider retired; re-register using the approved replacement provider.',
       updated_at=now()
 WHERE provider='wise_business' AND eligibility_status<>'disabled';

UPDATE developer_payout_methods
   SET status='disabled', updated_at=now()
 WHERE provider='wise' AND status<>'disabled';

CREATE OR REPLACE FUNCTION reject_retired_provider_reference() RETURNS trigger AS $$
DECLARE
  new_value text;
  old_value text;
BEGIN
  new_value := to_jsonb(NEW)->>TG_ARGV[0];
  IF TG_OP='UPDATE' THEN
    old_value := to_jsonb(OLD)->>TG_ARGV[0];
  END IF;
  IF (TG_OP='INSERT' OR new_value IS DISTINCT FROM old_value)
     AND new_value=TG_ARGV[1] THEN
    RAISE EXCEPTION 'Payment provider % is retired and cannot be activated', new_value
      USING ERRCODE='check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Xendit: no new checkout intents or webhook events.
DROP TRIGGER IF EXISTS reject_xendit_payment_intents ON marketplace_payment_intents;
CREATE TRIGGER reject_xendit_payment_intents
 BEFORE INSERT OR UPDATE ON marketplace_payment_intents
 FOR EACH ROW EXECUTE FUNCTION reject_retired_provider_reference('provider','xendit');

DROP TRIGGER IF EXISTS reject_xendit_payment_webhook_events ON marketplace_payment_webhook_events;
CREATE TRIGGER reject_xendit_payment_webhook_events
 BEFORE INSERT OR UPDATE ON marketplace_payment_webhook_events
 FOR EACH ROW EXECUTE FUNCTION reject_retired_provider_reference('provider','xendit');

-- Wise: no new buyer intents/events, payout destinations/requests, seller methods,
-- owner settlement accounts/records, or settlement webhook events.
DROP TRIGGER IF EXISTS reject_wise_buyer_payment_intents ON marketplace_alt_payment_intents;
CREATE TRIGGER reject_wise_buyer_payment_intents
 BEFORE INSERT OR UPDATE ON marketplace_alt_payment_intents
 FOR EACH ROW EXECUTE FUNCTION reject_retired_provider_reference('payment_method','wise_transfer');

DROP TRIGGER IF EXISTS reject_wise_buyer_payment_events ON marketplace_alt_payment_events;
CREATE TRIGGER reject_wise_buyer_payment_events
 BEFORE INSERT OR UPDATE ON marketplace_alt_payment_events
 FOR EACH ROW EXECUTE FUNCTION reject_retired_provider_reference('provider','wise_transfer');

DROP TRIGGER IF EXISTS reject_wise_payout_destinations ON marketplace_payout_destinations;
CREATE TRIGGER reject_wise_payout_destinations
 BEFORE INSERT OR UPDATE ON marketplace_payout_destinations
 FOR EACH ROW EXECUTE FUNCTION reject_retired_provider_reference('provider','wise_business');

DROP TRIGGER IF EXISTS reject_wise_payout_requests ON marketplace_payout_requests;
CREATE TRIGGER reject_wise_payout_requests
 BEFORE INSERT OR UPDATE ON marketplace_payout_requests
 FOR EACH ROW EXECUTE FUNCTION reject_retired_provider_reference('payout_provider','wise_business');

DROP TRIGGER IF EXISTS reject_wise_developer_payout_methods ON developer_payout_methods;
CREATE TRIGGER reject_wise_developer_payout_methods
 BEFORE INSERT OR UPDATE ON developer_payout_methods
 FOR EACH ROW EXECUTE FUNCTION reject_retired_provider_reference('provider','wise');

DROP TRIGGER IF EXISTS reject_wise_owner_settlement_accounts ON marketplace_owner_settlement_accounts;
CREATE TRIGGER reject_wise_owner_settlement_accounts
 BEFORE INSERT OR UPDATE ON marketplace_owner_settlement_accounts
 FOR EACH ROW EXECUTE FUNCTION reject_retired_provider_reference('provider','wise_business');

DROP TRIGGER IF EXISTS reject_wise_owner_settlement_records ON marketplace_owner_settlement_records;
CREATE TRIGGER reject_wise_owner_settlement_records
 BEFORE INSERT OR UPDATE ON marketplace_owner_settlement_records
 FOR EACH ROW EXECUTE FUNCTION reject_retired_provider_reference('provider','wise_business');

DROP TRIGGER IF EXISTS reject_wise_provider_webhook_events ON marketplace_provider_webhook_events;
CREATE TRIGGER reject_wise_provider_webhook_events
 BEFORE INSERT OR UPDATE ON marketplace_provider_webhook_events
 FOR EACH ROW EXECUTE FUNCTION reject_retired_provider_reference('provider','wise_business');

COMMENT ON FUNCTION reject_retired_provider_reference() IS
 'Blocks new or changed references to retired Xendit and Wise providers while permitting status-only updates to historical records.';
