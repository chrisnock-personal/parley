// Issue #72: the login lockout wiring, at HTTP level. The old route test
// grepped the source for the call order; this drives the real console login
// route instead: ten wrong passwords lock the account, the right password is
// then refused with 429 and Retry-After while the lock runs, and it succeeds
// once the lock has ended. A lock that starts writes an audit row (#66).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

require('ts-node').register({ compilerOptions: { module: 'commonjs' }, transpileOnly: true });

const src = (rel) => path.resolve(__dirname, '..', 'src', rel);

// LoginThrottle reads time through Date.now, captured when the route module
// is loaded. Patch it before the require below, so the test can end the lock
// without waiting a real fifteen minutes.
let fakeNow = Date.now();
const realDateNow = Date.now;
Date.now = () => fakeNow;

function fakeConfig() {
  const filename = src('config.ts');
  const m = new Module(filename, module);
  m.filename = filename;
  m.loaded = true;
  m.exports = {
    __esModule: true,
    default: {
      nodeEnv: 'test', jwtSecret: 'test-secret', jwtTtl: '8h',
      controlAllowPlainHttp: false,
      pbxBaseUrl: 'http://pbx.test', internalToken: 'token',
      transcriberUrl: 'http://transcriber.test',
      pgHost: '127.0.0.1', pgPort: 5432, pgDatabase: 'test', pgUser: 'test',
      pgPassword: 'test', pgPoolMax: 1, pgSsl: false,
    },
  };
  require.cache[filename] = m;
}

function stub(rel, overrides) {
  const filename = src(rel);
  require(filename);
  Object.assign(require.cache[filename].exports, overrides);
}

fakeConfig();
const audits = [];
stub('services/auditService.ts', { audit: async (...args) => { audits.push(args); } });

const admin = { id: 'admin-1', email: 'admin@example.test', role: 'admin', password_changed: true };
stub('services/userService.ts', {
  authenticate: async (email, password) => {
    if (email !== admin.email || password !== 'right-password') {
      throw Object.assign(new Error('Invalid credentials'), { statusCode: 401 });
    }
    return admin;
  },
});
stub('services/sessionCheck.ts', {
  consoleUserState: async () => ({ active: true, role: 'admin', passwordChanged: true }),
  forgetConsoleUser: () => {},
});

const express = require('express');
const app = express();
app.use(express.json());
app.use('/api/v1/auth', require('../src/routes/auth.ts').default);
// The same JSON error handler the real app installs after its routes.
app.use(require('../src/middleware/errorHandler.ts').errorHandler);

let server;
let base;

before(async () => {
  Date.now = realDateNow; // everything loaded; only the throttle keeps fakeNow
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  fakeNow = realDateNow();
});
after(async () => { if (server) await new Promise((resolve) => server.close(resolve)); });

async function login(password) {
  const resp = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: admin.email, password }),
  });
  return { status: resp.status, retryAfter: resp.headers.get('retry-after'), body: await resp.json() };
}

test('ten wrong passwords lock the account; the right one works again after the lock', async () => {
  for (let i = 1; i <= 10; i++) {
    const r = await login('wrong-password');
    assert.equal(r.status, 401, `attempt ${i} is refused`);
  }

  // The tenth failure started the lock, and that is audited (#66, #72).
  const lockouts = audits.filter((a) => a[3] === 'lockout');
  assert.equal(lockouts.length, 1, 'one lockout row for the started lock');
  assert.equal(lockouts[0][0], 'system');
  assert.equal(lockouts[0][1], 'user');
  // entity_id is a UUID column: the nil UUID stands in, the account goes in metadata.
  // (loginLockoutAudit.test.js checks the real insert against Postgres.)
  assert.equal(lockouts[0][2], '00000000-0000-0000-0000-000000000000');
  assert.equal(lockouts[0][4].scope, 'console');
  assert.equal(lockouts[0][4].account, admin.email);

  // The eleventh attempt has the right password and is still locked out.
  const locked = await login('right-password');
  assert.equal(locked.status, 429);
  assert.ok(Number(locked.retryAfter) > 0, `Retry-After set (${locked.retryAfter})`);
  assert.ok(locked.body.error.includes('Too many failed sign-in attempts'));

  // After the lock ends the same password signs in.
  fakeNow += 15 * 60_000 + 1000;
  const ok = await login('right-password');
  assert.equal(ok.status, 200);
  assert.equal(ok.body.user.email, admin.email);
  assert.ok(ok.body.token);

  // The successful sign-in is audited as before.
  assert.ok(audits.some((a) => a[3] === 'login' && a[2] === admin.id), 'the sign-in writes its audit row');
});
