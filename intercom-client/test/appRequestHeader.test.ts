// Every API call from the intercom client sends the app header, so the
// controller accepts its session cookie on writes. Run with `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requestHeaders } from '../src/requestHeaders.ts';

test('every call sends the app header', () => {
  assert.equal(requestHeaders(null)['X-Parley-Request'], '1');
});

test('a signed-in call also sends the Bearer token', () => {
  assert.deepEqual(requestHeaders('abc'), { 'X-Parley-Request': '1', Authorization: 'Bearer abc' });
});
