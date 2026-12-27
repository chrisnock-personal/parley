import assert from 'node:assert/strict';
import { test } from 'node:test';
import { capHealthLog, pruneEndedSessions, SESSION_KEEP_DAYS, HEALTH_LOG_MAX_ROWS, type LimitQuery } from '../src/services/retentionLimits';

// Records each statement and answers with a fixed row count.
function recorder(rowCount: number) {
  const calls: { sql: string; params?: unknown[] }[] = [];
  const q: LimitQuery = async (sql, params) => { calls.push({ sql, params }); return { rowCount }; };
  return { q, calls };
}

test('fixed defaults: sessions kept 365 days, health log capped at 500k rows', () => {
  assert.equal(SESSION_KEEP_DAYS, 365);
  assert.equal(HEALTH_LOG_MAX_ROWS, 500_000);
});

test('ended-session prune never selects active sessions and only uses the age cutoff', async () => {
  const { q, calls } = recorder(3);
  assert.equal(await pruneEndedSessions(q), 3);
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /DELETE FROM intercom_sessions/);
  assert.match(calls[0].sql, /state != 'active'/);
  assert.match(calls[0].sql, /started_at < now\(\) - \(\$1 \|\| ' days'\)::interval/);
  assert.deepEqual(calls[0].params, [365]);
  // Audit log and participant rows are never named: participants go by cascade.
  assert.doesNotMatch(calls[0].sql, /audit_log|participants/);
});

test('ended-session prune treats a null rowCount as zero', async () => {
  const q: LimitQuery = async () => ({ rowCount: null });
  assert.equal(await pruneEndedSessions(q), 0);
});

test('health-log cap keeps the newest rows and deletes the rest (oldest first)', async () => {
  const { q, calls } = recorder(7);
  assert.equal(await capHealthLog(q, 100), 7);
  assert.match(calls[0].sql, /DELETE FROM intercom_endpoint_health_log/);
  assert.match(calls[0].sql, /ORDER BY checked_at DESC, id DESC\s+OFFSET \$1/);
  assert.deepEqual(calls[0].params, [100]);
});

test('health-log cap uses the fixed default when no size is given', async () => {
  const { q, calls } = recorder(0);
  await capHealthLog(q);
  assert.deepEqual(calls[0].params, [HEALTH_LOG_MAX_ROWS]);
});
