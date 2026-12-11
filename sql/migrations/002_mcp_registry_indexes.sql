-- Apply after the initial schema.sql.
CREATE INDEX IF NOT EXISTS mcp_connections_created_at_idx ON mcp_connections (created_at DESC);
CREATE INDEX IF NOT EXISTS mcp_tool_permissions_connection_idx ON mcp_tool_permissions (connection_id);
ALTER TABLE mcp_connections ADD COLUMN IF NOT EXISTS last_connected_at timestamptz;
ALTER TABLE mcp_connections ADD COLUMN IF NOT EXISTS last_error_at timestamptz;
