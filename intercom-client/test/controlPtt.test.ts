// Issue #8 / review: control PTT must self-release when `up` is lost, and the
// desk must show that a control panel is holding the mic. No real timers: the
// hold's clock/scheduler are injected, so the whole 45 s window is instant.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ControlPttHold, ControlTalkingNotice, CONTROL_PTT_MAX_HOLD_MS } from '../src/controlPtt.ts';

interface FakeTimer { fn: () => void; at: number }
function fakeHold(maxHoldMs = CONTROL_PTT_MAX_HOLD_MS) {
  let now = 1000;
  let nextId = 0;
  const timers = new Map<number, FakeTimer>();
  const released: string[] = [];
  const hold = new ControlPttHold({
    maxHoldMs,
    now: () => now,
    schedule: (fn, ms) => { const id = ++nextId; timers.set(id, { fn, at: now + ms }); return id; },
    cancel: (handle) => { timers.delete(handle as number); },
    onExpire: (code) => released.push(code),
  });
  const advance = (ms: number) => {
    const target = now + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      now = due[1].at;
      timers.delete(due[0]);
      due[1].fn();
    }
    now = target;
  };
  return { hold, released, advance, timers, get now() { return now; } };
}

test('a control PTT times out after the maximum hold, once', () => {
  const f = fakeHold();
  f.hold.down('floor-a');
  assert.equal(f.hold.isHeld('floor-a'), true);
  assert.equal(f.hold.secondsLeft('floor-a'), 45);
  f.advance(44_000);
  assert.equal(f.hold.isHeld('floor-a'), true);
  assert.deepEqual(f.released, []);
  f.advance(1000);
  assert.equal(f.hold.isHeld('floor-a'), false);
  assert.deepEqual(f.released, ['floor-a']);
  f.advance(60_000);
  assert.deepEqual(f.released, ['floor-a'], 'a stale timer cannot release twice');
});

test('a fresh down keeps the mic open and restarts the hold window', () => {
  const f = fakeHold();
  f.hold.down('floor-a');
  f.advance(40_000);
  f.hold.down('floor-a'); // keep-alive from the button panel
  assert.equal(f.hold.secondsLeft('floor-a'), 45);
  f.advance(10_000); // past the original deadline, inside the new one
  assert.equal(f.hold.isHeld('floor-a'), true);
  assert.deepEqual(f.released, []);
  f.advance(35_000);
  assert.equal(f.hold.isHeld('floor-a'), false);
  assert.deepEqual(f.released, ['floor-a']);
});

test('an explicit up cancels the timer; holds are per group', () => {
  const f = fakeHold();
  f.hold.down('floor-a');
  f.hold.down('floor-b');
  assert.deepEqual(f.hold.heldCodes().sort(), ['floor-a', 'floor-b']);
  assert.equal(f.hold.up('floor-a'), true);
  assert.equal(f.hold.up('floor-a'), false);
  assert.equal(f.hold.up('missing'), false);
  f.advance(120_000);
  assert.equal(f.hold.isHeld('floor-b'), false);
  assert.deepEqual(f.released, ['floor-b']);
});

test('releaseAll cancels every hold and blur can mute all of them', () => {
  const f = fakeHold();
  f.hold.down('floor-a');
  f.hold.down('floor-b');
  assert.deepEqual(f.hold.releaseAll().sort(), ['floor-a', 'floor-b']);
  assert.deepEqual(f.hold.heldCodes(), []);
  f.advance(120_000);
  assert.deepEqual(f.released, []);
});

test('the desk notice names the control panel and the remaining time', () => {
  const html = renderToStaticMarkup(createElement(ControlTalkingNotice, { secondsLeft: 45 }));
  assert.match(html, /Talking via control panel/);
  assert.match(html, /auto-releases in 45s/);
  assert.match(html, /role="status"/);
});
