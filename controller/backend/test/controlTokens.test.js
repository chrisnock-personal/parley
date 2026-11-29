// Issue #8: token issue/verification/revocation and its allow-lists, with an
// injected query/clock/audit so no Postgres, PBX or console login is needed.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const crypto = require('node:crypto');
const path = require('node:path');

require('ts-node').register({ compilerOptions: { module: 'commonjs' }, transpileOnly: true });
const src = (rel) => path.resolve(__dirname, '..', 'src', rel);
const filename = src('config.ts');
const fakeConfig = new Module(filename, module);
fakeConfig.filename = filename;
fakeConfig.loaded = true;
fakeConfig.exports = {
  __esModule: true,
  default: {
    nodeEnv: 'test', jwtSecret: 'test-secret-that-is-long-enough-for-the-config-check-1234567890',
    jwtTtl: '8h', pbxBaseUrl: 'http://pbx.test', internalToken: 'token',
    transcriberUrl: 'http://transcriber.test', pgHost: '127.0.0.1', pgPort: 5432,
    pgDatabase: 'test', pgUser: 'test', pgPassword: 'test', pgPoolMax: 1, pgSsl: false,
  },
};
require.cache[filename] = fakeConfig;

const {
  CONTROL_SCOPES, ControlTokenError, digestEquals, groupStillAllowed,
  issueControlClient, listControlClients, parseToken, revokeControlClient, sha256, verifyControlClient,
} = require('../src/services/controlTokens.ts');

const NOW = new Date('2026-11-29T12:00:00.000Z');
const USER_ID = 'user-1';
const GROUPS = ['floor-a', 'floor-b'];

function depsFor(handler, now = NOW) {
  const calls = [];
  const audits = [];
  const deps = {
    now: () => now,
    query: async (sql, params = []) => {
      calls.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
      return handler(sql, params);
    },
    audit: async (actor, entityType, entityId, action, metadata) => {
      audits.push({ actor, entityType, entityId, action, ...metadata });
    },
  };
  return { deps, calls, audits };
}

function issueHandler(sql, params) {
  if (sql.includes('FROM intercom_directory_users WHERE id')) {
    return { rows: params[0] === USER_ID ? [{ id: USER_ID }] : [] };
  }
  if (sql.includes('FROM intercom_directory_user_buttons')) {
    return { rows: GROUPS.map((code) => ({ target_group_dial_code: code })) };
  }
  if (sql.includes('INSERT INTO intercom_control_tokens')) {
    return { rows: [{
      id: params[0], name: params[1], directory_user_id: params[2], scopes: params[4],
      allowed_groups: params[5], allowed_presets: params[6], created_by: params[7],
      created_at: NOW.toISOString(), expires_at: params[8], revoked_at: null, last_used_at: null,
    }] };
  }
  return { rows: [] };
}

function baseInput() {
  return {
    name: 'Companion – Desk 1', directoryUserId: USER_ID,
    scopes: [...CONTROL_SCOPES], allowedGroups: GROUPS, allowedPresets: ['Show'],
    days: 90, actor: 'admin@example.test',
  };
}

function rowFor(token, overrides = {}) {
  const parsed = parseToken(token);
  return {
    id: parsed.id, name: 'Desk 1', directory_user_id: USER_ID, extension: '1001', enabled: true,
    token_hash: sha256(parsed.secret), scopes: [...CONTROL_SCOPES], allowed_groups: GROUPS,
    allowed_presets: ['Show'], created_by: 'admin@example.test', created_at: NOW.toISOString(),
    expires_at: new Date(NOW.getTime() + 90 * 86_400_000).toISOString(),
    revoked_at: null, last_used_at: null, ...overrides,
  };
}

test('issue returns the secret once, stores only its digest, and audits without the secret', async () => {
  const { deps, calls, audits } = depsFor(issueHandler);
  const { client, token } = await issueControlClient(deps, baseInput());
  assert.match(token, /^pc_[0-9a-f-]{36}\.[0-9a-f]{48}$/);
  assert.equal(client.name, 'Companion – Desk 1');
  assert.deepEqual(client.scopes, [...CONTROL_SCOPES]);
  assert.equal(new Date(client.expires_at).getTime() - NOW.getTime(), 90 * 86_400_000);
  const insert = calls.find((c) => c.sql.includes('INSERT INTO intercom_control_tokens'));
  assert.equal(insert.params[3], sha256(token.slice(token.indexOf('.') + 1)));
  assert.ok(!JSON.stringify(calls).includes(token), 'the plaintext token is never sent to the DB');
  assert.equal(audits.length, 1);
  assert.equal(audits[0].action, 'create');
  assert.ok(!JSON.stringify(audits).includes(token), 'the plaintext token is never audited');
});

test('issue refuses unknown scopes, groups off the user\'s buttons and long lifetimes', async () => {
  const { deps } = depsFor(issueHandler);
  await assert.rejects(() => issueControlClient(deps, { ...baseInput(), scopes: ['groups:mute'] }),
    (e) => e instanceof ControlTokenError && e.status === 400 && /Unknown scope/.test(e.message));
  await assert.rejects(() => issueControlClient(deps, { ...baseInput(), allowedGroups: ['not-mine'] }),
    /Not this user's groups/);
  await assert.rejects(() => issueControlClient(deps, { ...baseInput(), days: 91 }), /Expiry must be 1-90 days/);
  await assert.rejects(() => issueControlClient(deps, { ...baseInput(), scopes: ['presets:trigger'], allowedPresets: [] }),
    /needs at least one allowed preset/);
  await assert.rejects(() => issueControlClient(deps, { ...baseInput(), scopes: ['ptt'], allowedGroups: [] }),
    /Group scopes need at least one allowed group/);
  await assert.rejects(() => issueControlClient(deps, { ...baseInput(), directoryUserId: 'nobody' }),
    (e) => e instanceof ControlTokenError && e.status === 404);
});

test('verify compares the digest in constant time and accepts only a live token', async () => {
  const secret = crypto.randomBytes(24).toString('hex');
  const id = crypto.randomUUID();
  const token = `pc_${id}.${secret}`;
  const { deps, calls } = depsFor((sql) => sql.includes('JOIN intercom_directory_users')
    ? { rows: [rowFor(token)] } : { rows: [] });
  const client = await verifyControlClient(deps, token);
  assert.equal(client.id, id);
  assert.equal(client.extension, '1001');
  assert.ok(calls.some((c) => c.sql.includes('UPDATE intercom_control_tokens SET last_used_at')));
  assert.equal(await verifyControlClient(deps, `pc_${id}.${'b'.repeat(48)}`), null);
  assert.equal(await verifyControlClient(deps, null), null);
  // A console JWT is shaped completely differently; it can't be a control token.
  assert.equal(parseToken('eyJhbGciOiJIUzI1NiJ9.abc.def'), null);
  assert.equal(digestEquals(sha256(secret), '00'.repeat(32)), false);
});

test('expiry, revocation and a disabled desk user all stop a token', async () => {
  const token = `pc_${crypto.randomUUID()}.${'a'.repeat(48)}`;
  const cases = [
    { expires_at: new Date(NOW.getTime() - 1).toISOString() },
    { revoked_at: NOW.toISOString() },
    { enabled: false },
  ];
  for (const override of cases) {
    const { deps } = depsFor(() => ({ rows: [rowFor(token, override)] }));
    assert.equal(await verifyControlClient(deps, token), null, JSON.stringify(override));
  }
});

test('revoke is audited once; a second revoke is a no-op', async () => {
  let revoked = false;
  const { deps, audits } = depsFor((sql) => {
    if (sql.includes('UPDATE intercom_control_tokens SET revoked_at')) {
      if (revoked) return { rows: [], rowCount: 0 };
      revoked = true;
      return { rows: [{ id: 'c1' }], rowCount: 1 };
    }
    return { rows: [] };
  });
  assert.equal(await revokeControlClient(deps, 'c1', 'admin@example.test'), true);
  assert.equal(await revokeControlClient(deps, 'c1', 'admin@example.test'), false);
  assert.deepEqual(audits.map((a) => a.action), ['delete']);
  assert.equal(audits[0].result, 'revoked');
});

test('list returns metadata only, with no digest or secret', async () => {
  const token = `pc_${crypto.randomUUID()}.${'c'.repeat(48)}`;
  const { deps } = depsFor(() => ({ rows: [rowFor(token)] }));
  const list = await listControlClients(deps);
  assert.equal(list.length, 1);
  assert.ok(!JSON.stringify(list).includes('token_hash'));
  assert.ok(!JSON.stringify(list).includes(token.slice(token.indexOf('.') + 1)));
});

test('a group is allowed only if it is on the token and still on the user\'s buttons', async () => {
  const token = `pc_${crypto.randomUUID()}.${'d'.repeat(48)}`;
  const { deps: verifyDeps } = depsFor(() => ({ rows: [rowFor(token)] }));
  const client = await verifyControlClient(verifyDeps, token);
  const { deps } = depsFor((_sql, params) => ({ rows: params[1] === 'floor-a' ? [{ id: 'b1' }] : [] }));
  assert.equal(await groupStillAllowed(deps, client, 'floor-a'), true);
  assert.equal(await groupStillAllowed(deps, client, 'off-list'), false);
  assert.equal(await groupStillAllowed(deps, client, 'floor-b'), false);
});
