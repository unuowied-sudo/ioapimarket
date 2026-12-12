-- Per-seller MCP credentials are encrypted at rest using AES-256-GCM.
ALTER TABLE seller_mcp_servers
  ADD COLUMN IF NOT EXISTS credential_ciphertext text,
  ADD COLUMN IF NOT EXISTS credential_nonce text,
  ADD COLUMN IF NOT EXISTS credential_tag text,
  ADD COLUMN IF NOT EXISTS credential_version smallint,
  ADD COLUMN IF NOT EXISTS auth_type text NOT NULL DEFAULT 'none';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='seller_mcp_auth_type_check') THEN
    ALTER TABLE seller_mcp_servers ADD CONSTRAINT seller_mcp_auth_type_check
      CHECK (auth_type IN ('none','bearer'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='seller_mcp_credential_shape_check') THEN
    ALTER TABLE seller_mcp_servers ADD CONSTRAINT seller_mcp_credential_shape_check CHECK (
      (auth_type='none' AND credential_ciphertext IS NULL AND credential_nonce IS NULL AND credential_tag IS NULL AND credential_version IS NULL)
      OR
      (auth_type='bearer' AND credential_ciphertext IS NOT NULL AND credential_nonce IS NOT NULL AND credential_tag IS NOT NULL AND credential_version=1)
    );
  END IF;
END $$;
