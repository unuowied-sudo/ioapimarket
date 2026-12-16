import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import { Agent, fetch as undiciFetch } from 'undici';

function isPrivateIPv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = parts;
  return a === 0 || a === 10 || a === 127 || a >= 224
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99)))
    || (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100)))
    || (a === 203 && b === 0 && c === 113)
    || (a === 255 && b === 255 && c === 255);
}

function ipv6ToBigInt(input) {
  let address = input.toLowerCase().split('%')[0];
  if (address.includes('.')) {
    const separator = address.lastIndexOf(':');
    const octets = address.slice(separator + 1).split('.').map(Number);
    if (octets.length !== 4 || octets.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const high = ((octets[0] << 8) | octets[1]).toString(16);
    const low = ((octets[2] << 8) | octets[3]).toString(16);
    address = address.slice(0, separator) + ':' + high + ':' + low;
  }
  const halves = address.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - left.length - right.length;
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) return null;
  const groups = [...left, ...Array(missing).fill('0'), ...right];
  if (groups.length !== 8 || groups.some(g => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return BigInt('0x' + groups.map(group => group.padStart(4, '0')).join(''));
}

function isPrivateIPv6(ip) {
  const value = ipv6ToBigInt(ip);
  if (value === null) return true;
  // Only global-unicast space (2000::/3) is accepted for remote MCP hosts.
  if ((value >> 125n) !== 1n) return true;
  // Exclude non-global special-purpose, documentation, transition and translation ranges.
  const first32 = value >> 96n;
  if (first32 >= 0x20010000n && first32 <= 0x200101ffn) return true; // 2001:0000::/23 IETF special-purpose allocations
  if (first32 === 0x20010db8n) return true; // 2001:db8::/32 documentation
  if ((value >> 112n) === 0x2002n) return true; // 2002::/16 (6to4)
  if ((value >> 108n) === 0x3fff0n) return true; // 3fff::/20 documentation
  if ((value >> 32n) === 0x64ff9b000000000000000000n) return true; // 64:ff9b::/96
  if ((value >> 80n) === 0x64ff9b0001n) return true; // 64:ff9b:1::/48
  return false;
}

const isNonPublicIP = ip => isIP(ip) === 4 ? isPrivateIPv4(ip) : isIP(ip) === 6 ? isPrivateIPv6(ip) : true;

/**
 * Host policy for Seller-supplied APIs and MCP servers: an explicit operator allowlist when one is
 * configured, otherwise any public HTTPS host (no manual allowlisting per Seller).
 */
export function sellerHostPolicy(value) {
  const configured = String(value || '').trim();
  return configured || '*';
}

export function validateSecretEnvName(name) {
  return typeof name === 'string' && /^MCP_SECRET_[A-Z0-9_]{1,64}$/.test(name);
}

export function validateRemoteEndpoint(value, allowlist = '') {
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol)) return { ok: false, error: 'Only HTTP(S) endpoints are permitted' };
    if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
      return { ok: false, error: 'HTTPS is required for non-local MCP endpoints' };
    }
    if (url.username || url.password || url.hash) return { ok: false, error: 'Endpoint credentials and fragments are not permitted' };
    const hosts = allowlist.split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
    // '*' admits any public HTTPS host; DNS answers are still checked and pinned to public
    // addresses by createPinnedFetch/assertPublicEndpoint before any request is sent.
    const anyPublicHost = hosts.length === 1 && hosts[0] === '*';
    if (anyPublicHost && url.protocol !== 'https:') return { ok: false, error: 'HTTPS is required' };
    if (anyPublicHost && (url.hostname === 'localhost' || url.hostname.endsWith('.localhost') || url.hostname.endsWith('.local') || url.hostname.endsWith('.internal') || !url.hostname.includes('.'))) return { ok: false, error: 'Endpoint must be a public internet hostname' };
    if (!anyPublicHost && !hosts.includes(url.hostname.toLowerCase())) return { ok: false, error: 'Endpoint hostname is not allowlisted' };
    const ip = url.hostname.replace(/^\[|\]$/g, '');
    if (isIP(ip) && isNonPublicIP(ip)) return { ok: false, error: 'Private or reserved IP addresses are not permitted' };
    return { ok: true, url };
  } catch {
    return { ok: false, error: 'Invalid endpoint URL' };
  }
}

export async function assertPublicEndpoint(value, allowlist = '') {
  const result = validateRemoteEndpoint(value, allowlist);
  if (!result.ok) throw new Error(result.error);
  const host = result.url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) return result.url;
  const records = await lookup(host, { all: true, verbatim: true });
  if (!records.length || records.some(record => isNonPublicIP(record.address))) {
    throw new Error('Endpoint resolves to a private or reserved network address');
  }
  return result.url;
}


/**
 * Create a fetch implementation whose TCP lookup is pinned to the exact
 * public DNS answers validated before the request. The URL hostname remains
 * unchanged, so Undici still performs normal TLS certificate/SNI validation.
 * Redirects are rejected; callers must explicitly register the final URL.
 */
export async function createPinnedFetch(value, allowlist = '', { resolver = lookup, fetchImpl = undiciFetch } = {}) {
  const endpoint = validateRemoteEndpoint(value, allowlist);
  if (!endpoint.ok) throw new Error(endpoint.error);
  const host = endpoint.url.hostname.replace(/^\[|\]$/g, '');
  let records;
  if (isIP(host)) {
    records = [{ address: host, family: isIP(host) }];
    if (isNonPublicIP(host)) throw new Error('Private or reserved IP addresses are not permitted');
  } else {
    records = await resolver(host, { all: true, verbatim: true });
    if (!records.length || records.some(record => isNonPublicIP(record.address))) {
      throw new Error('Endpoint resolves to a private or reserved network address');
    }
  }
  const pinned = records.map(record => ({ address: record.address, family: record.family }));
  let cursor = 0;
  const dispatcher = new Agent({
    connect: {
      lookup(hostname, options, callback) {
        if (String(hostname).toLowerCase() !== host.toLowerCase()) {
          const error = new Error('Outbound hostname does not match the pinned endpoint');
          error.code = 'MCP_HOST_MISMATCH';
          callback(error);
          return;
        }
        const requestedFamily = Number(options?.family || 0);
        const candidates = requestedFamily ? pinned.filter(record => record.family === requestedFamily) : pinned;
        if (!candidates.length) {
          const error = new Error('No pinned DNS address matches the requested address family');
          error.code = 'MCP_DNS_FAMILY_UNAVAILABLE';
          callback(error);
          return;
        }
        const selected = candidates[cursor++ % candidates.length];
        if (options?.all) callback(null, candidates);
        else callback(null, selected.address, selected.family);
      }
    }
  });
  return {
    url: endpoint.url,
    fetch(input, init = {}) {
      const inputUrl = typeof input === 'string' || input instanceof URL ? String(input) : (input && typeof input.url === 'string' ? input.url : String(input));
      const requestUrl = new URL(inputUrl);
      if (requestUrl.origin !== endpoint.url.origin || requestUrl.hostname.toLowerCase() !== endpoint.url.hostname.toLowerCase()) {
        throw new Error('Outbound request escaped the pinned endpoint origin');
      }
      return fetchImpl(input, { ...init, redirect: 'error', dispatcher });
    },
    async close() {
      await dispatcher.close();
    }
  };
}
