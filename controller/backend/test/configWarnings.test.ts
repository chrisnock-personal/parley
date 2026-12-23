import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getConfigWarnings, mediaPortWarning, MIN_MEDIA_PORTS } from '../src/services/configWarnings';

test('default range 30000-40000 is ok', () => {
  const w = mediaPortWarning({ RTPENGINE_PORT_MIN: '30000', RTPENGINE_PORT_MAX: '40000' });
  assert.equal(w.level, 'ok');
  assert.equal(w.id, 'media-port-range');
});

test('a range under the minimum is a check with the fix', () => {
  const w = mediaPortWarning({ RTPENGINE_PORT_MIN: '30000', RTPENGINE_PORT_MAX: '30039' });
  assert.equal(w.level, 'check');
  assert.match(w.detail, /40 ports/);
  assert.match(w.fix, new RegExp(`at least ${MIN_MEDIA_PORTS} ports`));
});

test('the minimum itself is enough (exactly 200 ports is ok)', () => {
  const w = mediaPortWarning({ RTPENGINE_PORT_MIN: '30000', RTPENGINE_PORT_MAX: '30199' });
  assert.equal(w.level, 'ok');
});

test('missing values are not checked, never ok', () => {
  assert.equal(mediaPortWarning({}).level, 'not_checked');
  assert.equal(mediaPortWarning({ RTPENGINE_PORT_MIN: '30000' }).level, 'not_checked');
});

test('a value that is not a number is a problem', () => {
  assert.equal(mediaPortWarning({ RTPENGINE_PORT_MIN: 'abc', RTPENGINE_PORT_MAX: '40000' }).level, 'problem');
  assert.equal(mediaPortWarning({ RTPENGINE_PORT_MIN: '-1', RTPENGINE_PORT_MAX: '40000' }).level, 'problem');
});

test('an inverted or out-of-range pair is a problem', () => {
  assert.equal(mediaPortWarning({ RTPENGINE_PORT_MIN: '40000', RTPENGINE_PORT_MAX: '30000' }).level, 'problem');
  assert.equal(mediaPortWarning({ RTPENGINE_PORT_MIN: '30000', RTPENGINE_PORT_MAX: '70000' }).level, 'problem');
  assert.equal(mediaPortWarning({ RTPENGINE_PORT_MIN: '0', RTPENGINE_PORT_MAX: '100' }).level, 'problem');
});

test('getConfigWarnings returns the media check only', () => {
  const list = getConfigWarnings({ RTPENGINE_PORT_MIN: '30000', RTPENGINE_PORT_MAX: '40000' });
  assert.deepEqual(list.map((w) => w.id), ['media-port-range']);
});
