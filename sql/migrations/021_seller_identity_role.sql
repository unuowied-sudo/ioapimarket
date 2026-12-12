-- Dedicated seller identity role; seller users remain separate from buyer customer identities.
ALTER TABLE admin_users DROP CONSTRAINT IF EXISTS admin_users_role_check;
ALTER TABLE admin_users
 ADD CONSTRAINT admin_users_role_check
 CHECK (role IN ('owner','admin','operator','viewer','seller'));
CREATE INDEX IF NOT EXISTS admin_users_active_role_idx
 ON admin_users(role,is_active);
