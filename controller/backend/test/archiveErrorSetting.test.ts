// The last failed archive run (#104) is read back from settings only when it
// has the fields Settings needs; anything else shows no warning.
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { parseArchiveError } from '../src/services/archiveError';

test('reads a stored failed run', () => {
  const raw = JSON.stringify({ group: '1001', message: 'nope', at: '2026-12-24T06:00:00.000Z' });
  assert.deepEqual(parseArchiveError(raw), { group: '1001', message: 'nope', at: '2026-12-24T06:00:00.000Z' });
});

test('no failed run for missing or malformed values', () => {
  for (const raw of [null, undefined, '', 'null', '{', '[]', JSON.stringify({ group: '1001' })]) {
    assert.equal(parseArchiveError(raw), null, String(raw));
  }
});
