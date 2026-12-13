-- Seller credentials must be seller-supplied encrypted values, never references to
-- process-wide platform environment variables.
UPDATE seller_mcp_servers
SET secret_ref = NULL,
    auth_type = CASE
      WHEN credential_ciphertext IS NOT NULL THEN 'bearer'
      ELSE 'none'
    END,
    updated_at = now()
WHERE secret_ref IS NOT NULL;
