import pg from 'pg';
const {Pool}=pg;
export const pool=process.env.DATABASE_URL?new Pool({connectionString:process.env.DATABASE_URL,max:10,idleTimeoutMillis:30000,connectionTimeoutMillis:5000,ssl:process.env.DATABASE_SSL==='true'?{rejectUnauthorized:true}:undefined}):null;
export async function initDatabase(){if(!pool)return false;await pool.query('SELECT 1');await pool.query(`CREATE TABLE IF NOT EXISTS admin_sessions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,token_hash char(64) NOT NULL UNIQUE,expires_at timestamptz NOT NULL,created_at timestamptz NOT NULL DEFAULT now())`);await pool.query('CREATE INDEX IF NOT EXISTS admin_sessions_expiry_idx ON admin_sessions(expires_at)');return true;}
