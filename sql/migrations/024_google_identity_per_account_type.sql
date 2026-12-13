-- Allow one verified Google identity to maintain separate Buyer and Seller accounts.
-- Each portal still resolves only the account for the role explicitly selected by the user.
DROP INDEX IF EXISTS marketplace_auth_identity_subject_uq;

CREATE UNIQUE INDEX IF NOT EXISTS marketplace_auth_identity_role_subject_uq
  ON marketplace_auth_identities(provider,subject,account_type);
