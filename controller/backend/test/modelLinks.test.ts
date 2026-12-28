import assert from 'node:assert/strict';
import { test } from 'node:test';
import { modelLinkProblem, requireEncryptedModelLinks } from '../src/modelLinks';

const ON = { PARLEY_REQUIRE_ENCRYPTED_MODEL_LINKS: 'on' };

test('off by default: any address passes, nothing is checked', () => {
  assert.equal(modelLinkProblem('OLLAMA_URL', 'http://10.0.0.5:11434', {}), null);
  assert.equal(modelLinkProblem('OLLAMA_URL', 'http://10.0.0.5:11434', { PARLEY_REQUIRE_ENCRYPTED_MODEL_LINKS: 'off' }), null);
});

test('on: same-machine plain http passes', () => {
  for (const url of ['http://127.0.0.1:11434', 'http://localhost:11434', 'http://host.containers.internal:11434', 'http://[::1]:11434']) {
    assert.equal(modelLinkProblem('OLLAMA_URL', url, ON), null, url);
  }
});

test('on: remote plain http is refused with the fix', () => {
  const problem = modelLinkProblem('OLLAMA_URL', 'http://10.0.0.5:11434', ON);
  assert.match(problem ?? '', /OLLAMA_URL is http:\/\/10\.0\.0\.5:11434: plain HTTP to another machine/);
  assert.match(problem ?? '', /Use https:\/\/ for it/);
});

test('on: remote https passes', () => {
  assert.equal(modelLinkProblem('OLLAMA_URL', 'https://ollama.lan:11434', ON), null);
});

test('on: a bad address or another scheme is refused', () => {
  assert.match(modelLinkProblem('OLLAMA_URL', 'not a url', ON) ?? '', /not a valid address/);
  assert.match(modelLinkProblem('OLLAMA_URL', 'ftp://10.0.0.5/', ON) ?? '', /not http or https/);
});

test('an unknown value stops the check from being silently off', () => {
  assert.throws(() => requireEncryptedModelLinks({ PARLEY_REQUIRE_ENCRYPTED_MODEL_LINKS: 'maybe' }), /must be on or off/);
});
