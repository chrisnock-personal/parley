// Issue #8: only the four narrow shapes from the control API may drive a
// browser action. Run with `npm test` from intercom-client.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseControlCommand } from '../src/controlCommands.ts';

test('the four allowed commands parse to their typed shapes', () => {
  assert.deepEqual(parseControlCommand({ id: 'c1', kind: 'group_join', code: 'floor-a' }),
    { id: 'c1', kind: 'group_join', code: 'floor-a' });
  assert.deepEqual(parseControlCommand({ id: 'c2', kind: 'group_leave', code: 'floor-b' }),
    { id: 'c2', kind: 'group_leave', code: 'floor-b' });
  assert.deepEqual(parseControlCommand({ id: 'c3', kind: 'preset_trigger', name: 'Show' }),
    { id: 'c3', kind: 'preset_trigger', name: 'Show' });
  assert.deepEqual(parseControlCommand({ id: 'c4', kind: 'ptt', code: 'floor-a', held: false }),
    { id: 'c4', kind: 'ptt', code: 'floor-a', held: false });
});

test('unknown, malformed or extra-field frames are ignored', () => {
  assert.equal(parseControlCommand({ id: 'c1', kind: 'group_mute', code: 'floor-a' }), null);
  assert.equal(parseControlCommand({ kind: 'group_join', code: 'floor-a' }), null);
  assert.equal(parseControlCommand({ id: 'c1', kind: 'group_join' }), null);
  assert.equal(parseControlCommand({ id: 'c1', kind: 'group_join', code: '' }), null);
  assert.equal(parseControlCommand({ id: 'c1', kind: 'group_join', code: '../evil' }), null);
  assert.equal(parseControlCommand({ id: 'c1', kind: 'ptt', code: 'floor-a', held: 'yes' }), null);
  assert.equal(parseControlCommand({ id: 'c1', kind: 'ptt', code: 'floor-a', held: false, muted: true }), null);
  assert.equal(parseControlCommand('group_join'), null);
  assert.equal(parseControlCommand(null), null);
});
