-- A bank statement line may reconcile only one provider settlement record
-- for the same legal owner and currency. Fail closed if historical duplicates
-- already exist instead of silently choosing one.
DO $$
BEGIN
 IF EXISTS (
  SELECT 1
  FROM marketplace_owner_settlement_records
  WHERE bank_statement_reference IS NOT NULL
  GROUP BY owner_user_id,currency,bank_statement_reference
  HAVING count(*)>1
 ) THEN
  RAISE EXCEPTION 'Duplicate owner settlement bank statement references must be reviewed before applying migration 042';
 END IF;
END $$;

ALTER TABLE marketplace_owner_settlement_records
 ADD CONSTRAINT marketplace_owner_settlement_bank_reference_nonblank
 CHECK (bank_statement_reference IS NULL OR length(trim(bank_statement_reference)) BETWEEN 3 AND 200);

CREATE UNIQUE INDEX IF NOT EXISTS marketplace_owner_settlement_bank_reference_uq
 ON marketplace_owner_settlement_records(owner_user_id,currency,bank_statement_reference)
 WHERE bank_statement_reference IS NOT NULL;
