ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS platform text;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS external_channel_id text;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS scheduled_at timestamptz;
ALTER TABLE channel_permissions ADD COLUMN IF NOT EXISTS verification_method text
  CHECK (verification_method IN ('telegram_api','admin_attestation','partner_contract'));
CREATE INDEX IF NOT EXISTS campaigns_platform_channel_idx
  ON campaigns(platform, external_channel_id);

ALTER TABLE channel_permissions ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
