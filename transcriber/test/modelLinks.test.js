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

test('on: a DNS name that starts with 127 is not loopback, and the password is not printed', () => {
  assert.match(modelLinkProblem('WHISPER_URL', 'http://127.example.com:8090', ON), /plain HTTP to another machine/);
  const problem = modelLinkProblem('WHISPER_URL', 'http://user:s3cret-pass@10.0.0.5:8090/x?key=abc', ON);
  assert.match(problem, /WHISPER_URL is http:\/\/10\.0\.0\.5:8090: plain HTTP/);
  assert.doesNotMatch(problem, /s3cret-pass|user:|key=abc/);
});

test('on: remote https passes', () => {
  assert.equal(modelLinkProblem('WHISPER_URL', 'https://whisper.lan:8090', ON), null);
});

test('on: a value that is not on or off is an error', () => {
  assert.throws(() => modelLinkProblem('WHISPER_URL', 'http://127.0.0.1:8090', { PARLEY_REQUIRE_ENCRYPTED_MODEL_LINKS: 'maybe' }));
});
