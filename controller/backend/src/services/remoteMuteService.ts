// src/services/remoteMuteService.ts
// The shared write path for remote mutes (issue #9) and its two extensions in
// issue #24: "mute everyone but…" from the console, and moderators muting
// people from their intercom client. All three go through the same DB record
// (intercom_group_mutes) and pbx-core's POST /mute, so pbx-core's 60 s reload
// and rejoin enforcement see the same state whichever route changed it.
//
// Dependencies are passed in rather than imported so the ordering and undo
// guarantees can be tested without Postgres or pbx-core.
import { createError } from '../middleware/errorHandler';
import { planBulkMute, undoEntries, type MuteState, type SavedMute } from './mutePlan';

export interface MuteQuery {
  <T extends object = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[]; rowCount?: number | null }>;
}
export type MuteSetter = (group: string, extension: string, muted: boolean, by: string) => Promise<{ applied: number }>;

export interface MuteDeps {
  query: MuteQuery;
  setMute: MuteSetter;
  // Who is in the group right now, from pbx-core. "Mute everyone but…" acts
  // on the live participants shown on the console, not on everyone who has
  // ever been given a button for the group.
  listLiveMembers: (group: string) => Promise<string[]>;
  // Optional only for tests; production passes withTransaction's adapter so
  // the bulk snapshot and the individual mutes are written together.
  transaction?: <T>(fn: (q: MuteQuery) => Promise<T>) => Promise<T>;
}

export interface GroupMuteParams {
  groupId: string; group: string; extension: string; muted: boolean; by: string;
  // Moderator mutes must not take over a mute someone else already set:
  // otherwise "unmute only your own" could be bypassed in two clicks.
  onlyIfUnmuted?: boolean;
}

const lower = (s: string) => s.toLowerCase();
const inTx = <T>(deps: MuteDeps, fn: (q: MuteQuery) => Promise<T>): Promise<T> =>
  deps.transaction ? deps.transaction(fn) : fn(deps.query);

/** One person, from either the console or a moderator. `by` is the label the
 * muted person's client shows; the caller writes the real actor to the audit
 * log separately. */
export async function setGroupMute(deps: MuteDeps, p: GroupMuteParams): Promise<{ applied: number }> {
  if (p.muted && p.onlyIfUnmuted) {
    const { rows } = await deps.query<{ extension: string }>(
      `INSERT INTO intercom_group_mutes (group_id, extension, muted_by) VALUES ($1, $2, $3)
       ON CONFLICT (group_id, extension) DO NOTHING RETURNING extension`,
      [p.groupId, p.extension, p.by]);
    if (!rows.length) return { applied: 0 }; // keep the existing owner
  } else if (p.muted) {
    await deps.query(
      `INSERT INTO intercom_group_mutes (group_id, extension, muted_by) VALUES ($1, $2, $3)
       ON CONFLICT (group_id, extension) DO UPDATE SET muted_by = EXCLUDED.muted_by, muted_at = now()`,
      [p.groupId, p.extension, p.by]);
  } else {
    await deps.query(`DELETE FROM intercom_group_mutes WHERE group_id = $1 AND extension = $2`, [p.groupId, p.extension]);
  }
  return deps.setMute(p.group, p.extension, p.muted, p.by);
}

interface MemberRow { extension: string; muted_by: string | null; muted_at: Date | string | null }
interface BulkRow {
  extensions: string[];
  except_extensions: string[];
  previous_mutes: SavedMute[] | string;
  muted_by: string;
  muted_at: Date | string;
}

async function loadMembers(deps: MuteDeps, groupId: string, group: string): Promise<MuteState[]> {
  const [live, mutes] = await Promise.all([
    deps.listLiveMembers(group),
    deps.query<MemberRow>(`SELECT extension, muted_by, muted_at FROM intercom_group_mutes WHERE group_id = $1`, [groupId]),
  ]);
  const mutedByExt = new Map(mutes.rows.map((m) => [lower(m.extension), m]));
  const seen = new Set<string>();
  const members: MuteState[] = [];
  for (const extension of live) {
    const key = lower(extension);
    if (seen.has(key)) continue; // a second leg for the same person
    seen.add(key);
    const m = mutedByExt.get(key);
    members.push({ extension, mutedBy: m?.muted_by ?? null, mutedAt: m?.muted_at ?? null });
  }
  return members;
}

function savedOf(v: SavedMute[] | string): SavedMute[] {
  return typeof v === 'string' ? JSON.parse(v) as SavedMute[] : v ?? [];
}

/** A moderator may unmute only someone they muted themselves. A Director
 * mute or a bulk mute stays binding until the Director undoes it. The label
 * carries the moderator's display name, which can change, so ownership is
 * matched on the extension in the `Moderator Name (ext)` suffix. */
export async function moderatorCanUnmute(deps: MuteDeps, p: {
  groupId: string; extension: string; actorExtension: string;
}): Promise<boolean> {
  const { rows } = await deps.query<{ muted_by: string }>(
    `SELECT muted_by FROM intercom_group_mutes WHERE group_id = $1 AND extension = $2`,
    [p.groupId, p.extension]);
  const owner = /^Moderator .* \(([^)]+)\)$/.exec(rows[0]?.muted_by ?? '');
  return !!owner && owner[1].toLowerCase() === p.actorExtension.toLowerCase();
}

/** Mute every member of a group except the named people, saving a snapshot
 * for a one-step undo. Only one bulk mute can be active per group: starting
 * another before Undo would overwrite the original snapshot. pbx-core is
 * called after the DB commit; a failure there is reported (and the 60 s DB
 * sync will pick the change up anyway). */
export async function applyBulkMute(deps: MuteDeps, p: {
  groupId: string; group: string; except: string[]; actor: string; by: string;
}): Promise<{ targets: string[]; spared: string[]; saved: number; failed: string[] }> {
  const members = await loadMembers(deps, p.groupId, p.group);
  const plan = planBulkMute(members, p.except);
  if (plan.unknown.length) {
    throw createError(`Not in this group: ${plan.unknown.join(', ')}`, 400);
  }
  const saved = JSON.stringify(plan.saved);
  await inTx(deps, async (q) => {
    // The uniqueness check and the snapshot insert must be one statement:
    // two bulk mutes clicked together can both pass an earlier SELECT.
    const { rows: inserted } = await q<{ group_id: string }>(
      `INSERT INTO intercom_group_bulk_mutes (group_id, extensions, except_extensions, previous_mutes, muted_by)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (group_id) DO NOTHING RETURNING group_id`,
      [p.groupId, plan.targets, plan.spared, saved, p.actor]);
    if (!inserted.length) {
      throw createError('Undo the current bulk mute before starting another', 409);
    }
    await q(`DELETE FROM intercom_group_mutes WHERE group_id = $1 AND extension = ANY($2::text[])`, [p.groupId, plan.targets]);
    await q(
      `INSERT INTO intercom_group_mutes (group_id, extension, muted_by)
       SELECT $1, ext, $3 FROM unnest($2::text[]) AS ext
       ON CONFLICT (group_id, extension) DO UPDATE SET muted_by = EXCLUDED.muted_by, muted_at = now()`,
      [p.groupId, plan.targets, p.by]);
  });

  const failed: string[] = [];
  for (const extension of plan.targets) {
    try { await deps.setMute(p.group, extension, true, p.by); }
    catch (err) { failed.push(extension); console.error(`[mute] bulk mute of ${extension} in ${p.group} failed:`, err); }
  }
  return { targets: plan.targets, spared: plan.spared, saved: plan.saved.length, failed };
}

/** Undo an active bulk mute: restore the snapshot, then remove the snapshot.
 * No-op (null) if nobody has run a bulk mute in this group. */
export async function undoBulkMute(deps: MuteDeps, p: {
  groupId: string; group: string; by: string;
}): Promise<{ targets: string[]; spared: string[]; restored: number; failed: string[] } | null> {
  const { rows } = await deps.query<BulkRow>(
    `SELECT extensions, except_extensions, previous_mutes, muted_by, muted_at
       FROM intercom_group_bulk_mutes WHERE group_id = $1`, [p.groupId]);
  const row = rows[0];
  if (!row) return null;
  const saved = savedOf(row.previous_mutes);
  const entries = undoEntries(row.extensions, saved);
  await inTx(deps, async (q) => {
    await q(`DELETE FROM intercom_group_mutes WHERE group_id = $1 AND extension = ANY($2::text[])`, [p.groupId, row.extensions]);
    if (saved.length) {
      await q(
        `INSERT INTO intercom_group_mutes (group_id, extension, muted_by, muted_at)
         SELECT $1, m->>'extension', m->>'by', (m->>'at')::timestamptz
           FROM jsonb_array_elements($2::jsonb) AS m
         ON CONFLICT (group_id, extension) DO UPDATE SET muted_by = EXCLUDED.muted_by, muted_at = EXCLUDED.muted_at`,
        [p.groupId, JSON.stringify(saved)]);
    }
    await q(`DELETE FROM intercom_group_bulk_mutes WHERE group_id = $1`, [p.groupId]);
  });

  const failed: string[] = [];
  for (const e of entries) {
    try { await deps.setMute(p.group, e.extension, e.muted, e.muted ? e.by : p.by); }
    catch (err) { failed.push(e.extension); console.error(`[mute] undo of ${e.extension} in ${p.group} failed:`, err); }
  }
  return { targets: row.extensions, spared: row.except_extensions ?? [], restored: saved.length, failed };
}

export interface BulkMuteState {
  group: string; name: string; except: string[]; by: string; at: string; count: number;
}

/** What the console needs to show the one Undo button per group. */
export async function listBulkMutes(deps: MuteDeps): Promise<BulkMuteState[]> {
  const { rows } = await deps.query<{
    dial_code: string; name: string; except_extensions: string[]; muted_by: string; muted_at: Date | string; count: number;
  }>(
    `SELECT g.dial_code, g.name, b.except_extensions, b.muted_by, b.muted_at,
            cardinality(b.extensions)::int AS count
       FROM intercom_group_bulk_mutes b JOIN intercom_groups g ON g.id = b.group_id
      ORDER BY g.name`);
  return rows.map((r) => ({
    group: r.dial_code, name: r.name, except: r.except_extensions ?? [], by: r.muted_by,
    at: r.muted_at instanceof Date ? r.muted_at.toISOString() : r.muted_at, count: Number(r.count) || 0,
  }));
}
