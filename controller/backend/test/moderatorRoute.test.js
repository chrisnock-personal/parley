// Integration check for issue #24's client-side mute endpoint: authorisation
// (separate client session, can_moderate on that group's button, target in the
// group, no self-mute) and its audit entry, with fake services instead of
// Postgres/pbx-core. Run with `npm test` from controller/backend.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

require('ts-node').register({ compilerOptions: { module: 'commonjs' }, transpileOnly: true });

const src = (rel) => path.resolve(__dirname, '..', 'src', rel);

function fakeConfig() {
  const filename = src('config.ts');
  const m = new Module(filename, module);
  m.filename = filename;
  m.loaded = true;
  m.exports = {
    __esModule: true,
    default: {
      nodeEnv: 'test', jwtSecret: 'test-secret', jwtTtl: '8h',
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

let canModerate = true;
let muteRows = [];
const setCalls = [];
const audits = [];
fakeConfig();
stub('middleware/intercomClientSession.ts', {
  requireIntercomClientAuth: (req, _res, next) => {
    req.intercomClientUser = { id: 'mod-1', extension: '1001', name: 'Alice', scope: 'intercom-client' };
    next();
  },
});
stub('services/directoryUserService.ts', {
  listButtons: async () => [{
    id: 'b1', directory_user_id: 'mod-1', button_type: 'group', target_group_id: 'g1',
    target_group_dial_code: 'floor-a', can_talk: true, can_moderate: canModerate,
  }],
  listDirectoryUsers: async () => [],
  getDirectoryUser: async () => ({ enabled: true }),
  avatarVersions: async () => ({}),
  authenticateDirectoryUser: async () => ({}),
});
stub('services/settingsService.ts', { getSettings: async () => ({ siprec_srs_uri: null }) });
stub('services/pbxCoreService.ts', {
  getLiveStatus: async () => ({
    registrations: [],
    calls: [{ callId: 'c1', kind: 'group', from: '1002', fromName: 'Bob', to: 'floor-a',
      toName: 'Floor A', startedAt: new Date().toISOString(), recording: false, muted: null }],
  }),
  getSnapshot: async () => ({ registrations: [], calls: [], talking: [] }),
});
stub('services/auditService.ts', { audit: async (...args) => { audits.push(args); } });
stub('services/muteDeps.ts', {
  muteDeps: {
    query: async (sql) => {
      if (sql.includes('FROM intercom_group_mutes')) return { rows: muteRows };
      if (sql.includes('INSERT INTO intercom_group_mutes') && sql.includes('RETURNING extension')) {
        return muteRows.length ? { rows: [], rowCount: 0 } : { rows: [{ extension: '1002' }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    },
    setMute: async (...args) => { setCalls.push(args); return { applied: 1 }; },
    listLiveMembers: async () => [],
    transaction: async (fn) => fn(async () => ({ rows: [], rowCount: 1 })),
  },
});

const express = require('express');
const app = express();
app.use(express.json());
app.use('/api/v1/intercom-client', require('../src/routes/intercomClient.ts').default);
let server;
let base;
beforeEach(() => {
  canModerate = true;
  muteRows = [];
  setCalls.length = 0;
  audits.length = 0;
});
before(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}/api/v1/intercom-client/groups/floor-a/mute`;
});
after(async () => { if (server) await new Promise((resolve) => server.close(resolve)); });

async function post(body) {
  const resp = await fetch(base, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: resp.status, body: await resp.json() };
}

test('a non-moderator cannot mute anyone, and nothing is audited', async () => {
  canModerate = false;
  setCalls.length = 0; audits.length = 0;
  const r = await post({ extension: '1002', muted: true });
  assert.equal(r.status, 403);
  assert.deepEqual(setCalls, []);
  assert.deepEqual(audits, []);
});

test('a moderator mutes a participant and the change is audited', async () => {
  canModerate = true;
  setCalls.length = 0; audits.length = 0;
  const r = await post({ extension: '1002', muted: true });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, applied: 1 });
  assert.deepEqual(setCalls, [['floor-a', '1002', true, 'Moderator Alice (1001)']]);
  assert.equal(audits.length, 1);
  assert.equal(audits[0][0], '1001'); // the client's own extension, not an email
  assert.equal(audits[0][1], 'group');
  assert.equal(audits[0][2], 'g1');
  assert.deepEqual(audits[0][4], { member: 'Bob', muted: true, moderator: 'Alice (1001)' });
});

test('a moderator cannot mute themselves or someone outside the group', async () => {
  canModerate = true;
  setCalls.length = 0; audits.length = 0;
  assert.equal((await post({ extension: '1001', muted: true })).status, 400);
  assert.equal((await post({ extension: '9999', muted: true })).status, 404);
  assert.deepEqual(setCalls, []);
  assert.deepEqual(audits, []);
});

test('a moderator can unmute a Director mute', async () => {
  canModerate = true;
  muteRows = [{ muted_by: 'the Director' }];
  setCalls.length = 0; audits.length = 0;
  const r = await post({ extension: '1002', muted: false });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, applied: 1 });
  assert.deepEqual(setCalls, [['floor-a', '1002', false, 'Moderator Alice (1001)']]);
  assert.equal(audits.length, 1);
});

test('a moderator cannot take over a Director mute, but can still unmute them', async () => {
  canModerate = true;
  muteRows = [{ muted_by: 'the Director' }];
  setCalls.length = 0; audits.length = 0;
  const m = await post({ extension: '1002', muted: true });
  assert.equal(m.status, 200);
  assert.deepEqual(m.body, { ok: true, applied: 0 });
  const u = await post({ extension: '1002', muted: false });
  assert.equal(u.status, 200);
  assert.deepEqual(setCalls, [['floor-a', '1002', false, 'Moderator Alice (1001)']]);
  assert.equal(audits.length, 1);
  assert.deepEqual(audits[0][4], { member: 'Bob', muted: false, moderator: 'Alice (1001)' });
});

test('a moderator can unmute someone another moderator muted', async () => {
  canModerate = true;
  muteRows = [{ muted_by: 'Moderator Bob (1002)' }];
  setCalls.length = 0; audits.length = 0;
  const r = await post({ extension: '1002', muted: false });
  assert.equal(r.status, 200);
  assert.deepEqual(setCalls, [['floor-a', '1002', false, 'Moderator Alice (1001)']]);
  assert.equal(audits.length, 1);
});

test('a moderator unmutes someone they muted themselves', async () => {
  canModerate = true;
  muteRows = [{ muted_by: 'Moderator Alice (1001)' }];
  setCalls.length = 0; audits.length = 0;
  const r = await post({ extension: '1002', muted: false });
  assert.equal(r.status, 200);
  assert.deepEqual(setCalls, [['floor-a', '1002', false, 'Moderator Alice (1001)']]);
  assert.equal(audits.length, 1);
  assert.deepEqual(audits[0][4], { member: 'Bob', muted: false, moderator: 'Alice (1001)' });
});
