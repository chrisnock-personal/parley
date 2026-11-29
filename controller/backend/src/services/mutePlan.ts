// Pure planning for issue #24's "mute everyone but…". No DB, no HTTP: the
// service layer loads the group's holders and saved mutes, asks this module
// who to change, then writes the result. Kept separate so the undo guarantee
// (restore exactly what was there before) can be tested offline.
export interface MuteState {
  extension: string;
  mutedBy?: string | null;
  mutedAt?: string | Date | null;
}

export interface SavedMute {
  extension: string;
  by: string;
  at: string;
}

export interface UndoEntry {
  extension: string;
  muted: boolean;
  by: string;
}

const lower = (s: string) => s.toLowerCase();
const iso = (v: string | Date | null | undefined) =>
  v instanceof Date ? v.toISOString() : typeof v === 'string' ? v : new Date(0).toISOString();

/** Everyone in `members` except the chosen ones gets muted. Extensions are
 * compared case-insensitively, as everywhere else in this codebase (SIP
 * extensions and client logins). `unknown` stops a typo in the exception
 * list from silently muting someone the operator meant to keep talking. */
export function planBulkMute(members: MuteState[], except: string[]): {
  targets: string[]; saved: SavedMute[]; unknown: string[]; spared: string[];
} {
  const byLower = new Map(members.map((m) => [lower(m.extension), m]));
  const exceptLower = new Set(except.map(lower));
  const unknown = [...exceptLower].filter((e) => !byLower.has(e)).map((e) => except.find((x) => lower(x) === e)!);
  const targets = members.filter((m) => !exceptLower.has(lower(m.extension))).map((m) => m.extension);
  const spared = members.filter((m) => exceptLower.has(lower(m.extension))).map((m) => m.extension);
  const saved = members
    .filter((m) => !exceptLower.has(lower(m.extension)) && m.mutedBy)
    .map((m) => ({ extension: m.extension, by: m.mutedBy!, at: iso(m.mutedAt) }));
  return { targets, saved, unknown, spared };
}

/** Undo is the exact inverse of a bulk action: a target that was muted before
 * keeps their original mute (and its "muted by" label); everyone else is
 * unmuted. People who were spared were never touched. */
export function undoEntries(targets: string[], saved: SavedMute[]): UndoEntry[] {
  const byLower = new Map(saved.map((s) => [lower(s.extension), s]));
  return targets.map((extension) => {
    const s = byLower.get(lower(extension));
    return s ? { extension, muted: true, by: s.by } : { extension, muted: false, by: '' };
  });
}
