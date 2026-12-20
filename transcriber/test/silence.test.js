// Muted and listener members (parley #82): their audio is dropped before the
// segmenter, the sentence in progress ends with only pre-mute speech, and no
// earlier words leak after unmute. Uses a real speech recording (16 kHz mono
// 16-bit WAV, about 7.4 s, two utterances of about 1.5 s and 2.9 s).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Segmenter } = require('../dist/segmenter');
const { isSilenced, applyStatus } = require('../dist/silence');

const SR = 16000, FR = 320;
const wav = fs.readFileSync(path.join(__dirname, 'fixtures', 'said.wav'));
const speech = new Int16Array(wav.buffer.slice(wav.byteOffset + 44, wav.byteOffset + wav.length));
const secs = (ms) => new Int16Array(Math.round(SR * ms / 1000));

function harness() {
  const got = [];
  const seg = new Segmenter({ pauseMs: 300, maxSegmentMs: 10000 }, (u) => got.push(u.pcm.length / SR));
  const feed = (a) => { for (let i = 0; i < a.length; i += FR) seg.push(a.subarray(i, i + FR)); };
  return { seg, got, feed };
}

test('muted from the start: no utterance is produced', () => {
  const { seg, got, feed } = harness();
  seg.setSilenced(true);
  feed(speech);
  feed(secs(800));
  assert.deepEqual(got, []);
});

test('muted mid-sentence: the sentence ends with only pre-mute speech', () => {
  const { seg, got, feed } = harness();
  // Cut at 2.0 s: the sentence in progress is long enough to be kept (a cut at
  // 1.0 s is shorter than the segmenter's minimum and is dropped, as before).
  const CUT = 2.0;
  feed(speech.subarray(0, Math.round(SR * CUT)));
  seg.setSilenced(true);
  feed(speech.subarray(Math.round(SR * CUT)));
  feed(secs(800));
  const total = got.reduce((a, b) => a + b, 0);
  assert.ok(got.length >= 1, 'the pre-mute part is kept');
  assert.ok(total <= CUT, `no post-mute audio: got ${total.toFixed(2)} s of a ${CUT} s pre-mute span`);
});

test('unmuted: no words from the muted period leak into the next utterance', () => {
  const { seg, got, feed } = harness();
  seg.setSilenced(true);
  feed(speech.subarray(0, Math.round(SR * 3.0)));
  seg.setSilenced(false);
  feed(secs(800));
  assert.deepEqual(got, []);
  feed(speech);
  feed(secs(800));
  assert.ok(got.length >= 1);
  assert.ok(got[0] <= 1.7, `first utterance after unmute is fresh: ${got[0]} s`);
});

test('a listener is silenced like a muted member', () => {
  assert.equal(isSilenced({ listener: true }), true);
  assert.equal(isSilenced({ muted: { by: 'console', at: 1 } }), true);
  assert.equal(isSilenced({ muted: undefined, listener: false }), false);
  const { seg, got, feed } = harness();
  seg.setSilenced(isSilenced({ listener: true }));
  feed(speech);
  feed(secs(800));
  assert.deepEqual(got, []);
});

test('applyStatus sets each tap from one successful read; unknown calls are untouched', () => {
  const calls = new Map([
    ['a', { muted: { by: 'x', at: 1 } }],
    ['b', { listener: true }],
    ['c', {}],
  ]);
  const seen = {};
  const tap = (id) => ({ setSilenced(on) { seen[id] = on; } });
  applyStatus([['a', tap('a')], ['b', tap('b')], ['c', tap('c')], ['d', tap('d')]], calls);
  assert.deepEqual(seen, { a: true, b: true, c: false });
});

test('a later read that clears the mute unsilences the tap', () => {
  const seen = [];
  const t = { setSilenced(on) { seen.push(on); } };
  applyStatus([['a', t]], new Map([['a', { muted: { by: 'x', at: 1 } }]]));
  applyStatus([['a', t]], new Map([['a', {}]]));
  assert.deepEqual(seen, [true, false]);
});
