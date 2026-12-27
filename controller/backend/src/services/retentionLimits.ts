// src/services/retentionLimits.ts
// Fixed automatic limits for data that grew without a bound (#97, option B):
//  - ended sessions (and their participant rows, by cascade) older than
//    SESSION_KEEP_DAYS. Active sessions are never touched.
//  - endpoint health log: the oldest rows beyond HEALTH_LOG_MAX_ROWS.
// The audit log, database backups and archive files are not touched here.
// No settings: these are fixed defaults, not configurable (option C).

export const SESSION_KEEP_DAYS = 365;
export const HEALTH_LOG_MAX_ROWS = 500_000;

export type LimitQuery = (sql: string, params?: unknown[]) => Promise<{ rowCount: number | null }>;

/** Deletes ended sessions started more than SESSION_KEEP_DAYS ago. Returns rows removed. */
export async function pruneEndedSessions(q: LimitQuery, keepDays = SESSION_KEEP_DAYS): Promise<number> {
  const r = await q(
    `DELETE FROM intercom_sessions
      WHERE state != 'active' AND started_at < now() - ($1 || ' days')::interval`,
    [keepDays]);
  return r.rowCount ?? 0;
}

/** Keeps the newest maxRows health-log rows and deletes the oldest. Returns rows removed. */
export async function capHealthLog(q: LimitQuery, maxRows = HEALTH_LOG_MAX_ROWS): Promise<number> {
  const r = await q(
    `DELETE FROM intercom_endpoint_health_log
      WHERE id IN (
        SELECT id FROM intercom_endpoint_health_log
         ORDER BY checked_at DESC, id DESC
         OFFSET $1)`,
    [maxRows]);
  return r.rowCount ?? 0;
}
