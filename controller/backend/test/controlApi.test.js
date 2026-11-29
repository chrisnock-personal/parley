// Issue #8: the /api/control/v1 HTTP surface with fake token/command services
// (no Postgres, PBX, Console login or intercom-client JWT verification needed).
// Checks scope/allow-list enforcement, each of the four button commands,
// per-client rate limiting, audit rows, and both directions of the auth wall.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

require('ts-node').register({ compilerOptions: { module: 'commonjs' }, transpileOnly: true });

const src = (rel) => path.resolve(__dirname, '..', 'src', rel);
const CTRL_TOKEN = 'pc_11111111-1111-4111-8111-111111111111.' + 'a'.repeat(48);
const OTHER_TOKEN = 'pc_22222222-2222-4222-8222-222222222222.' + 'a'.repeat(48);

function fakeConfig() {
  const filename = src('config.ts');
  const m = new Module(filename, module);
  m.filename = filename;
  m.loaded = true;
  m.exports = {
    __esModule: true,
    default: {
      nodeEnv: 'test', jwtSecret: 'test-secret', jwtTtl: '8h',
      controlAllowPlainHttp: false, // HTTPS required unless a test opts in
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

const published = [];
const audits = [];
let buttons = new Set(['floor-a', 'floor-b']);
let connected = 1;
const client = {
  id: 'client-1', name: 'Desk 1', directory_user_id: 'user-1', extension: '1001',
  scopes: [], allowed_groups: ['floor-a', 'floor-b'], allowed_presets: ['Show'],
  created_by: 'admin@example.test', created_at: new Date().toISOString(),
  expires_at: new Date(Date.now() + 86_400_000).toISOString(), revoked_at: null, last_used_at: null,
};

fakeConfig();
stub('services/sessionCheck.ts', {
  consoleUserState: async () => ({ active: true, role: 'admin', passwordChanged: true }),
  clientUserEnabled: async () => true,
});
let verifications = 0;
stub('services/controlTokens.ts', {
  controlDeps: {
    query: async () => ({ rows: [] }),
    now: () => new Date(),
    audit: async (...args) => { audits.push(args); },
  },
  verifyControlClient: async (_deps, token) => {
    verifications++;
    return token === CTRL_TOKEN ? client : null;
  },
  groupStillAllowed: async (_deps, c, code) => c.allowed_groups.includes(code) && buttons.has(code),
  ControlTokenError: class ControlTokenError extends Error {
    constructor(status, message) { super(message); this.status = status; }
  },
});
stub('services/controlCommands.ts', {
  publishControlCommand: (userId, command) => {
    published.push({ userId, command: { ...command, id: 'cmd-1' } });
    return connected;
  },
});
const limiterModule = require('../src/services/controlRateLimit.ts');
const limiter = new limiterModule.SlidingWindowLimiter();
const refusalLimiter = new limiterModule.SlidingWindowLimiter(
  limiterModule.CONTROL_REFUSAL_LIMIT, limiterModule.CONTROL_REFUSAL_WINDOW_MS);
stub('services/controlRateLimit.ts', { controlLimiter: limiter, controlRefusalLimiter: refusalLimiter });
const controlConfig = require('../src/config.ts').default;

const express = require('express');
const app = express();
app.use(express.json());
app.use('/api/control/v1', require('../src/routes/control.ts').default);
// A representative console route, guarded by the real console middleware.
const { requireAuth, signToken } = require('../src/middleware/session.ts');
const { signIntercomClientToken } = require('../src/middleware/intercomClientSession.ts');
app.get('/api/v1/admin/ping', requireAuth, (_req, res) => res.json({ ok: true }));

let server;
let base;
const consoleJwt = signToken({ id: 'admin-1', email: 'admin@example.test', role: 'admin', password_changed: true });
const clientJwt = signIntercomClientToken({ id: 'user-1', extension: '1001', name: 'Alice' });

before(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { if (server) await new Promise((resolve) => server.close(resolve)); });
beforeEach(() => {
  published.length = 0;
  audits.length = 0;
  buttons = new Set(['floor-a', 'floor-b']);
  connected = 1;
  client.scopes = ['groups:join', 'groups:leave', 'presets:trigger', 'ptt'];
  limiter.reset();
  refusalLimiter.reset();
  verifications = 0;
  controlConfig.controlAllowPlainHttp = false;
});

async function call(method, url, token, headers = {}) {
  // nginx's TLS server always sets this; default every test to HTTPS.
  const h = { 'X-Forwarded-Proto': 'https', ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  const resp = await fetch(base + url, { method, headers: h });
  return { status: resp.status, body: await resp.json() };
}

test('a control token is rejected on a console route', async () => {
  const r = await call('GET', '/api/v1/admin/ping', CTRL_TOKEN);
  assert.equal(r.status, 401);
});

test('console and intercom-client JWTs are rejected on the control API', async () => {
  for (const token of [consoleJwt, clientJwt, OTHER_TOKEN]) {
    const r = await call('POST', '/api/control/v1/groups/floor-a/join', token);
    assert.equal(r.status, 401, token.slice(0, 12));
  }
  // The console's cookie is never a control credential either.
  const cookie = await call('POST', '/api/control/v1/groups/floor-a/join', null,
    { Cookie: `intercom_session=${consoleJwt}` });
  assert.equal(cookie.status, 401);
  assert.deepEqual(published, []);
  assert.equal(audits.length, 4, 'every rejected call is audited');
  assert.ok(audits.every((a) => !JSON.stringify(a).includes(CTRL_TOKEN)
    && !JSON.stringify(a).includes(consoleJwt) && !JSON.stringify(a).includes(clientJwt)));
  assert.deepEqual(audits.map((a) => a[4].result),
    ['invalid_token', 'invalid_token', 'invalid_token', 'missing_credentials']);
});

test('join, leave and both PTT edges publish exactly the intended command', async () => {
  const paths = [
    ['/api/control/v1/groups/floor-a/join', { kind: 'group_join', code: 'floor-a' }, 'group_join'],
    ['/api/control/v1/groups/floor-b/leave', { kind: 'group_leave', code: 'floor-b' }, 'group_leave'],
    ['/api/control/v1/groups/floor-a/ptt/down', { kind: 'ptt', code: 'floor-a', held: true }, 'ptt_grant'],
    ['/api/control/v1/groups/floor-a/ptt/up', { kind: 'ptt', code: 'floor-a', held: false }, 'ptt_release'],
  ];
  for (const [url, command, auditAction] of paths) {
    published.length = 0; audits.length = 0; limiter.reset();
    const r = await call('POST', url, CTRL_TOKEN);
    assert.equal(r.status, 202, url);
    assert.deepEqual(r.body, { ok: true, delivered: true });
    assert.equal(published.length, 1);
    assert.deepEqual(published[0].command, { ...command, id: 'cmd-1' });
    assert.equal(published[0].userId, 'user-1');
    assert.equal(audits.length, 1);
    assert.deepEqual(audits[0].slice(0, 4), ['control:client-1', 'control_client', 'client-1', auditAction]);
    assert.equal(audits[0][4].result, 'delivered');
    assert.ok(!JSON.stringify(audits[0]).includes(CTRL_TOKEN));
  }
});

test('a named preset publishes only if the name is on the token allow-list', async () => {
  const ok = await call('POST', `/api/control/v1/presets/${encodeURIComponent('Show')}/trigger`, CTRL_TOKEN);
  assert.equal(ok.status, 202);
  assert.deepEqual(published[0].command, { id: 'cmd-1', kind: 'preset_trigger', name: 'Show' });
  assert.equal(audits[0][4].action, 'preset_trigger');
  published.length = 0; audits.length = 0; limiter.reset();
  const bad = await call('POST', '/api/control/v1/presets/Secret/trigger', CTRL_TOKEN);
  assert.equal(bad.status, 404);
  assert.deepEqual(published, []);
  assert.equal(audits[0][4].result, 'not_allowed');
});

test('each command needs its own scope, and a refused call is audited', async () => {
  client.scopes = ['groups:join'];
  const denied = await call('POST', '/api/control/v1/groups/floor-a/ptt/down', CTRL_TOKEN);
  assert.equal(denied.status, 403);
  assert.deepEqual(published, []);
  assert.equal(audits.length, 1);
  assert.equal(audits[0][4].result, 'scope_denied');
  assert.equal(audits[0][4].scope, 'ptt');
  // The granted scope still works.
  assert.equal((await call('POST', '/api/control/v1/groups/floor-a/join', CTRL_TOKEN)).status, 202);
});

test('a group removed from the user\'s buttons is refused even if still on the token', async () => {
  buttons = new Set(['floor-a']);
  const r = await call('POST', '/api/control/v1/groups/floor-b/join', CTRL_TOKEN);
  assert.equal(r.status, 404);
  assert.deepEqual(published, []);
  assert.equal(audits[0][4].result, 'not_allowed');
});

test('a command with no connected client is accepted and audited as not delivered', async () => {
  connected = 0;
  const r = await call('POST', '/api/control/v1/groups/floor-a/join', CTRL_TOKEN);
  assert.equal(r.status, 202);
  assert.deepEqual(r.body, { ok: true, delivered: false });
  assert.equal(audits[0][4].result, 'no_client_connected');
});

test('a per-client rate limit trips after ten calls in a second', async () => {
  const statuses = [];
  for (let i = 0; i < 11; i++) {
    statuses.push((await call('POST', '/api/control/v1/groups/floor-a/join', CTRL_TOKEN)).status);
  }
  assert.deepEqual(statuses, Array(10).fill(202).concat([429]));
  assert.equal(published.length, 10);
  assert.equal(audits.length, 11);
  assert.equal(audits[10][4].result, 'rate_limited');
  assert.ok(!JSON.stringify(audits[10]).includes(CTRL_TOKEN));
});

test('control commands over plain HTTP are refused before a token is even read', async () => {
  const urls = ['/api/control/v1/groups/floor-a/ptt/down', '/api/control/v1/groups/floor-a/join'];
  for (const url of urls) {
    // An empty proto models a direct call that bypasses nginx; nginx's HTTP
    // server sets the header to "http" explicitly.
    for (const headers of [{ 'X-Forwarded-Proto': '' }, { 'X-Forwarded-Proto': 'http' }]) {
      const r = await call('POST', url, CTRL_TOKEN, headers);
      assert.equal(r.status, 403, url);
      assert.equal(r.body.error, 'The control API requires HTTPS');
    }
  }
  assert.equal(verifications, 0, 'no DB lookup on a rejected plain-HTTP call');
  assert.deepEqual(audits, []);
  assert.deepEqual(published, []);
  assert.equal((await call('POST', urls[0], CTRL_TOKEN)).status, 202, 'HTTPS still works');
});

test('CONTROL_ALLOW_PLAIN_HTTP is an explicit opt-in for the backend', async () => {
  controlConfig.controlAllowPlainHttp = true;
  const plain = await call('POST', '/api/control/v1/groups/floor-a/ptt/down', CTRL_TOKEN,
    { 'X-Forwarded-Proto': 'http' });
  assert.equal(plain.status, 202);
  assert.equal(plain.body.delivered, true);
  assert.equal(published.length, 1);
  controlConfig.controlAllowPlainHttp = false;
  assert.equal((await call('POST', '/api/control/v1/groups/floor-a/ptt/up', CTRL_TOKEN,
    { 'X-Forwarded-Proto': 'http' })).status, 403);
});

test('refused attempts are capped per real IP before lookup or audit', async () => {
  const url = '/api/control/v1/groups/floor-a/join';
  for (let i = 0; i < 5; i++) assert.equal((await call('POST', url, OTHER_TOKEN)).status, 401);
  assert.equal(verifications, 5);
  assert.equal(audits.length, 5);
  const refused = await call('POST', url, OTHER_TOKEN);
  assert.equal(refused.status, 429);
  assert.equal(refused.body.error, 'Too many refused control requests');
  assert.equal(verifications, 5, 'past the cap there is no DB lookup');
  assert.equal(audits.length, 5, 'past the cap there is no audit row');
  // nginx appends the real peer last: a spoofed first hop must not reset it.
  const spoofed = await call('POST', url, OTHER_TOKEN, { 'X-Forwarded-For': '9.9.9.9, 127.0.0.1' });
  assert.equal(spoofed.status, 429);
  // A genuinely different peer gets its own small budget.
  const other = await call('POST', url, OTHER_TOKEN, { 'X-Forwarded-For': '1.2.3.4, 10.9.8.7' });
  assert.equal(other.status, 401);
  assert.equal(verifications, 6);
});
