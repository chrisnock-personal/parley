// Issue #24: the bulk-mute plan and its DB/pbx-core choreography, exercised
// with injected dependencies (no Postgres, pbx-core or console login needed).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planBulkMute, undoEntries } from '../src/services/mutePlan';
import {
  applyBulkMute, moderatorCanUnmute, setGroupMute, undoBulkMute,
  type MuteDeps, type MuteQuery,
} from '../src/services/remoteMuteService';

interface Call { sql: string; params: unknown[] }
type Handler = (sql: string, params: unknown[]) => { rows: Record<string, unknown>[]; rowCount?: number | null };

function fakeDeps(handler: Handler, setMute: MuteDeps['setMute'] = async () => ({ applied: 1 })) {
  const calls: Call[] = [];
  const query = (async (sql: string, params: unknown[] = []) => {
    calls.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
    return handler(sql, params);
  }) as MuteQuery;
  const deps: MuteDeps = {
    query,
    setMute: (group, extension, muted, by) => {
      setCalls.push({ group, extension, muted, by });
      return setMute(group, extension, muted, by);
    },
    listLiveMembers: async () => ['1001', '1002', '1003'],
    // Run the callback against the same fake query; the real deps use
    // withTransaction's client instead.
    transaction: async (fn) => fn(query),
  };
  const setCalls: { group: string; extension: string; muted: boolean; by: string }[] = [];
  return { deps, calls, setCalls };
}

test('the exception list is matched case-insensitively, and unknown names are caught', () => {
  const plan = planBulkMute([
    { extension: '1001' },
    { extension: '1002', mutedBy: 'Moderator Bob', mutedAt: '2026-11-29T09:00:00.000Z' },
    { extension: '1003' },
  ], ['1001', '9999']);
  assert.deepEqual(plan.targets, ['1002', '1003']);
  assert.deepEqual(plan.spared, ['1001']);
  assert.deepEqual(plan.unknown, ['9999']);
  assert.deepEqual(plan.saved, [{ extension: '1002', by: 'Moderator Bob', at: '2026-11-29T09:00:00.000Z' }]);
});

test('undo restores exactly the mutes that existed before the bulk action', () => {
  const entries = undoEntries(['1002', '1003'], [
    { extension: '1002', by: 'Moderator Bob', at: '2026-11-29T09:00:00.000Z' },
  ]);
  assert.deepEqual(entries, [
    { extension: '1002', muted: true, by: 'Moderator Bob' },
    { extension: '1003', muted: false, by: '' },
  ]);
});

test('one person writes the DB record first, then calls pbx-core with the display label', async () => {
  const { deps, calls, setCalls } = fakeDeps(() => ({ rows: [] }));
  await setGroupMute(deps, { groupId: 'g1', group: 'floor-a', extension: '1002', muted: true, by: 'the Director' });
  assert.match(calls[0].sql, /INSERT INTO intercom_group_mutes/);
  assert.deepEqual(calls[0].params, ['g1', '1002', 'the Director']);
  assert.deepEqual(setCalls, [{ group: 'floor-a', extension: '1002', muted: true, by: 'the Director' }]);
});

test('a moderator mute does not take over someone else\'s mute', async () => {
  const { deps, calls, setCalls } = fakeDeps(() => ({ rows: [] }));
  const out = await setGroupMute(deps, {
    groupId: 'g1', group: 'floor-a', extension: '1002', muted: true,
    by: 'Moderator Alice (1001)', onlyIfUnmuted: true,
  });
  assert.deepEqual(out, { applied: 0 });
  assert.match(calls[0].sql, /ON CONFLICT \(group_id, extension\) DO NOTHING RETURNING extension/);
  assert.deepEqual(setCalls, []);
});

test('a moderator mute does call pbx-core when nobody had muted the target', async () => {
  const { deps, setCalls } = fakeDeps(() => ({ rows: [{ extension: '1002' }] }));
  const out = await setGroupMute(deps, {
    groupId: 'g1', group: 'floor-a', extension: '1002', muted: true,
    by: 'Moderator Alice (1001)', onlyIfUnmuted: true,
  });
  assert.deepEqual(out, { applied: 1 });
  assert.deepEqual(setCalls, [{ group: 'floor-a', extension: '1002', muted: true, by: 'Moderator Alice (1001)' }]);
});

test('unmute ownership survives a moderator rename but rejects a Director label', async () => {
  const { deps } = fakeDeps(() => ({ rows: [{ muted_by: 'Moderator A. Changed (1001)' }] }));
  assert.equal(await moderatorCanUnmute(deps, {
    groupId: 'g1', extension: '1002', actorExtension: '1001',
  }), true);
  const { deps: directorDeps } = fakeDeps(() => ({ rows: [{ muted_by: 'the Director' }] }));
  assert.equal(await moderatorCanUnmute(directorDeps, {
    groupId: 'g1', extension: '1002', actorExtension: '1001',
  }), false);
});

test('mute everyone but… saves a snapshot in the same transaction as the mutes', async () => {
  const mutedAt = new Date('2026-11-29T09:00:00.000Z');
  const { deps, calls, setCalls } = fakeDeps((sql) => {
    if (sql.includes('JOIN intercom_directory_users u')) {
      return { rows: [
        { extension: '1001', muted_by: null, muted_at: null },
        { extension: '1002', muted_by: null, muted_at: null },
        { extension: '1003', muted_by: null, muted_at: null },
      ] };
    }
    if (sql.includes('FROM intercom_group_mutes WHERE group_id')) {
      return { rows: [{ extension: '1002', muted_by: 'Moderator Bob', muted_at: mutedAt }] };
    }
    if (sql.includes('INSERT INTO intercom_group_bulk_mutes')) {
      return { rows: [{ group_id: 'g1' }], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  });

  const out = await applyBulkMute(deps, {
    groupId: 'g1', group: 'floor-a', except: ['1001'], actor: 'director@example.test', by: 'the Director',
  });

  assert.deepEqual(out, { targets: ['1002', '1003'], spared: ['1001'], saved: 1, failed: [] });
  const snapshot = calls.find((c) => c.sql.includes('INSERT INTO intercom_group_bulk_mutes'))!;
  assert.ok(snapshot, 'a snapshot was written');
  assert.deepEqual(snapshot.params[1], ['1002', '1003']);
  assert.deepEqual(snapshot.params[2], ['1001']);
  assert.deepEqual(JSON.parse(snapshot.params[3] as string), [
    { extension: '1002', by: 'Moderator Bob', at: mutedAt.toISOString() },
  ]);
  const saveMutes = calls.filter((c) => c.sql.includes('INSERT INTO intercom_group_mutes'));
  assert.equal(saveMutes.length, 1, 'all targets are inserted in one statement');
  assert.deepEqual(saveMutes[0].params[1], ['1002', '1003']);
  assert.deepEqual(setCalls.map((c) => c.extension), ['1002', '1003']);
  assert.ok(setCalls.every((c) => c.muted && c.by === 'the Director'));
});

test('a second bulk mute is refused while the first can still be undone', async () => {
  const { deps, calls, setCalls } = fakeDeps(() => ({ rows: [], rowCount: 1 }));
  await assert.rejects(
    () => applyBulkMute(deps, {
      groupId: 'g1', group: 'floor-a', except: ['1001'], actor: 'director@example.test', by: 'the Director',
    }),
    /Undo the current bulk mute/,
  );
  assert.deepEqual(setCalls, []);
  assert.ok(!calls.some((c) => c.sql.includes('INSERT INTO intercom_group_mutes')),
    'the losing request does not overwrite any mutes');
});

test('undo restores the saved mute and unmutes targets that were clear before', async () => {
  const { deps, calls, setCalls } = fakeDeps((sql) => {
    if (sql.includes('FROM intercom_group_bulk_mutes')) {
      return { rows: [{
        extensions: ['1002', '1003'], except_extensions: ['1001'],
        previous_mutes: [{ extension: '1002', by: 'Moderator Bob', at: '2026-11-29T09:00:00.000Z' }],
        muted_by: 'director@example.test', muted_at: new Date('2026-11-29T09:15:00.000Z'),
      }] };
    }
    return { rows: [], rowCount: 1 };
  });

  const out = await undoBulkMute(deps, { groupId: 'g1', group: 'floor-a', by: 'editor@example.test' });

  assert.deepEqual(out?.targets, ['1002', '1003']);
  assert.equal(out?.restored, 1);
  assert.deepEqual(setCalls, [
    { group: 'floor-a', extension: '1002', muted: true, by: 'Moderator Bob' },
    { group: 'floor-a', extension: '1003', muted: false, by: 'editor@example.test' },
  ]);
  assert.ok(calls.some((c) => c.sql.includes('jsonb_array_elements')), 'the old mute is restored, not just deleted');
  assert.ok(calls.some((c) => c.sql.includes('DELETE FROM intercom_group_bulk_mutes')), 'the snapshot is consumed');
});

test('undo with no active bulk mute is a no-op', async () => {
  const { deps, setCalls } = fakeDeps(() => ({ rows: [] }));
  assert.equal(await undoBulkMute(deps, { groupId: 'g1', group: 'floor-a', by: 'x' }), null);
  assert.deepEqual(setCalls, []);
});
