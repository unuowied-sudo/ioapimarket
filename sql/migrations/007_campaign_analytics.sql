CREATE TABLE IF NOT EXISTS campaign_metrics (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 campaign_id uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
 metric_date date NOT NULL,
 source text NOT NULL DEFAULT 'manual' CHECK(source IN ('manual','telegram','discord','x','mcp')),
 impressions bigint NOT NULL DEFAULT 0 CHECK(impressions>=0),
 clicks bigint NOT NULL DEFAULT 0 CHECK(clicks>=0),
 reactions bigint NOT NULL DEFAULT 0 CHECK(reactions>=0),
 comments bigint NOT NULL DEFAULT 0 CHECK(comments>=0),
 leads bigint NOT NULL DEFAULT 0 CHECK(leads>=0),
 conversions bigint NOT NULL DEFAULT 0 CHECK(conversions>=0),
 spend numeric(16,2) NOT NULL DEFAULT 0 CHECK(spend>=0),
 revenue numeric(16,2) NOT NULL DEFAULT 0 CHECK(revenue>=0),
 currency char(3) NOT NULL DEFAULT 'USD' CHECK(currency ~ '^[A-Z]{3}$'),
 notes text,
 created_by uuid NOT NULL REFERENCES admin_users(id),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(campaign_id,metric_date,source),
 CHECK(impressions=0 OR clicks<=impressions),
 CHECK(clicks=0 OR conversions<=clicks)
);
CREATE INDEX IF NOT EXISTS campaign_metrics_date_idx ON campaign_metrics(metric_date DESC);
CREATE INDEX IF NOT EXISTS campaign_metrics_campaign_idx ON campaign_metrics(campaign_id,metric_date DESC);
