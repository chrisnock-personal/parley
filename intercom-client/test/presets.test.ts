// Presets (issue #8): pure logic in src/presets.ts. Run with `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makePreset, presetPlan, PRESET_NAME_MAX } from '../src/presets.ts';

test('a preset keeps its trimmed name and drops repeated groups', () => {
  const p = makePreset('  Show ', ['line-1', 'line-2', 'line-1'], 'id1');
  assert.deepEqual(p, { id: 'id1', name: 'Show', codes: ['line-1', 'line-2'] });
});

test('a preset needs a name', () => {
  assert.equal(typeof makePreset('   ', ['a'], 'id'), 'string');
});

test('a preset needs at least one group', () => {
  assert.equal(typeof makePreset('Show', [], 'id'), 'string');
});

test('a long name is refused', () => {
  assert.equal(typeof makePreset('x'.repeat(PRESET_NAME_MAX + 1), ['a'], 'id'), 'string');
  assert.notEqual(typeof makePreset('x'.repeat(PRESET_NAME_MAX), ['a'], 'id'), 'string');
});

test('applying a preset joins only groups not yet joined', () => {
  const preset = { id: 'p', name: 'Show', codes: ['a', 'b', 'c'] };
  const plan = presetPlan(preset, ['a', 'b', 'c', 'd'], ['b']);
  assert.deepEqual(plan.join, ['a', 'c']);
  assert.deepEqual(plan.missing, []);
});

test('groups a preset names but that are off the buttons are reported, not joined', () => {
  const preset = { id: 'p', name: 'Show', codes: ['a', 'gone'] };
  const plan = presetPlan(preset, ['a'], []);
  assert.deepEqual(plan.join, ['a']);
  assert.deepEqual(plan.missing, ['gone']);
});

test('applying never leaves a group, so nothing in the plan is a leave', () => {
  const preset = { id: 'p', name: 'Show', codes: ['a'] };
  const plan = presetPlan(preset, ['a', 'b'], ['a', 'b']);
  assert.deepEqual(plan.join, []);
});
