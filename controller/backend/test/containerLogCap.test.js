// Every compose service must cap its container logs (parley#97), so logs cannot fill the disk.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..', '..');
const compose = fs.readFileSync(path.join(root, 'docker-compose.yml'), 'utf8');

test('the compose file defines one log cap: 50 MB, 4 files, 200 MB per service', () => {
  assert.ok(compose.includes('x-log-cap: &log-cap'));
  const block = compose.slice(compose.indexOf('x-log-cap: &log-cap'), compose.indexOf('\nservices:'));
  assert.ok(block.includes('driver: json-file'));
  assert.ok(block.includes('max-size: "50m"'));
  assert.ok(block.includes('max-file: "4"'));
});

test('every compose service uses the log cap', () => {
  const lines = compose.split('\n');
  const start = lines.indexOf('services:');
  assert.ok(start >= 0, 'services section');
  const services = [];
  for (let i = start + 1; i < lines.length; i++) {
    const ln = lines[i];
    if (/^[A-Za-z_][\w-]*:/.test(ln)) break; // next top-level section
    const m = /^ {2}([a-z][a-z0-9-]*):$/.exec(ln);
    if (m) services.push({ name: m[1], capped: lines[i + 1] === '    logging: *log-cap' });
  }
  assert.ok(services.length >= 8, `found ${services.length} services`);
  const missing = services.filter((s) => !s.capped).map((s) => s.name);
  assert.deepEqual(missing, [], 'services without the log cap');
});
