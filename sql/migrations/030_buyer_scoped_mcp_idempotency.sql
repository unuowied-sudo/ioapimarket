-- Make buyer MCP idempotency account-scoped so API-key rotation cannot bypass replay protection.
ALTER TABLE marketplace_mcp_call_idempotency
 ADD COLUMN IF NOT EXISTS customer_id uuid REFERENCES marketplace_customers(id) ON DELETE RESTRICT;

UPDATE marketplace_mcp_call_idempotency i
SET customer_id=k.customer_id
FROM marketplace_buyer_api_keys k
WHERE i.buyer_api_key_id=k.id AND i.customer_id IS NULL;

DO $$
BEGIN
 IF EXISTS (SELECT 1 FROM marketplace_mcp_call_idempotency WHERE customer_id IS NULL) THEN
  RAISE EXCEPTION 'Cannot backfill buyer MCP idempotency customer_id; inspect orphaned API-key references';
 END IF;
 IF EXISTS (
  SELECT 1 FROM marketplace_mcp_call_idempotency
  GROUP BY customer_id,key_hash HAVING count(*)>1
 ) THEN
  RAISE EXCEPTION 'Duplicate buyer-scoped MCP idempotency keys exist; reconcile records before applying migration 030';
 END IF;
END $$;

ALTER TABLE marketplace_mcp_call_idempotency
 ALTER COLUMN customer_id SET NOT NULL;

ALTER TABLE marketplace_mcp_call_idempotency
 DROP CONSTRAINT IF EXISTS marketplace_mcp_call_idempotency_buyer_api_key_id_key_hash_key;

CREATE UNIQUE INDEX IF NOT EXISTS marketplace_mcp_call_idempotency_customer_key_uq
 ON marketplace_mcp_call_idempotency(customer_id,key_hash);
