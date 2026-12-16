-- Sellers enter their own upstream API credential; it is encrypted at rest (AES-256-GCM,
-- MCP_CREDENTIALS_ENCRYPTION_KEY) instead of being read from a platform environment variable.
ALTER TABLE api_listings
  ADD COLUMN IF NOT EXISTS upstream_auth_type text NOT NULL DEFAULT 'env_ref',
  ADD COLUMN IF NOT EXISTS upstream_auth_name text,
  ADD COLUMN IF NOT EXISTS upstream_credential_ciphertext text,
  ADD COLUMN IF NOT EXISTS upstream_credential_nonce text,
  ADD COLUMN IF NOT EXISTS upstream_credential_tag text,
  ADD COLUMN IF NOT EXISTS upstream_credential_version smallint;

ALTER TABLE api_listings ALTER COLUMN upstream_auth_ref DROP NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='api_listings_upstream_auth_type_check') THEN
    ALTER TABLE api_listings ADD CONSTRAINT api_listings_upstream_auth_type_check
      CHECK (upstream_auth_type IN ('env_ref','none','bearer','header','query'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='api_listings_upstream_credential_shape_check') THEN
    ALTER TABLE api_listings ADD CONSTRAINT api_listings_upstream_credential_shape_check CHECK (
      (upstream_auth_type IN ('env_ref','none') AND upstream_credential_ciphertext IS NULL AND upstream_credential_nonce IS NULL AND upstream_credential_tag IS NULL AND upstream_credential_version IS NULL)
      OR
      (upstream_auth_type IN ('bearer','header','query') AND upstream_credential_ciphertext IS NOT NULL AND upstream_credential_nonce IS NOT NULL AND upstream_credential_tag IS NOT NULL AND upstream_credential_version=1)
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='api_listings_upstream_auth_name_check') THEN
    ALTER TABLE api_listings ADD CONSTRAINT api_listings_upstream_auth_name_check CHECK (
      (upstream_auth_type IN ('header','query') AND upstream_auth_name ~ '^[A-Za-z0-9_.-]{1,64}$')
      OR (upstream_auth_type NOT IN ('header','query') AND upstream_auth_name IS NULL)
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='api_listings_env_ref_check') THEN
    ALTER TABLE api_listings ADD CONSTRAINT api_listings_env_ref_check
      CHECK (upstream_auth_type <> 'env_ref' OR upstream_auth_ref IS NOT NULL);
  END IF;
END $$;
