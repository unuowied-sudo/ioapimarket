/**
 * Seller (developer) profiles for owner/admin review.
 * A Seller cannot add a payout wallet until its profile is verified, so new
 * profiles must be visible to the reviewer. Read-only; never selects secrets.
 */
export const SELLER_PROFILE_STATUSES = ['unverified', 'pending', 'verified', 'rejected', 'suspended'];

export async function listSellerProfiles(pool, { status, limit = 50 } = {}) {
  const safeLimit = Math.min(Math.max(Number.parseInt(limit, 10) || 50, 1), 200);
  const filter = SELLER_PROFILE_STATUSES.includes(status) ? status : null;
  const { rows } = await pool.query(
    `SELECT p.id, p.legal_name, p.display_name, p.technical_email, p.verification_status,
            p.verification_notes, p.created_at, u.email AS account_email, u.is_active
       FROM developer_profiles p
       JOIN admin_users u ON u.id = p.owner_user_id
      WHERE u.role = 'seller' AND ($1::text IS NULL OR p.verification_status = $1)
      ORDER BY (p.verification_status IN ('unverified','pending')) DESC, p.created_at DESC
      LIMIT $2`,
    [filter, safeLimit]
  );
  return rows.map(r => ({
    id: r.id,
    legalName: r.legal_name,
    displayName: r.display_name,
    technicalEmail: r.technical_email,
    accountEmail: r.account_email,
    active: r.is_active,
    status: r.verification_status,
    notes: r.verification_notes || null,
    createdAt: r.created_at
  }));
}
