/**
 * Parse request cookies defensively. Malformed percent-encoding must never
 * crash a request, and the first occurrence wins to avoid duplicate-cookie
 * ambiguity (for example, host-only vs parent-domain cookie collisions).
 */
export function parseCookies(header = '') {
  const cookies = Object.create(null);
  for (const part of String(header || '').split(';')) {
    const item = part.trim();
    if (!item) continue;
    const separator = item.indexOf('=');
    if (separator <= 0) continue;
    const name = item.slice(0, separator).trim();
    if (!name || Object.hasOwn(cookies, name)) continue;
    const rawValue = item.slice(separator + 1).trim();
    try {
      cookies[name] = decodeURIComponent(rawValue);
    } catch {
      // Keep malformed values inert; authentication/CSRF comparisons will fail closed.
      cookies[name] = rawValue;
    }
  }
  return cookies;
}

export function trustedRequestOrigin(origin, publicUrl) {
  if (typeof origin !== 'string' || !origin || typeof publicUrl !== 'string' || !publicUrl) return false;
  try {
    const expected = new URL(publicUrl);
    const secureOrigin = expected.protocol === 'https:';
    const localDevelopmentOrigin = expected.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(expected.hostname);
    return (secureOrigin || localDevelopmentOrigin) && origin === expected.origin;
  } catch {
    return false;
  }
}
