/**
 * Seller (developer) profiles for owner/admin review.
 * A Seller cannot add a payout wallet until its profile is verified, so new
 * profiles must be visible to the reviewer. Read-only; never selects secrets.
 */
// Sellers may register and prove their own crypto payout wallet before identity review; payouts still require a verified Seller.
export const SELLER_WALLET_ONBOARDING_STATUSES = new Set(['unverified', 'pending', 'verified']);

export const SELLER_PROFILE_STATUSES = ['unverified', 'pending', 'verified', 'rejected', 'suspended'];

export async function listSellerProfiles(pool, { status, limit = 50 } = {}) {
  const safeLimit = Math.min(Math.max(Number.parseInt(limit, 10) || 50, 1), 200);
  const filter = SELLER_PROFILE_STATUSES.includes(status) ? status : null;
  const { rows } = await pool.query(
    `SELECT p.id, p.legal_name, p.display_name, p.technical_email, p.verification_status,
            p.verification_notes, p.created_at, u.email AS account_email, u.is_active,
            COALESCE((SELECT json_agg(json_build_object('id',d.id,'provider',d.provider,'masked',d.payout_identifier_masked,'status',d.status,
                       'label',d.label,'proofMethod',d.ownership_proof_method,
                       'proved',(d.ownership_proof_method IN ('wallet_signature','verification_transfer') AND d.ownership_proof_verified_at IS NOT NULL)) ORDER BY d.created_at)
                        FROM marketplace_payout_destinations d
                       WHERE d.beneficiary_type='developer' AND d.beneficiary_id=p.id AND d.destination_kind='crypto' AND d.status IN ('pending','verified')),'[]'::json) AS wallets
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
    createdAt: r.created_at,
    wallets: Array.isArray(r.wallets) ? r.wallets : []
  }));
}

/**
 * One-step owner/admin approval: verify the Seller and connect every crypto wallet the Seller
 * proved with a signed ownership challenge. PayPal and bank destinations still need evidence review.
 * Runs on a client inside the caller's transaction.
 */
export async function approveSellerAndConnectWallets(client, { profileId, actorId, note = null }) {
  const profile = (await client.query(
    `SELECT p.id, p.verification_status FROM developer_profiles p
       JOIN admin_users u ON u.id = p.owner_user_id AND u.role = 'seller'
      WHERE p.id = $1 FOR UPDATE OF p`, [profileId])).rows[0];
  if (!profile) return { status: 404, error: 'Seller profile not found' };
  if (!SELLER_WALLET_ONBOARDING_STATUSES.has(profile.verification_status)) return { status: 409, error: 'Rejected or suspended Sellers must be reviewed individually' };
  await client.query(
    `UPDATE developer_profiles SET verification_status = 'verified', verification_notes = COALESCE($2, verification_notes), updated_at = now() WHERE id = $1`,
    [profile.id, note || null]);
  const wallets = (await client.query(
    `UPDATE marketplace_payout_destinations SET status = 'verified', updated_at = now()
      WHERE beneficiary_type = 'developer' AND beneficiary_id = $1 AND destination_kind = 'crypto' AND status = 'pending'
        AND ownership_proof_method = 'wallet_signature' AND ownership_proof_verified_at IS NOT NULL
      RETURNING id, provider, payout_identifier_masked`, [profile.id])).rows;
  await client.query(
    `INSERT INTO audit_events(actor_id, action, resource_type, resource_id, metadata) VALUES($1, 'publisher.profile_reviewed', 'developer_profile', $2, $3::jsonb)`,
    [actorId, profile.id, JSON.stringify({ decision: 'verified', via: 'approve_and_connect', previousStatus: profile.verification_status, note: note || null })]);
  for (const w of wallets) {
    await client.query(
      `INSERT INTO audit_events(actor_id, action, resource_type, resource_id, metadata) VALUES($1, 'billing.payout_destination_reviewed', 'payout_destination', $2, $3::jsonb)`,
      [actorId, w.id, JSON.stringify({ decision: 'verified', via: 'approve_and_connect', proofMethod: 'wallet_signature', sellerProfileId: profile.id })]);
  }
  return { id: profile.id, verification_status: 'verified', connectedWallets: wallets };
}
