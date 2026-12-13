import test from 'node:test';
import assert from 'node:assert/strict';
import { bootstrapOwner } from '../src/owner-bootstrap.js';

function mockPool(rows = []) {
  const calls = [];
  const client = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.startsWith('SELECT id,email,role,is_active')) return { rows };
      return { rows: [] };
    },
    release() { calls.push({ sql: 'RELEASE' }); }
  };
  return { calls, async connect() { return client; } };
}
const base = {
  ownerEmail: 'owner@example.com',
  bootstrapEmail: ' OWNER@example.com ',
  bootstrapPassword: 'a-strong-bootstrap-password',
  hashPassword: async value => 'hashed:' + value
};

test('does not connect to the database when bootstrap credentials are absent', async () => {
  let connected = false;
  const pool = { async connect() { connected = true; } };
  assert.deepEqual(await bootstrapOwner({ pool, ownerEmail: base.ownerEmail }), { status: 'not_configured' });
  assert.equal(connected, false);
});

test('requires bootstrap email and password as a pair', async () => {
  const pool = mockPool();
  await assert.rejects(bootstrapOwner({ ...base, bootstrapPassword: '' , pool }), /configured together/);
  await assert.rejects(bootstrapOwner({ ...base, bootstrapEmail: '', pool }), /configured together/);
  assert.equal(pool.calls.length, 0);
});

test('requires bootstrap email to match the canonical Owner email', async () => {
  const pool = mockPool();
  await assert.rejects(bootstrapOwner({ ...base, bootstrapEmail: 'other@example.com', pool }), /must match OWNER_EMAIL/);
  assert.equal(pool.calls.length, 0);
});

test('creates the canonical Owner even when a separate Admin already exists', async () => {
  const pool = mockPool([{ id: 'admin-1', email: 'admin@example.com', role: 'admin', is_active: true }]);
  const result = await bootstrapOwner({ ...base, pool });
  assert.deepEqual(result, { status: 'created' });
  const insert = pool.calls.find(call => call.sql?.startsWith('INSERT INTO admin_users'));
  assert.deepEqual(insert.params, ['owner@example.com', 'hashed:a-strong-bootstrap-password']);
  assert.ok(pool.calls.some(call => call.sql?.includes('pg_advisory_xact_lock')));
  assert.ok(pool.calls.some(call => call.sql === 'COMMIT'));
});

test('does not re-create an already active canonical Owner or reset its password', async () => {
  const pool = mockPool([{ id: 'owner-1', email: 'owner@example.com', role: 'owner', is_active: true }]);
  let hashed = false;
  const result = await bootstrapOwner({ ...base, pool, hashPassword: async () => { hashed = true; return 'unused'; } });
  assert.deepEqual(result, { status: 'already_provisioned' });
  assert.equal(hashed, false);
  assert.equal(pool.calls.some(call => call.sql?.startsWith('INSERT INTO admin_users')), false);
});

test('fails closed when the configured email belongs to a non-Owner', async () => {
  const pool = mockPool([{ id: 'admin-1', email: 'owner@example.com', role: 'admin', is_active: true }]);
  await assert.rejects(bootstrapOwner({ ...base, pool }), /non-Owner account/);
  assert.ok(pool.calls.some(call => call.sql === 'ROLLBACK'));
});

test('fails closed when a different Owner identity already exists', async () => {
  const pool = mockPool([{ id: 'owner-2', email: 'other@example.com', role: 'owner', is_active: true }]);
  await assert.rejects(bootstrapOwner({ ...base, pool }), /different Owner identity/);
});

test('fails closed for an inactive canonical Owner', async () => {
  const pool = mockPool([{ id: 'owner-1', email: 'owner@example.com', role: 'owner', is_active: false }]);
  await assert.rejects(bootstrapOwner({ ...base, pool }), /inactive/);
});
