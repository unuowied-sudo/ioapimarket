const blockedHost = (host) => {
  const value = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (value === 'localhost' || value.endsWith('.localhost') || value.endsWith('.local') || value === '::1') return true;
  if (/^(\d{1,3}\.){3}\d{1,3}$/.test(value)) {
    const octets = value.split('.').map(Number);
    if (octets.some(n => n > 255)) return true;
    const [a,b] = octets;
    return a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  return value.includes(':') || value === '0.0.0.0';
};

export function validateRemoteEndpoint(endpoint, allowlistRaw) {
  let url;
  try { url = new URL(endpoint); } catch { return { ok: false, error: 'Endpoint must be a valid HTTPS URL' }; }
  if (url.protocol !== 'https:') return { ok: false, error: 'Remote MCP endpoints must use HTTPS' };
  if (url.username || url.password) return { ok: false, error: 'Credentials must not be embedded in endpoint URLs' };
  if (url.hash) return { ok: false, error: 'Endpoint URL fragments are not allowed' };
  if (blockedHost(url.hostname)) return { ok: false, error: 'Local, private and IP-literal hosts are blocked' };
  const allowlist = allowlistRaw.split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
  if (!allowlist.length) return { ok: false, error: 'MCP_ALLOWED_HOSTS must explicitly allow the remote hostname' };
  if (!allowlist.includes(url.hostname.toLowerCase())) return { ok: false, error: 'Remote hostname is not in MCP_ALLOWED_HOSTS' };
  return { ok: true };
}

export function validateSecretEnvName(name) {
  return typeof name === 'string' && /^MCP_SECRET_[A-Z0-9_]{1,64}$/.test(name);
}
