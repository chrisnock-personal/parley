// Health page log errors (#106): a missing podman socket must reach the page
// as a 503 with the log-reader's own explanation, not a bare 502.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { logReaderStatusError, logReaderUnreachableError, LOG_READER_UNAVAILABLE } from '../src/services/logReaderErrors';

const FIX = 'systemctl --user enable --now podman.socket';

test('log-reader 503 keeps its explanation and is a 503', () => {
  const body = JSON.stringify({ error: `The podman socket is not there (/run/podman/podman.sock). On the host, enable rootless podman's socket: ${FIX}` });
  const err = logReaderStatusError(503, body);
  assert.equal(err.statusCode, 503);
  assert.equal(err.code, LOG_READER_UNAVAILABLE);
  assert.match(err.message, /podman socket is not there/);
  assert.match(err.message, new RegExp(FIX.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('other log-reader errors stay a 502 with the status shown', () => {
  const err = logReaderStatusError(500, 'not json');
  assert.equal(err.statusCode, 502);
  assert.equal(err.message, 'Container logs failed (log-reader HTTP 500).');
});

test('a 503 without a JSON reason still says what failed', () => {
  const err = logReaderStatusError(503, '');
  assert.equal(err.statusCode, 502);
  assert.match(err.message, /log-reader HTTP 503/);
});

test('unreachable log-reader is a 503 that names the container', () => {
  const err = logReaderUnreachableError('connect ECONNREFUSED 172.20.0.5:9300');
  assert.equal(err.statusCode, 503);
  assert.match(err.message, /parley-log-reader container is running/);
  assert.match(err.message, /ECONNREFUSED/);
});
