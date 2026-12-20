// src/db.ts -the one narrow exception to pbx-core being database-free (see
// config.ts's comment and CLAUDE.md's design decisions): read-only lookups
// of what pbx-core needs per call and can't get any other way:
//  * a directory user's precomputed SIP digest credential (digestAuth.ts),
//    plus, in the same row/query, whether they're SIP-REC recorded and
//    their display name (siprec.ts's metadata);
//  * the global SIP-REC recording server URI (system_settings);
//  * remote mutes (intercom_group_mutes, issue #19) and whether a member is a
//    listener in a listen-only group (issue #21).
// No writes, and all short-TTL cached -everything else pbx-core does stays
// exactly as in-memory/stateless as before.
import { Pool } from 'pg';
import { config } from './config';

const pool = new Pool({
  host: config.db.host,
  port: config.db.port,
  database: config.db.database,
  user: config.db.user,
  password: config.db.password,
  max: 5,
});
pool.on('error', (err) => console.error('[db] unexpected pool error:', err.message));

// The controller drops a cached credential when a directory user is reset,
// created, disabled, renamed or deleted (issue #81). A NOTIFY reaches only a
// session that is LISTENing, so one connection is held for the process's life.
void (async () => {
  try {
    const client = await pool.connect();
    client.on('notification', (msg) => {
      if (msg.channel === 'intercom_directory_changes' && msg.payload) dropUserPolicy(msg.payload);
    });
    client.on('error', (err) => console.error('[db] listen connection error:', err.message));
    await client.query('LISTEN intercom_directory_changes');
  } catch (err) {
    console.error('[db] could not listen for directory changes:', (err as Error).message);
  }
})();

// Short -just enough to absorb a REGISTER's two-request challenge round
// trip and a call's setup, without leaving credential or recording-policy
// changes stale for long.
const CACHE_TTL_MS = 15_000;

export interface UserPolicy {
  ha1: string | null;     // null: unknown/disabled user, or no SIP credential set yet
  siprecEnabled: boolean;
  name: string | null;
}

// `rechecked`: this entry was filled by a fresh database read (digestAuth asks
// for one only after a cached failure), so a cached "no such user" in it has
// already had its one re-read in this window.
const userCache = new Map<string, { value: UserPolicy; expiresAt: number; rechecked: boolean }>();
const USER_CACHE_MAX = 1000; // a cap as well as the sweep: guessing names must not grow memory

/** Drops expired entries before a write, so guessing many extension names
 * cannot grow the cache without limit (each entry is short-lived anyway). */
function sweepUserCache(now: number): void {
  for (const [k, e] of userCache) if (e.expiresAt <= now) userCache.delete(k);
  while (userCache.size >= USER_CACHE_MAX) userCache.delete(userCache.keys().next().value as string);
}

/** Drops one extension's cached credential (a password reset or a new user:
 * called from the NOTIFY listener below). */
export function dropUserPolicy(extension: string): void {
  userCache.delete(extension.toLowerCase());
}

/** Per-extension lookup (case-insensitive). A missing or disabled user comes
 * back as { ha1: null, siprecEnabled: false, name: null }. */
export async function getUserPolicy(extension: string): Promise<UserPolicy> {
  return (await lookupUserPolicy(extension, false)).value;
}

/** Like getUserPolicy, but says whether the answer came from the cache, and
 * `fresh` skips the cache (and refills it from the database). */
async function lookupUserPolicy(
  extension: string,
  fresh: boolean,
): Promise<{ value: UserPolicy; fromCache: boolean; rechecked: boolean }> {
  const key = extension.toLowerCase();
  const now = Date.now();
  const cached = userCache.get(key);
  if (!fresh && cached && cached.expiresAt > now) {
    return { value: cached.value, fromCache: true, rechecked: cached.rechecked };
  }

  const { rows } = await pool.query<{ sip_ha1: string | null; siprec_enabled: boolean; name: string }>(
    `SELECT sip_ha1, siprec_enabled, name FROM intercom_directory_users
      WHERE LOWER(extension) = $1 AND enabled = TRUE`,
    [key],
  );
  const r = rows[0];
  const value: UserPolicy = { ha1: r?.sip_ha1 ?? null, siprecEnabled: !!r?.siprec_enabled, name: r?.name ?? null };
  sweepUserCache(now);
  userCache.set(key, { value, expiresAt: now + CACHE_TTL_MS, rechecked: fresh });
  return { value, fromCache: false, rechecked: fresh };
}

/** sip_ha1 for a directory user by extension -see digestAuth.ts. `fromCache`
 * tells the caller the value may be up to CACHE_TTL_MS old; `fresh` re-reads
 * it from the database (#72: a password reset or realm change must not make
 * the client's first REGISTER fail against the old cached HA1).
 *
 * A cached "no such user" gets one fresh re-read per cache window (so a user
 * created inside the window registers). After that re-read, repeat misses for
 * the same name are answered from the cache, so guessing one unknown name
 * costs at most two database reads per window, not one per REGISTER. */
export async function lookupHa1(extension: string, fresh = false): Promise<{ ha1: string | null; fromCache: boolean }> {
  const { value, fromCache, rechecked } = await lookupUserPolicy(extension, fresh);
  const repeatMiss = value.ha1 === null && rechecked;
  return { ha1: value.ha1, fromCache: fromCache && !repeatMiss };
}

/** Every remote mute, by group dial code (issue #19). */
export async function loadMutes(): Promise<{ group: string; extension: string; by: string; at: number }[]> {
  const { rows } = await pool.query<{ dial_code: string; extension: string; muted_by: string; muted_at: Date }>(
    `SELECT g.dial_code, m.extension, m.muted_by, m.muted_at
       FROM intercom_group_mutes m JOIN intercom_groups g ON g.id = m.group_id`);
  return rows.map((r) => ({ group: r.dial_code, extension: r.extension, by: r.muted_by, at: r.muted_at.getTime() }));
}

const listenerCache = new Map<string, { value: boolean; expiresAt: number }>();

/** True when the group is listen-only (mode 'announce') and this extension
 * isn't one of its talkers (issue #21): their media is blocked, so a client
 * that offers audio anyway still isn't heard. */
export async function isListener(groupCode: string, extension: string): Promise<boolean> {
  const key = `${groupCode}/${extension.toLowerCase()}`;
  const cached = listenerCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  const { rows } = await pool.query<{ mode: string; can_talk: boolean | null }>(
    `SELECT g.mode, b.can_talk
       FROM intercom_groups g
       LEFT JOIN intercom_directory_users u ON LOWER(u.extension) = $2
       LEFT JOIN intercom_directory_user_buttons b ON b.target_group_id = g.id AND b.directory_user_id = u.id
      WHERE g.dial_code = $1`, [groupCode, extension.toLowerCase()]);
  const value = rows[0]?.mode === 'announce' && !rows.some((r) => r.can_talk);
  listenerCache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
  return value;
}

let srsCache: { value: string | null; expiresAt: number } | null = null;

/** The global SIP-REC recording server URI (console: Settings), or null if
 * recording is off globally. */
export async function getSrsUri(): Promise<string | null> {
  if (srsCache && srsCache.expiresAt > Date.now()) return srsCache.value;
  const { rows } = await pool.query<{ value: string | null }>(
    `SELECT value FROM system_settings WHERE key = 'siprec_srs_uri'`,
  );
  const value = rows[0]?.value?.trim() || null;
  srsCache = { value, expiresAt: Date.now() + CACHE_TTL_MS };
  return value;
}
