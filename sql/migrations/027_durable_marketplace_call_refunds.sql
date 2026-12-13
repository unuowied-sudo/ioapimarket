-- Durable, idempotent refund recovery for failed metered Skill calls.
CREATE TABLE IF NOT EXISTS marketplace_call_refund_jobs (
 usage_id uuid PRIMARY KEY REFERENCES marketplace_buyer_tool_usage(id) ON DELETE RESTRICT,
 entitlement_id uuid NOT NULL REFERENCES api_purchase_entitlements(id) ON DELETE RESTRICT,
 wallet_account_id uuid NOT NULL REFERENCES marketplace_billing_accounts(id) ON DELETE RESTRICT,
 seller_account_id uuid NOT NULL REFERENCES marketplace_billing_accounts(id) ON DELETE RESTRICT,
 platform_account_id uuid NOT NULL REFERENCES marketplace_billing_accounts(id) ON DELETE RESTRICT,
 amount_minor numeric(20,0) NOT NULL CHECK(amount_minor>0),
 platform_fee_minor numeric(20,0) NOT NULL CHECK(platform_fee_minor>=0),
 developer_earning_minor numeric(20,0) NOT NULL CHECK(developer_earning_minor>=0),
 currency text NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
 status text NOT NULL DEFAULT 'awaiting_result'
  CHECK(status IN ('awaiting_result','pending','completed','not_required','manual_review')),
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0),
 next_attempt_at timestamptz NOT NULL DEFAULT now(),
 last_error text,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(platform_fee_minor+developer_earning_minor=amount_minor)
);
CREATE INDEX IF NOT EXISTS marketplace_call_refund_jobs_due_idx
 ON marketplace_call_refund_jobs(next_attempt_at,created_at)
 WHERE status='pending';
CREATE INDEX IF NOT EXISTS marketplace_call_refund_jobs_review_idx
 ON marketplace_call_refund_jobs(created_at DESC)
 WHERE status IN ('awaiting_result','manual_review');
