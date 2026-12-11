CREATE TABLE IF NOT EXISTS mcp_tool_approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL REFERENCES mcp_connections(id) ON DELETE CASCADE,
  tool_name text NOT NULL,
  arguments jsonb NOT NULL DEFAULT '{}'::jsonb,
  permission text NOT NULL CHECK (permission IN ('read','draft','publish','admin')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','executing','executed','failed')),
  requested_by uuid NOT NULL REFERENCES admin_users(id),
  reviewed_by uuid REFERENCES admin_users(id),
  review_note text,
  result jsonb,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  executed_at timestamptz
);
CREATE INDEX IF NOT EXISTS mcp_tool_approvals_queue_idx ON mcp_tool_approvals(status, created_at DESC);
CREATE INDEX IF NOT EXISTS mcp_tool_approvals_connection_idx ON mcp_tool_approvals(connection_id, created_at DESC);
