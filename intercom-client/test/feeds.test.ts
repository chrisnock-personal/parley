// Feed ducking (issue #10): pure logic in src/feeds.ts. Run with `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DuckGate, FEED_DUCK_FACTOR, FEED_DUCK_HOLD_MS, othersTalking } from '../src/feeds.ts';

test('a feed is not ducked when nobody else is talking', () => {
  const gate = new DuckGate(FEED_DUCK_HOLD_MS);
  assert.equal(gate.update(1000, false), false);
});

test('a feed is ducked while another slot talks', () => {
  const gate = new DuckGate(FEED_DUCK_HOLD_MS);
  assert.equal(gate.update(1000, true), true);
});

test('the duck holds for the hold time after others stop talking', () => {
  const gate = new DuckGate(1500);
  gate.update(1000, true);
  assert.equal(gate.update(2000, false), true); // still inside the hold
  assert.equal(gate.update(2499, false), true);
  assert.equal(gate.update(2500, false), false); // hold has run out
});

test('talk during the hold extends it', () => {
  const gate = new DuckGate(1500);
  gate.update(1000, true);
  assert.equal(gate.update(2000, true), true);
  assert.equal(gate.releaseAt(), 3500);
  assert.equal(gate.update(3000, false), true);
  assert.equal(gate.update(3500, false), false);
});

test('a feed ignores its own audio', () => {
  assert.equal(othersTalking('line:7', ['line:7']), false);
  assert.equal(othersTalking('line:7', ['line:7', 'line:8']), true);
  assert.equal(othersTalking('line:7', ['icm']), true);
  assert.equal(othersTalking('line:7', []), false);
});

test('two ticked feeds do not duck each other', () => {
  const feeds = ['line:7', 'line:8'];
  assert.equal(othersTalking('line:7', feeds, feeds), false);
  assert.equal(othersTalking('line:8', feeds, feeds), false);
  assert.equal(othersTalking('line:7', [...feeds, 'icm'], feeds), true);
});

test('a slot turned down to zero does not duck a feed', () => {
  const audible = (slot: string) => slot !== 'icm';
  assert.equal(othersTalking('line:7', ['icm'], [], audible), false);
  assert.equal(othersTalking('line:7', ['icm', 'line:9'], [], audible), true);
});

test('the duck factor is 30 percent', () => {
  assert.equal(FEED_DUCK_FACTOR, 0.3);
});
