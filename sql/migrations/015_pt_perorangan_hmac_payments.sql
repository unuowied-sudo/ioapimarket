-- PT Perorangan merchant identity and payment webhook HMAC hardening.
ALTER TABLE marketplace_owner_profiles
 ADD COLUMN IF NOT EXISTS entity_type text NOT NULL DEFAULT 'individual'
   CHECK(entity_type IN ('individual','perseroan_perorangan')),
 ADD COLUMN IF NOT EXISTS company_name text,
 ADD COLUMN IF NOT EXISTS nib text,
 ADD COLUMN IF NOT EXISTS npwp_company text,
 ADD COLUMN IF NOT EXISTS ahu_registration_number text,
 ADD COLUMN IF NOT EXISTS registered_address text,
 ADD COLUMN IF NOT EXISTS merchant_verification_status text NOT NULL DEFAULT 'pending'
   CHECK(merchant_verification_status IN ('pending','verified','rejected'));

ALTER TABLE marketplace_payout_destinations
 DROP CONSTRAINT IF EXISTS marketplace_payout_destinations_provider_check;
ALTER TABLE marketplace_payout_destinations
 ADD CONSTRAINT marketplace_payout_destinations_provider_check
 CHECK(provider IN ('bank_transfer','xendit_bank'));

CREATE INDEX IF NOT EXISTS marketplace_owner_profiles_entity_status_idx
 ON marketplace_owner_profiles(entity_type,merchant_verification_status);

ALTER TABLE marketplace_payment_webhook_events
 ADD COLUMN IF NOT EXISTS event_type text,
 ADD COLUMN IF NOT EXISTS processed_at timestamptz,
 ADD COLUMN IF NOT EXISTS processing_status text NOT NULL DEFAULT 'received'
   CHECK(processing_status IN ('received','processed','rejected'));
