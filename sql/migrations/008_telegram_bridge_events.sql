CREATE TABLE IF NOT EXISTS integration_webhook_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 source text NOT NULL CHECK(source IN ('telegram')),
 event_id text NOT NULL CHECK(length(event_id) BETWEEN 8 AND 128),
 event_type text NOT NULL,
 payload_hash char(64) NOT NULL,
 received_at timestamptz NOT NULL DEFAULT now(),
 processed_at timestamptz,
 UNIQUE(source,event_id)
);
CREATE INDEX IF NOT EXISTS integration_webhook_events_received_idx ON integration_webhook_events(received_at DESC);
