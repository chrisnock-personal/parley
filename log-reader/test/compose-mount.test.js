// The log-reader service mounts the podman socket DIRECTORY, not the socket
// file (issue #107). A file mount made an empty directory at the socket path
// when the socket was missing at start, and that blocked log-reader later.
// Run with `node --test log-reader/test/`.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const COMPOSE = path.join(__dirname, '..', '..', 'docker-compose.yml');

function logReaderBlock() {
  const text = fs.readFileSync(COMPOSE, 'utf8');
  const start = text.indexOf('\n  log-reader:\n');
  const end = text.indexOf('\n  controller-frontend:\n', start);
  assert.ok(start > 0 && end > start, 'log-reader service block found');
  return text.slice(start, end);
}

test('log-reader mounts the podman socket directory, not the socket file', () => {
  const block = logReaderBlock();
  assert.match(block, /^\s*- \/run\/user\/1000\/podman:\/run\/podman:Z\s*$/m);
  assert.doesNotMatch(block, /podman\.sock:/);
});
