export const PERMISSIONS = Object.freeze(['read', 'draft', 'publish', 'admin']);
const ROLE_LEVEL = Object.freeze({ viewer: 0, operator: 1, admin: 2, owner: 3 });
const PERMISSION_LEVEL = Object.freeze({ read: 1, draft: 1, publish: 2, admin: 3 });

export function canRequestTool(role, permission) {
  return PERMISSIONS.includes(permission)
    && (ROLE_LEVEL[role] ?? -1) >= (PERMISSION_LEVEL[permission] ?? Infinity);
}
export function requiresHumanApproval(permission, configured = true) {
  return permission === 'publish' || permission === 'admin' || configured !== false;
}
export function validateToolRequest(toolName, args) {
  if (typeof toolName !== 'string' || !/^[a-zA-Z0-9_.-]{1,128}$/.test(toolName)) return { ok: false, error: 'Invalid tool name' };
  if (!args || typeof args !== 'object' || Array.isArray(args)) return { ok: false, error: 'Tool arguments must be a JSON object' };
  let encoded;
  try { encoded = JSON.stringify(args); } catch { return { ok: false, error: 'Tool arguments must be JSON serializable' }; }
  if (Buffer.byteLength(encoded, 'utf8') > 64 * 1024) return { ok: false, error: 'Tool arguments exceed 64 KB' };
  const sensitiveKey = /^(authorization|password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|private[_-]?key)$/i;
  const scan = (value, depth = 0) => {
    if (depth > 12) return false;
    if (!value || typeof value !== 'object') return true;
    return Object.entries(value).every(([key, child]) => !sensitiveKey.test(key) && scan(child, depth + 1));
  };
  if (!scan(args)) return { ok: false, error: 'Do not pass credentials in tool arguments; configure secrets through the MCP secret reference' };
  return { ok: true };
}

export function canReadMcpRegistry(role) { return ['owner','admin','operator'].includes(role); }
