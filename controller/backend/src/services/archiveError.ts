// src/services/archiveError.ts -the last transcript archive run that failed
// (#104). Kept apart from settingsService (which loads the database pool) so
// it can be tested without configuration.

/** Read-only: set by the retention run, cleared by the next run that archives
 * without a failure. */
export interface ArchiveError {
  group: string;   // the group's dial code
  message: string;
  at: string;      // ISO time
}

/** The stored value, or null when there is none or it isn't usable. */
export function parseArchiveError(raw: string | null | undefined): ArchiveError | null {
  try {
    const e = JSON.parse(raw ?? 'null') as Partial<ArchiveError> | null;
    if (e && typeof e.group === 'string' && typeof e.message === 'string' && typeof e.at === 'string') {
      return { group: e.group, message: e.message, at: e.at };
    }
  } catch { /* none */ }
  return null;
}
