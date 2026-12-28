// The README says to start once with ADMIN_PASSWORD_RESET=true; the compose file must pass it on (#117).
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

const compose = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'docker-compose.yml'), 'utf8');
const lines = compose.split('\n');
const start = lines.findIndex((l) => /^ {2}controller-backend:\s*$/.test(l));

test('controller-backend gets ADMIN_PASSWORD_RESET from .env, off by default', () => {
  assert.ok(start >= 0, 'controller-backend service found');
  // The service block ends at the next service header (two-space indent).
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^ {2}\S/.test(lines[i])) { end = i; break; }
  }
  const block = lines.slice(start, end);
  const line = block.find((l) => /^ {6}ADMIN_PASSWORD_RESET:\s*\$\{ADMIN_PASSWORD_RESET:-false\}/.test(l));
  assert.ok(line, 'ADMIN_PASSWORD_RESET is passed to controller-backend with a false default');
});
