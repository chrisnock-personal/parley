// Endpoint token over plain http (#35, step 6): warn, never refuse.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { plainHttpTokenWarning, warnPlainHttpToken, resetPlainHttpTokenWarnings } from '../src/services/endpointTokenWarning';

beforeEach(() => resetPlainHttpTokenWarnings());

test('a token on an http:// endpoint gives the warning', () => {
  assert.notEqual(plainHttpTokenWarning('http://10.0.0.5:8080', true), null);
  assert.match(plainHttpTokenWarning('HTTP://10.0.0.5:8080', true) ?? '', /plain http:\/\//);
});

test('https:// with a token gives no warning', () => {
  assert.equal(plainHttpTokenWarning('https://10.0.0.5:8443', true), null);
});

test('no token gives no warning, even over http://', () => {
  assert.equal(plainHttpTokenWarning('http://10.0.0.5:8080', false), null);
});

test('no REST URL gives no warning', () => {
  assert.equal(plainHttpTokenWarning(null, true), null);
  assert.equal(plainHttpTokenWarning('', true), null);
});

test('warns once per endpoint, not on every health poll', () => {
  const lines: string[] = [];
  const original = console.warn;
  console.warn = (msg: unknown) => { lines.push(String(msg)); };
  try {
    assert.equal(warnPlainHttpToken('ep-1', 'Phone A', 'http://10.0.0.5:8080', true), true);
    assert.equal(warnPlainHttpToken('ep-1', 'Phone A', 'http://10.0.0.5:8080', true), false);
    assert.equal(warnPlainHttpToken('ep-2', 'Phone B', 'https://10.0.0.6:8443', true), false);
    assert.equal(warnPlainHttpToken('ep-3', 'Phone C', 'http://10.0.0.7:8080', true), true);
  } finally {
    console.warn = original;
  }
  assert.equal(lines.length, 2);
  assert.ok(lines[0].includes('Phone A'));
  assert.ok(!lines.join('\n').includes('10.0.0.5'), 'the warning must not print the address');
});
