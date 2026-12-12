-- HMAC-authenticated payment callback processing metadata.
ALTER TABLE marketplace_payment_webhook_events
 ADD COLUMN IF NOT EXISTS event_type text,
 ADD COLUMN IF NOT EXISTS processed_at timestamptz,
 ADD COLUMN IF NOT EXISTS processing_status text NOT NULL DEFAULT 'received'
  CHECK(processing_status IN ('received','processed','rejected'));
CREATE INDEX IF NOT EXISTS marketplace_payment_webhook_events_status_idx
 ON marketplace_payment_webhook_events(processing_status,received_at DESC);
