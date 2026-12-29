// Tests for SIP digest auth limits (#64, #65): burned nonces, failure lockouts
// per extension and per source, and a capped nonce table.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { Pool } from 'pg';
import { config } from '../src/config';
import {
  requireDigestAuth,
  __setHa1LookupForTests,
  __digestStateForTests,
  __resetDigestStateForTests,
  wsProxyAddresses,
} from '../src/digestAuth';

const md5 = (s: string): string => crypto.createHash('md5').update(s).digest('hex');

// The stored HA1 for each extension. A wrong password gives a different HA1.
const HA1: Record<string, string> = {};
for (const ext of ['alice', 'bob', 'e0', 'e1', 'e2', 'e3', 'e4', 'e5', 'e6', 'e7', 'e8', 'e9']) {
  HA1[ext] = md5(`${ext}:stored`);
}
const WRONG_HA1 = md5('wrong password');
const URI = 'sip:pbx.test';

function fakeRes() {
  const sent: { status: number; body: any }[] = [];
  return {
    sent,
    send(status: number, body?: any) { sent.push({ status, body }); },
    last() { return this.sent[this.sent.length - 1]; },
  };
}

function fakeReq(authorization: string | undefined, source = '10.0.0.5', protocol = 'udp') {
  return {
    method: 'REGISTER',
    protocol,
    source_address: source,
    source_port: 5060,
    get: (name: string) => (name === 'Authorization' ? authorization : undefined),
  };
}

/** Sends an unauthenticated REGISTER and returns the nonce from the challenge. */
async function freshNonce(source = '10.0.0.5', protocol = 'udp'): Promise<string> {
  const res = fakeRes();
  const ok = await requireDigestAuth(fakeReq(undefined, source, protocol), res, 'REGISTER');
  assert.equal(ok, null);
  const header = res.last().body.headers['WWW-Authenticate'] as string;
  const m = /nonce="([^"]+)"/.exec(header);
  assert.ok(m, 'challenge carries a nonce');
  return m![1];
}

/** An Authorization header for `ext`, computed with `ha1` as the password hash. */
function authorization(ext: string, nonce: string, nc: number, ha1: string): string {
  const cnonce = 'c0ffee';
  const ncHex = nc.toString(16).padStart(8, '0');
  const ha2 = md5(`REGISTER:${URI}`);
  const response = md5(`${ha1}:${nonce}:${ncHex}:${cnonce}:auth:${ha2}`);
  return `Digest username="${ext}", realm="${config.sipRealm}", nonce="${nonce}", uri="${URI}", ` +
    `response="${response}", algorithm=MD5, qop=auth, nc=${ncHex}, cnonce="${cnonce}"`;
}

/** One full attempt: a fresh challenge, then a credential with the given HA1. */
async function attempt(
  ext: string,
  ha1: string,
  source = '10.0.0.5',
  protocol = 'udp',
): Promise<{ ok: string | null; res: ReturnType<typeof fakeRes> }> {
  const nonce = await freshNonce(source, protocol);
  const res = fakeRes();
  const ok = await requireDigestAuth(fakeReq(authorization(ext, nonce, 1, ha1), source, protocol), res, 'REGISTER');
  return { ok, res };
}

beforeEach(() => {
  __resetDigestStateForTests();
  __setHa1LookupForTests(async (ext: string) => ({ ha1: HA1[ext] ?? null, fromCache: false }));
});

/** A lookup with a 15 s cache in front of a "database": `cached` is what the
 * cache still holds, `db` what a fresh read returns. Records every call. */
function cachedLookup(cached: Record<string, string>, db: Record<string, string>) {
  const calls: { ext: string; fresh: boolean }[] = [];
  __setHa1LookupForTests(async (ext: string, fresh: boolean) => {
    calls.push({ ext, fresh });
    if (!fresh && ext in cached) return { ha1: cached[ext], fromCache: true };
    return { ha1: db[ext] ?? null, fromCache: false };
  });
  return calls;
}

test('a correct login with a fresh nonce is accepted', async () => {
  const { ok } = await attempt('alice', HA1.alice);
  assert.equal(ok, 'alice');
});

test('a wrong response burns its nonce, so the next guess needs a new challenge (#64)', async () => {
  const nonce = await freshNonce();
  const res1 = fakeRes();
  assert.equal(await requireDigestAuth(fakeReq(authorization('alice', nonce, 1, WRONG_HA1)), res1, 'REGISTER'), null);
  assert.equal(res1.last().status, 403);

  // Same nonce, next nc, right password: the nonce is gone, so the client is challenged again.
  const res2 = fakeRes();
  assert.equal(await requireDigestAuth(fakeReq(authorization('alice', nonce, 2, HA1.alice)), res2, 'REGISTER'), null);
  assert.equal(res2.last().status, 401);
  assert.match(res2.last().body.headers['WWW-Authenticate'], /stale=true/);
});

test('ten failures lock the extension, even for the right password (#64)', async () => {
  for (let i = 0; i < 10; i++) {
    const { ok, res } = await attempt('alice', WRONG_HA1, `10.1.0.${i}`);
    assert.equal(ok, null);
    assert.equal(res.last().status, 403);
  }
  const locked = await attempt('alice', HA1.alice, '10.1.0.200');
  assert.equal(locked.ok, null, 'the locked extension refuses the right password');
  assert.equal(locked.res.last().status, 403);

  // Another extension is not affected.
  const other = await attempt('bob', HA1.bob, '10.1.0.201');
  assert.equal(other.ok, 'bob');
});

test('thirty failures from one source lock that source for every extension (#64)', async () => {
  for (let i = 0; i < 30; i++) {
    const ext = `e${i % 10}`; // three failures per extension, so only the source limit trips
    const { ok } = await attempt(ext, WRONG_HA1, '10.9.9.9');
    assert.equal(ok, null);
  }
  const fromBadSource = await attempt('bob', HA1.bob, '10.9.9.9');
  assert.equal(fromBadSource.ok, null, 'the locked source is refused');

  const fromOtherSource = await attempt('bob', HA1.bob, '10.8.8.8');
  assert.equal(fromOtherSource.ok, 'bob', 'other sources are not locked');
});

// Review of #68 (and #17): browsers reach pbx-core over /ws through nginx, so
// every browser client shows the same source address. One bad guesser must not
// lock them all out.
test('failures over WebSocket through the browser proxy do not lock the shared proxy address', async () => {
  const PROXY = '172.20.0.2';
  // 40 wrong passwords spread over ten extensions: each extension stays under its own limit.
  for (let i = 0; i < 40; i++) {
    const { ok } = await attempt(`e${i % 10}`, WRONG_HA1, PROXY, 'ws');
    assert.equal(ok, null);
  }
  // Two extensions sharing that proxy address: the right password still works for each.
  const alice = await attempt('alice', HA1.alice, PROXY, 'ws');
  assert.equal(alice.ok, 'alice', 'a browser client behind the proxy is not locked out');
  const bob = await attempt('bob', HA1.bob, PROXY, 'ws');
  assert.equal(bob.ok, 'bob', 'a second browser client behind the same proxy is not locked out');
});

test('with the proxy address set, a direct WebSocket client hits the source lock and browsers do not (#72)', async (t) => {
  process.env.SIP_WS_PROXY_ADDRESSES = '10.0.0.2';
  t.after(() => { delete process.env.SIP_WS_PROXY_ADDRESSES; });
  for (let i = 0; i < 30; i++) {
    await attempt(`e${i % 10}`, 'wrong', '10.0.0.66', 'ws');
    await attempt(`p${i % 10}`, 'wrong', '10.0.0.2', 'ws');
  }
  const counted = __digestStateForTests().strikes;
  assert.equal(counted, 21, 'twenty extensions and the direct source, not the proxy');
});

test('SIP_WS_PROXY_ADDRESSES parses a comma list and is empty when unset (#72)', (t) => {
  const saved = process.env.SIP_WS_PROXY_ADDRESSES;
  t.after(() => { if (saved === undefined) delete process.env.SIP_WS_PROXY_ADDRESSES; else process.env.SIP_WS_PROXY_ADDRESSES = saved; });
  delete process.env.SIP_WS_PROXY_ADDRESSES;
  assert.deepEqual(wsProxyAddresses(), []);
  process.env.SIP_WS_PROXY_ADDRESSES = ' 10.0.0.2 , 10.0.0.3,';
  assert.deepEqual(wsProxyAddresses(), ['10.0.0.2', '10.0.0.3']);
});

test('the per-extension limit still applies to WebSocket clients behind the proxy', async () => {
  const PROXY = '172.20.0.2';
  for (let i = 0; i < 10; i++) {
    const { ok, res } = await attempt('alice', WRONG_HA1, PROXY, 'ws');
    assert.equal(ok, null);
    assert.equal(res.last().status, 403);
  }
  const locked = await attempt('alice', HA1.alice, PROXY, 'ws');
  assert.equal(locked.ok, null, 'alice is locked after ten failures, even through the proxy');
  const other = await attempt('bob', HA1.bob, PROXY, 'ws');
  assert.equal(other.ok, 'bob', 'other extensions behind the proxy are not affected');
});

// #72: after a password reset (or realm change) the cache can still hold the
// old HA1 for up to 15 s. The client's first REGISTER with the new password
// must succeed, and must not count toward either lockout.
test('a new password works straight away when the cache still holds the old HA1 (#72)', async () => {
  const NEW_HA1 = md5('alice:new password');
  const calls = cachedLookup({ alice: HA1.alice }, { alice: NEW_HA1 });
  const { ok } = await attempt('alice', NEW_HA1);
  assert.equal(ok, 'alice');
  assert.deepEqual(calls, [{ ext: 'alice', fresh: false }, { ext: 'alice', fresh: true }]);
  assert.equal(__digestStateForTests().strikes, 0, 'the stale-cache miss is not counted as a failure');
});

test('a wrong password against a cached HA1 still fails and counts, after one fresh read (#72)', async () => {
  const calls = cachedLookup({ alice: HA1.alice }, { alice: HA1.alice });
  const { ok, res } = await attempt('alice', WRONG_HA1);
  assert.equal(ok, null);
  assert.equal(res.last().status, 403);
  assert.equal(calls.filter((c) => c.fresh).length, 1, 'exactly one fresh read');
  assert.equal(__digestStateForTests().strikes, 2, 'counted against the extension and the source');
});

test('the fresh read does not lift the extension lockout (#72)', async () => {
  cachedLookup({ alice: HA1.alice }, { alice: HA1.alice });
  for (let i = 0; i < 10; i++) {
    const { ok } = await attempt('alice', WRONG_HA1, `10.2.0.${i}`);
    assert.equal(ok, null);
  }
  const locked = await attempt('alice', HA1.alice, '10.2.0.200');
  assert.equal(locked.ok, null, 'ten failures still lock the extension');
});

test('a failure read straight from the database is not re-read (#72)', async () => {
  const calls = cachedLookup({}, { alice: HA1.alice });
  const { ok } = await attempt('alice', WRONG_HA1);
  assert.equal(ok, null);
  assert.deepEqual(calls, [{ ext: 'alice', fresh: false }], 'no second database read');
});

test('a user created after a cached "no such user" can register straight away (#72)', async () => {
  const calls: boolean[] = [];
  __setHa1LookupForTests(async (ext: string, fresh: boolean) => {
    calls.push(fresh);
    return fresh ? { ha1: HA1[ext] ?? null, fromCache: false } : { ha1: null, fromCache: true };
  });
  const { ok } = await attempt('alice', HA1.alice);
  assert.equal(ok, 'alice');
  assert.deepEqual(calls, [false, true]);
});

// Counts the directory-user queries that reach the database. Runs the real
// lookup (no stub), with a fresh extension name so the cache starts cold.
async function withDirectoryDb<T>(
  rowsFor: () => unknown[],
  body: () => Promise<T>,
): Promise<{ result: T; reads: number }> {
  __resetDigestStateForTests(); // back to the real lookupHa1
  let reads = 0;
  const realQuery = (Pool.prototype as any).query;
  (Pool.prototype as any).query = async (text: string) => {
    if (String(text).includes('intercom_directory_users')) {
      reads++;
      return { rows: rowsFor() };
    }
    return { rows: [] };
  };
  try {
    return { result: await body(), reads };
  } finally {
    (Pool.prototype as any).query = realQuery;
  }
}

test('repeated misses on one unknown extension read the database at most twice, not once per try (#72)', async () => {
  const ext = `ghost-${crypto.randomBytes(4).toString('hex')}`;
  const { reads } = await withDirectoryDb(() => [], async () => {
    for (let i = 0; i < 6; i++) {
      const { ok, res } = await attempt(ext, WRONG_HA1, `10.6.0.${i}`);
      assert.equal(ok, null);
      assert.equal(res.last().status, 403);
    }
  });
  // Try 1: cold read. Try 2: the cached miss is re-read once. Tries 3-6: answered from the cache.
  assert.equal(reads, 2, `six tries read the database ${reads} times; want 2`);
});

test('a user created after a cached miss registers on the first re-read (#72)', async () => {
  const ext = `late-${crypto.randomBytes(4).toString('hex')}`;
  let created = false;
  const { reads } = await withDirectoryDb(
    () => (created ? [{ sip_ha1: HA1.alice, siprec_enabled: false, name: 'Late' }] : []),
    async () => {
      const first = await attempt(ext, HA1.alice, '10.7.0.1');
      assert.equal(first.ok, null, 'no such user yet');
      created = true; // the user is created while the miss is still cached
      const second = await attempt(ext, HA1.alice, '10.7.0.2');
      assert.equal(second.ok, ext, 'the cached miss is re-read once, so the new user registers');
    },
  );
  assert.equal(reads, 2, 'one cold read and one re-read');
});

test('the nonce table never grows past its cap (#65)', async () => {
  for (let i = 0; i < 10_500; i++) await freshNonce();
  const { nonces } = __digestStateForTests();
  assert.ok(nonces <= 10_000, `nonce table holds ${nonces} entries, above the 10000 cap`);
  assert.ok(nonces >= 9_000, 'the newest nonces are kept');
});

test('two copies of one digest sent together: only the first is accepted', async () => {
  const nonce = await freshNonce();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  __setHa1LookupForTests(async (ext: string) => {
    await gate;
    return { ha1: HA1[ext] ?? null, fromCache: false };
  });
  const header = authorization('alice', nonce, 1, HA1.alice);
  const first = fakeRes();
  const second = fakeRes();
  const p1 = requireDigestAuth(fakeReq(header), first, 'REGISTER');
  const p2 = requireDigestAuth(fakeReq(header), second, 'REGISTER');
  release();
  assert.equal(await p1, 'alice');
  assert.equal(await p2, null);
  assert.equal(second.last().status, 403);
});

test('a response of the wrong length is refused without a crash', async () => {
  const nonce = await freshNonce();
  const header = authorization('alice', nonce, 1, HA1.alice).replace(/response="[^"]+"/, 'response="abc"');
  const res = fakeRes();
  assert.equal(await requireDigestAuth(fakeReq(header), res, 'REGISTER'), null);
  assert.equal(res.last().status, 403);
});
