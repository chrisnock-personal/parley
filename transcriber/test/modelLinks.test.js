// Optional model-link check (#35) for WHISPER_URL. Run with `npm test`
// (builds TypeScript first).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { modelLinkProblem } = require('../dist/modelLinks');

const ON = { PARLEY_REQUIRE_ENCRYPTED_MODEL_LINKS: 'on' };

test('off by default: a remote plain http whisper address passes', () => {
  assert.equal(modelLinkProblem('WHISPER_URL', 'http://10.0.0.5:8090', {}), null);
});

test('on: loopback passes, remote plain http is refused', () => {
  assert.equal(modelLinkProblem('WHISPER_URL', 'http://127.0.0.1:8090', ON), null);
  assert.match(modelLinkProblem('WHISPER_URL', 'http://10.0.0.5:8090', ON), /WHISPER_URL is http:\/\/10\.0\.0\.5:8090/);
});

test('on: remote https passes', () => {
  assert.equal(modelLinkProblem('WHISPER_URL', 'https://whisper.lan:8090', ON), null);
});

test('on: a value that is not on or off is an error', () => {
  assert.throws(() => modelLinkProblem('WHISPER_URL', 'http://127.0.0.1:8090', { PARLEY_REQUIRE_ENCRYPTED_MODEL_LINKS: 'maybe' }));
});
