/**
 * Provision the configured Owner without promoting an existing Admin/Seller.
 * The advisory transaction lock makes first-boot provisioning safe across replicas.
 */
export async function bootstrapOwner({ pool, ownerEmail, bootstrapEmail, bootstrapPassword, hashPassword }) {
  const email = String(bootstrapEmail || '').trim().toLowerCase();
  const configuredOwner = String(ownerEmail || '').trim().toLowerCase();
  const hasEmail = Boolean(email);
  const hasPassword = typeof bootstrapPassword === 'string' && bootstrapPassword.length > 0;

  if (!hasEmail && !hasPassword) return { status: 'not_configured' };
  if (!hasEmail || !hasPassword) throw new Error('BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD must be configured together.');
  if (!configuredOwner || email !== configuredOwner) throw new Error('BOOTSTRAP_ADMIN_EMAIL must match OWNER_EMAIL when bootstrapping the Owner account.');
  if (typeof hashPassword !== 'function') throw new Error('Owner password hashing is unavailable.');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('ioapimarket-owner-bootstrap'))");
    const { rows } = await client.query(
      "SELECT id,email,role,is_active FROM admin_users WHERE lower(email)=lower($1) OR role='owner' ORDER BY id FOR UPDATE",
      [configuredOwner]
    );

    const matching = rows.find(row => String(row.email).toLowerCase() === configuredOwner);
    const otherOwners = rows.filter(row => row.role === 'owner' && String(row.email).toLowerCase() !== configuredOwner);

    if (otherOwners.length) throw new Error('A different Owner identity already exists; reconcile the Owner account before bootstrap.');
    if (matching?.role === 'owner') {
      if (!matching.is_active) throw new Error('The configured Owner account is inactive; reactivate it through a controlled recovery process.');
      await client.query('COMMIT');
      return { status: 'already_provisioned' };
    }
    if (matching) throw new Error('OWNER_EMAIL is already assigned to a non-Owner account; secure account reconciliation is required.');

    const passwordHash = await hashPassword(bootstrapPassword);
    await client.query(
      "INSERT INTO admin_users(email,password_hash,role) VALUES($1,$2,'owner')",
      [configuredOwner, passwordHash]
    );
    await client.query('COMMIT');
    return { status: 'created' };
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch {}
    throw error;
  } finally {
    client.release();
  }
}
