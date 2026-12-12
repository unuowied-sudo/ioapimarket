ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS dispatch_status text NOT NULL DEFAULT 'pending'
 CHECK(dispatch_status IN ('pending','claimed','published','failed'));
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS dispatch_claimed_at timestamptz;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS dispatch_claimed_by text;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS dispatch_token_hash text;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS external_message_id text;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS external_message_url text;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS publication_error text;
CREATE INDEX IF NOT EXISTS campaigns_telegram_dispatch_idx
 ON campaigns(approved_at) WHERE status='approved' AND platform='telegram' AND dispatch_status IN ('pending','claimed');

ALTER TABLE integration_webhook_events ADD COLUMN IF NOT EXISTS response jsonb;
