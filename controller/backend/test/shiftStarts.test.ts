// GH #102: a repeated shift start time is refused, not merged away.
// The checks run before any database call, so no Postgres is needed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import './dumpRestoreEnv';
import { updateSettings } from '../src/services/settingsService';

test('repeated shift start times are refused with a message', async () => {
  await assert.rejects(
    updateSettings('tester', { shift_starts: ['06:00', '06:00'] }),
    /Two shifts start at the same time/,
  );
});

test('an empty shift start list is still refused', async () => {
  await assert.rejects(updateSettings('tester', { shift_starts: [] }), /shift_starts must be 1-12 times/);
});
