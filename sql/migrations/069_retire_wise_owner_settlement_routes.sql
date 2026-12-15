-- Wise is retired. Preserve historical evidence, but prevent any new or reactivated
-- Owner Wise settlement account / payout route from entering the active ecosystem.
CREATE OR REPLACE FUNCTION marketplace_block_retired_wise_owner_route()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.provider='wise_business' OR NEW.payout_method='wise_balance' THEN
  IF TG_OP='INSERT'
     OR OLD.provider IS DISTINCT FROM NEW.provider
     OR OLD.payout_method IS DISTINCT FROM NEW.payout_method
     OR NEW.eligibility_status IS DISTINCT FROM 'disabled' THEN
   RAISE EXCEPTION 'Wise is retired and cannot be added or reactivated; use Payoneer instead';
  END IF;
 END IF;
 RETURN NEW;
END $$;

CREATE TRIGGER marketplace_owner_settlement_no_new_wise_trg
BEFORE INSERT OR UPDATE ON marketplace_owner_settlement_accounts
FOR EACH ROW EXECUTE FUNCTION marketplace_block_retired_wise_owner_route();

-- Historical Wise settlement records remain immutable provider evidence and may
-- still be reconciled; this trigger only blocks creation of new Wise records.
CREATE OR REPLACE FUNCTION marketplace_block_new_wise_settlement_record()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' AND NEW.provider='wise_business' THEN
  RAISE EXCEPTION 'Wise is retired; new Owner settlements must use an active provider';
 END IF;
 IF TG_OP='UPDATE' AND OLD.provider='wise_business'
    AND NEW.provider IS DISTINCT FROM OLD.provider THEN
  RAISE EXCEPTION 'Historical Wise settlement provider identity cannot be replaced';
 END IF;
 IF TG_OP='UPDATE' AND NEW.provider='wise_business' THEN
  RAISE EXCEPTION 'Historical Wise settlement evidence is immutable';
 END IF;
 RETURN NEW;
END $$;

CREATE TRIGGER marketplace_owner_settlement_no_new_wise_record_trg
BEFORE INSERT OR UPDATE ON marketplace_owner_settlement_records
FOR EACH ROW EXECUTE FUNCTION marketplace_block_new_wise_settlement_record();

COMMENT ON FUNCTION marketplace_block_retired_wise_owner_route() IS
 'Blocks new or reactivated Wise Owner payout routes while allowing legacy Wise accounts to be explicitly disabled.';
COMMENT ON FUNCTION marketplace_block_new_wise_settlement_record() IS
 'Prevents new Wise settlement records; legacy settlement evidence remains readable and immutable.';
