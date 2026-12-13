const isHttpsOrigin = value => {
  try { const url = new URL(value); return url.protocol === 'https:' && url.origin === value; }
  catch { return false; }
};

export function getRuntimeConfig(env = process.env) {
  const production = env.NODE_ENV === 'production';
  const port = Number(env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be an integer from 1 to 65535');
  const hopsText = env.TRUST_PROXY_HOPS || '0';
  if (!/^(0|[1-5])$/.test(hopsText)) throw new Error('TRUST_PROXY_HOPS must be an integer from 0 to 5');
  const trustProxyHops = Number(hopsText);
  const origins = (env.CORS_ORIGINS || '').split(',').map(x => x.trim()).filter(Boolean);
  if (production) {
    if (!env.DATABASE_URL) throw new Error('DATABASE_URL is required in production');
    if (env.DATABASE_SSL !== 'true') throw new Error('DATABASE_SSL=true is required in production');
    if (!origins.length || origins.some(origin => !isHttpsOrigin(origin))) throw new Error('CORS_ORIGINS must contain explicit HTTPS origins only in production');
    let publicUrl;
    try { publicUrl = new URL(env.APP_PUBLIC_URL || ''); } catch { throw new Error('APP_PUBLIC_URL must be a valid HTTPS URL in production'); }
    if (publicUrl.protocol !== 'https:' || publicUrl.username || publicUrl.password || publicUrl.hash) throw new Error('APP_PUBLIC_URL must be a credential-free HTTPS URL in production');
    if (env.TRUST_PROXY === 'true') throw new Error('TRUST_PROXY=true is unsafe; configure a bounded TRUST_PROXY_HOPS value');
    if (typeof env.OWNER_EMAIL !== 'string' || !/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(env.OWNER_EMAIL.trim())) throw new Error('OWNER_EMAIL must be a valid email address in production');
  }
  return { production, ownerEmail: String(env.OWNER_EMAIL || '').trim().toLowerCase(), port, host: env.HOST || (production ? '0.0.0.0' : '127.0.0.1'), origins, trustProxyHops };
}
