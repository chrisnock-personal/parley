// src/digestAuth.ts -SIP digest auth (RFC 2617/3261) for REGISTER and
// INVITE. Closes two real holes: without this, anyone reachable on pbx-
// core's SIP ports could REGISTER as any extension (no credential check at
// all), and separately, an INVITE's `From` header was never checked against
// anything -a caller could claim to be any extension regardless of whether
// they'd ever authenticated. See CLAUDE.md's status entry for how both were
// found and why REGISTER-only auth isn't enough on its own.
//
// In-dialog requests (re-INVITE, BYE) are deliberately NOT re-challenged
// here -that's normal SIP behaviour (see reinvite.ts): once a dialog is
// established via an authenticated initial transaction, subsequent requests
// within it are authorised implicitly by knowing the dialog's own tags/
// Call-ID, not by re-proving identity every time. Only REGISTER and initial
// INVITE go through requireDigestAuth.
import crypto from 'crypto';
import { config } from './config';
import { lookupHa1 } from './db';

const REALM = config.sipRealm;
const NONCE_TTL_MS = 5 * 60 * 1000; // comfortably longer than a REGISTER refresh cycle

// #65: unauthenticated challenges cannot grow the nonce table without limit.
// When it is full the oldest nonce goes first, and expired ones are pruned on
// a timer, not on every challenge.
const MAX_NONCES = 10_000;
// #64: failed credentials are counted per extension and per source address.
// Too many failures locks that extension, or that source, for LOCKOUT_MS.
const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES_PER_EXTENSION = 10;
const MAX_FAILURES_PER_SOURCE = 30;
const LOCKOUT_MS = 15 * 60 * 1000;
const MAX_TRACKED_KEYS = 10_000;
const PRUNE_INTERVAL_MS = 30 * 1000;

interface NonceEntry { createdAt: number; lastNc: number; }
// A Map keeps insertion order, and nonces are inserted in creation order, so
// the oldest nonce is always the first key.
const nonces = new Map<string, NonceEntry>();

interface Strikes { windowStart: number; count: number; lockedUntil: number; }
const strikes = new Map<string, Strikes>();

// Let a test swap the HA1 lookup for a stub. Production uses the database,
// through a short cache; `fresh` skips that cache.
type Ha1Lookup = (extension: string, fresh: boolean) => Promise<{ ha1: string | null; fromCache: boolean }>;
let ha1Lookup: Ha1Lookup = lookupHa1;

function pruneNonces(now: number): void {
  for (const [n, e] of nonces) {
    if (now - e.createdAt <= NONCE_TTL_MS) break; // the rest are newer
    nonces.delete(n);
  }
}

function pruneStrikes(now: number): void {
  for (const [key, s] of strikes) {
    if (s.lockedUntil <= now && now - s.windowStart > FAILURE_WINDOW_MS) strikes.delete(key);
  }
}

function pruneTimer(): void {
  const now = Date.now();
  pruneNonces(now);
  pruneStrikes(now);
}

setInterval(pruneTimer, PRUNE_INTERVAL_MS).unref();

function freshNonce(now: number): string {
  while (nonces.size >= MAX_NONCES) nonces.delete(nonces.keys().next().value as string);
  const nonce = crypto.randomBytes(16).toString('hex');
  nonces.set(nonce, { createdAt: now, lastNc: 0 });
  return nonce;
}

function liveNonce(nonce: string, now: number): NonceEntry | undefined {
  const entry = nonces.get(nonce);
  if (!entry) return undefined;
  if (now - entry.createdAt > NONCE_TTL_MS) { nonces.delete(nonce); return undefined; }
  return entry;
}

function isLocked(key: string, now: number): boolean {
  const s = strikes.get(key);
  return s !== undefined && s.lockedUntil > now;
}

function recordFailure(key: string, limit: number, now: number): void {
  let s = strikes.get(key);
  if (!s || now - s.windowStart > FAILURE_WINDOW_MS) s = { windowStart: now, count: 0, lockedUntil: 0 };
  s.count += 1;
  if (s.count >= limit) s.lockedUntil = now + LOCKOUT_MS;
  strikes.delete(key); // re-insert, so the least recently failed key is evicted first
  strikes.set(key, s);
  while (strikes.size > MAX_TRACKED_KEYS) strikes.delete(strikes.keys().next().value as string);
}

function extensionKey(extension: string): string { return `ext:${extension}`; }
function sourceKey(source: string): string { return `src:${source}`; }

// Browser clients reach pbx-core over WebSocket through nginx's /ws proxy, so
// all of them arrive from the same proxy address. Counting failures per source
// on those connections would let one bad guesser lock out every browser client
// (review of #68 and #17). So the per-source limit covers only UDP/TCP/TLS
// sources. The per-extension limit still applies on every transport.
//
// A LAN client can also reach :8188 directly (#72). With SIP_WS_PROXY_ADDRESSES
// set to the address(es) nginx connects from, only those are exempt.
/** Addresses of nginx's /ws proxy, from SIP_WS_PROXY_ADDRESSES (comma separated). */
export function wsProxyAddresses(): string[] {
  return (process.env.SIP_WS_PROXY_ADDRESSES ?? '').split(',').map((a) => a.trim()).filter(Boolean);
}

function countsAsSource(protocol: string, source: string): boolean {
  if (protocol !== 'ws' && protocol !== 'wss') return true;
  const proxies = wsProxyAddresses();
  return proxies.length > 0 && !proxies.includes(source);
}

/** Test hooks: stub the HA1 lookup, and look at the table sizes. */
export function __setHa1LookupForTests(fn: Ha1Lookup): void {
  ha1Lookup = fn;
}
export function __digestStateForTests(): { nonces: number; strikes: number } {
  return { nonces: nonces.size, strikes: strikes.size };
}
export function __resetDigestStateForTests(): void {
  nonces.clear();
  strikes.clear();
  ha1Lookup = lookupHa1;
}

function md5(s: string): string {
  return crypto.createHash('md5').update(s).digest('hex');
}

/** Compares two hex digests in constant time (lengths are checked first). */
function sameHex(expected: string, given: string): boolean {
  const a = Buffer.from(expected.toLowerCase(), 'utf8');
  const b = Buffer.from(given.toLowerCase(), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Parses a `Digest key1="val1", key2=val2, ...` header value (quoted or
 * bare tokens -algorithm/qop/nc are conventionally sent unquoted). */
function parseDigestHeader(value: string): Record<string, string> {
  const out: Record<string, string> = {};
  const body = value.replace(/^Digest\s+/i, '');
  const re = /(\w+)=(?:"([^"]*)"|([^,\s]+))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) out[m[1]] = m[2] !== undefined ? m[2] : m[3];
  return out;
}

interface ChallengeOpts {
  status: 401 | 407;
  headerName: 'WWW-Authenticate' | 'Proxy-Authenticate';
  stale?: boolean;
}

function sendChallenge(res: any, opts: ChallengeOpts): void {
  const nonce = freshNonce(Date.now());
  const staleParam = opts.stale ? ', stale=true' : '';
  res.send(opts.status, {
    headers: {
      [opts.headerName]: `Digest realm="${REALM}", nonce="${nonce}", algorithm=MD5, qop="auth"${staleParam}`,
    },
  });
}

/**
 * Challenges and verifies SIP digest auth for one request. `mode` picks the
 * RFC-correct challenge type: REGISTER uses 401/WWW-Authenticate against
 * the `Authorization` header (this UA's own credentials); anything else
 * (INVITE) uses 407/Proxy-Authenticate against `Proxy-Authorization` (a
 * downstream/proxied request) -same distinction JsSIP itself expects and
 * handles automatically without any special config on the client side.
 *
 * Returns the authenticated extension (lowercased) on success. On failure
 * it has already sent the appropriate response (401/407 challenge, or 403
 * on a bad/replayed/unknown credential) -callers should just `return`.
 */
export async function requireDigestAuth(req: any, res: any, mode: 'REGISTER' | 'INVITE'): Promise<string | null> {
  const isRegister = mode === 'REGISTER';
  const reqHeader = isRegister ? 'Authorization' : 'Proxy-Authorization';
  const challenge: ChallengeOpts = isRegister
    ? { status: 401, headerName: 'WWW-Authenticate' }
    : { status: 407, headerName: 'Proxy-Authenticate' };

  const raw = req.get(reqHeader);
  if (!raw) { sendChallenge(res, challenge); return null; }

  const p = parseDigestHeader(raw);
  const { username, realm, nonce, uri, response, qop, nc, cnonce } = p;
  if (!username || !nonce || !response || !uri || qop !== 'auth' || !nc || !cnonce) {
    res.send(403, 'Malformed Authorization header');
    return null;
  }
  if (realm !== REALM) { res.send(403, 'Unknown realm'); return null; }

  const now = Date.now();
  const entry = liveNonce(nonce, now);
  if (!entry) { sendChallenge(res, { ...challenge, stale: true }); return null; } // expired/unknown -silently retryable by the client, no re-prompt for credentials
  const ncNum = parseInt(nc, 16);
  if (!Number.isFinite(ncNum) || ncNum <= entry.lastNc) {
    nonces.delete(nonce); // replay attempt (or garbage nc) -burn the nonce rather than allow retrying it
    res.send(403, 'Invalid nonce count');
    return null;
  }

  const extension = username.toLowerCase();
  const source = String(req.source_address ?? 'unknown');
  const bySource = countsAsSource(String(req.protocol ?? ''), source);
  if (isLocked(extensionKey(extension), now) || (bySource && isLocked(sourceKey(source), now))) {
    res.send(403, 'Forbidden'); // locked out -same response as a bad password
    return null;
  }

  // #64: a failed attempt burns its nonce, so each guess needs a fresh
  // challenge, and it counts against the extension (and the source, unless
  // the request came over WebSocket through the browser proxy).
  const fail = (): void => {
    nonces.delete(nonce);
    recordFailure(extensionKey(extension), MAX_FAILURES_PER_EXTENSION, now);
    if (bySource) recordFailure(sourceKey(source), MAX_FAILURES_PER_SOURCE, now);
    res.send(403, 'Forbidden');
  };

  // An unknown/disabled extension, or one with no SIP credential set, has no
  // HA1 and fails like a bad password, so "exists" and "doesn't" look alike.
  const ha2 = md5(`${req.method}:${uri}`);
  const matches = (ha1: string | null): boolean =>
    !!ha1 && sameHex(md5(`${ha1}:${nonce}:${nc}:${cnonce}:${qop}:${ha2}`), response);

  // Reserve this nonce count before the first await: the lookup below can
  // yield, and a second copy of the same request must then fail the check above.
  // A request that fails burns the nonce anyway (fail), so nothing is lost.
  entry.lastNc = ncNum;

  const first = await ha1Lookup(extension, false);
  let ok = matches(first.ha1);
  // #72: right after a password reset or realm change, the cached HA1 can be
  // up to 15 s old, so the client's first REGISTER with the new password
  // would fail and count toward the lockouts. Before counting a failure that
  // came from the cache, re-read the HA1 once from the database.
  if (!ok && first.fromCache) {
    const second = await ha1Lookup(extension, true);
    ok = second.ha1 !== first.ha1 && matches(second.ha1);
  }
  if (!ok) { fail(); return null; }

  return extension; // nc was reserved above, so the next use must be strictly higher
}
