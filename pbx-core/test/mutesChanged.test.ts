// The 60 s mute sync pokes the transcriber only when the set of mutes changed
// (parley #82), so a mute set in the console reaches the tap without waiting
// for its next poll.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mutesChanged } from '../src/mutes';

const m = (by = 'console', at = 1) => ({ by, at });

test('same set of mutes: no change', () => {
  const a = new Map([['g|101', m()]]);
  const b = new Map([['g|101', m('console', 2)]]);
  assert.equal(mutesChanged(a, b), false);
  assert.equal(mutesChanged(new Map(), new Map()), false);
});

test('a mute added or removed by another process: changed', () => {
  assert.equal(mutesChanged(new Map(), new Map([['g|101', m()]])), true);
  assert.equal(mutesChanged(new Map([['g|101', m()]]), new Map()), true);
});

test('one mute swapped for another of the same count: changed', () => {
  const a = new Map([['g|101', m()]]);
  const b = new Map([['g|102', m()]]);
  assert.equal(mutesChanged(a, b), true);
});
