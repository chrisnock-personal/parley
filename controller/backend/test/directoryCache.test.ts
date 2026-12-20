// Issue #81: a directory-user change must tell pbx-core to drop its 15 s HA1
// cache, so an old password fails on the very next REGISTER.
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

// The modules below read config at import time, so set its secrets first and
// import them inside the test (no Postgres is contacted).
Object.assign(process.env, {
  JWT_SECRET: 'x'.repeat(40), ADMIN_PASSWORD: 'x'.repeat(16),
  PGPASSWORD: 'x'.repeat(16), INTERNAL_API_TOKEN: 'x'.repeat(32),
});

const USER = {
  id: 'u1', name: 'Desk', extension: '1001', enabled: true, siprec_enabled: false,
  created_at: '2026-01-01', updated_at: '2026-01-01',
};

test('a password reset notifies pbx-core for that extension', async (t) => {
  t.after(() => mock.restoreAll());
  const pool = await import('../src/db/pool');
  const { resetPassword } = await import('../src/services/directoryUserService');
  mock.method(pool, 'queryOne', async () => USER);
  const calls: [string, unknown[] | undefined][] = [];
  mock.method(pool, 'query', async (sql: string, params?: unknown[]) => {
    calls.push([sql, params]);
    return { rowCount: 1, rows: [] };
  });
  await resetPassword('u1', 'new-password-1');
  const [sql, params] = calls.at(-1)!;
  assert.match(sql, /pg_notify\('intercom_directory_changes'/);
  assert.deepEqual(params, ['1001']);
});
