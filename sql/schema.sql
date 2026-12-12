-- PostgreSQL foundation. Apply with a migration tool in controlled environments.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS admin_users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('owner', 'admin', 'operator', 'viewer', 'seller')),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS mcp_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  transport text NOT NULL CHECK (transport IN ('streamable-http', 'sse', 'stdio')),
  endpoint text,
  secret_ref text,
  enabled boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'registered',
  created_by uuid REFERENCES admin_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS mcp_tool_permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL REFERENCES mcp_connections(id) ON DELETE CASCADE,
  tool_name text NOT NULL,
  permission text NOT NULL CHECK (permission IN ('read', 'draft', 'publish', 'admin')),
  requires_approval boolean NOT NULL DEFAULT true,
  UNIQUE (connection_id, tool_name)
);

CREATE TABLE IF NOT EXISTS campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  objective text,
  channel text,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'pending_approval', 'approved', 'scheduled', 'published', 'rejected', 'failed')),
  content text NOT NULL DEFAULT '',
  created_by uuid REFERENCES admin_users(id),
  approved_by uuid REFERENCES admin_users(id),
  approved_at timestamptz,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS channel_permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  platform text NOT NULL,
  external_channel_id text NOT NULL,
  display_name text NOT NULL,
  permission_status text NOT NULL DEFAULT 'unknown'
    CHECK (permission_status IN ('unknown', 'bot_admin', 'partner_authorized', 'not_authorized')),
  verified_at timestamptz,
  verification_method text CHECK (verification_method IN ('telegram_api','admin_attestation','partner_contract')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (platform, external_channel_id)
);

CREATE TABLE IF NOT EXISTS approval_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES admin_users(id),
  action text NOT NULL CHECK (action IN ('submitted', 'approved', 'rejected', 'published')),
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS audit_events (
  id bigserial PRIMARY KEY,
  actor_id uuid REFERENCES admin_users(id),
  action text NOT NULL,
  resource_type text NOT NULL,
  resource_id text,
  request_id text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_events_created_at_idx ON audit_events (created_at DESC);
CREATE INDEX IF NOT EXISTS campaigns_status_created_idx ON campaigns (status, created_at DESC);
