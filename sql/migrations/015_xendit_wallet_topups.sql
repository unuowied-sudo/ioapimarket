-- Bind each hosted checkout to a merchant-generated reference before accepting callbacks.
ALTER TABLE marketplace_payment_intents
 ADD COLUMN IF NOT EXISTS merchant_reference text;
CREATE UNIQUE INDEX IF NOT EXISTS marketplace_payment_intents_merchant_ref_uq
 ON marketplace_payment_intents(merchant_reference) WHERE merchant_reference IS NOT NULL;
