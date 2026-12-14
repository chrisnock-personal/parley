// Issue #72 follow-up (Stamp's review of #73): a started login lock must reach
// the audit_log table of a real Postgres. This drives the real console and
// client login routes and the real audit() service, with no audit stub, and
// reads the row back. It fails if audit_log.entity_id (a UUID column) gets an
// email or extension, because the insert is then refused and audit() only logs.
//
// Needs a migrated database, so it is off unless PG_TEST=1. Point the PG*
// settings at it (config.ts reads them, and the JWT/ADMIN/INTERNAL secrets
// must be set as for the app). Migrations 001 to 021 are enough for audit_log.
//   PG_TEST=1 node --test test/loginLockoutAudit.test.js
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const crypto = require('node:crypto');

const NIL_UUID = '00000000-0000-0000-0000-000000000000';
const skip = process.env.PG_TEST === '1' ? false : 'set PG_TEST=1 and the PG* settings of a migrated Postgres';

require('ts-node').register({ compilerOptions: { module: 'commonjs' }, transpileOnly: true });

const src = (rel) => path.resolve(__dirname, '..', 'src', rel);

// Only the credential checks are stubbed. The audit service, the pool and the
// throttle are the real modules.
function stub(rel, overrides) {
  const filename = src(rel);
  require(filename);
  Object.assign(require.cache[filename].exports, overrides);
}

const rejectSignIn = async () => {
  throw Object.assign(new Error('Invalid credentials'), { statusCode: 401 });
};

let server;
let base;
let pool;

before(async () => {
  if (skip) return;
  stub('services/userService.ts', { authenticate: rejectSignIn });
  stub('services/directoryUserService.ts', { authenticateDirectoryUser: rejectSignIn });

  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/v1/auth', require('../src/routes/auth.ts').default);
  app.use('/api/v1/intercom-client', require('../src/routes/intercomClient.ts').default);
  app.use(require('../src/middleware/errorHandler.ts').errorHandler);

  pool = require('../src/db/pool.ts').pool;
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (pool) await pool.end();
});

async function failSignIn(route, body) {
  const resp = await fetch(`${base}${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return resp.status;
}

// Ten wrong passwords for one account: the tenth starts the lock.
async function lockAccount(route, field, account) {
  for (let i = 1; i <= 10; i++) {
    const status = await failSignIn(route, { [field]: account, password: 'wrong-password' });
    assert.equal(status, 401, `attempt ${i} is refused`);
  }
}

function lockoutRows(account) {
  return pool.query(
    `SELECT actor, entity_type, entity_id, action, metadata
       FROM audit_log
      WHERE action = 'lockout' AND metadata->>'account' = $1
      ORDER BY id`,
    [account],
  ).then((r) => r.rows);
}

test('a console lock writes one lockout row to audit_log, with the account in metadata', { skip }, async () => {
  const email = `lockout-${crypto.randomUUID()}@example.test`;
  await lockAccount('/api/v1/auth/login', 'email', email);

  const rows = await lockoutRows(email);
  assert.equal(rows.length, 1, 'the started lock is in audit_log (it was refused before the fix)');
  assert.equal(rows[0].actor, 'system');
  assert.equal(rows[0].entity_type, 'user');
  assert.equal(rows[0].entity_id, NIL_UUID);
  assert.equal(rows[0].metadata.scope, 'console');
  assert.equal(rows[0].metadata.account, email);
  assert.ok(rows[0].metadata.ip, 'the source address is recorded');
});

test('a client lock writes one lockout row to audit_log, with the extension in metadata', { skip }, async () => {
  const extension = `ext-${crypto.randomUUID()}`;
  await lockAccount('/api/v1/intercom-client/login', 'extension', extension);

  const rows = await lockoutRows(extension);
  assert.equal(rows.length, 1, 'the started lock is in audit_log (it was refused before the fix)');
  assert.equal(rows[0].actor, 'system');
  assert.equal(rows[0].entity_type, 'directory_user');
  assert.equal(rows[0].entity_id, NIL_UUID);
  assert.equal(rows[0].metadata.scope, 'client');
  assert.equal(rows[0].metadata.account, extension);
});

test('a long account name is capped in the lockout metadata', { skip }, async () => {
  // The unique part comes first, so the 254-character cut still identifies this run.
  const longName = `${crypto.randomUUID()}-${'x'.repeat(400)}@example.test`;
  await lockAccount('/api/v1/auth/login', 'email', longName);

  const rows = await pool.query(
    `SELECT metadata FROM audit_log WHERE action = 'lockout' AND metadata->>'account' = $1`,
    [longName.slice(0, 254)],
  );
  assert.equal(rows.rows.length, 1, 'the row is written with the name cut to 254 characters');
  assert.equal(rows.rows[0].metadata.account.length, 254);
});
