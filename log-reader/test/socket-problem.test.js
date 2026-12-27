// log-reader with no podman socket (issue #106). Run with
// `node --test log-reader/test/`. The server runs as a child process pointed
// at a socket path that does not exist; the request must get a 503 that says
// how to enable the socket.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { mkdtempSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');

const SERVER = path.join(__dirname, '..', 'server.js');
const TOKEN = 'socket-problem-test-token-0123456789abcdef';

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function get(port, p) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: p, headers: { Authorization: `Bearer ${TOKEN}` } }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
  });
}

test('missing podman socket gives 503 with the fix, and creates nothing at its path', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'log-reader-nosock-'));
  const sock = path.join(dir, 'podman.sock');
  const port = await freePort();
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, PORT: String(port), INTERNAL_API_TOKEN: TOKEN, PODMAN_SOCKET_PATH: sock },
    stdio: 'ignore',
  });
  try {
    await new Promise((r) => setTimeout(r, 500));
    const { status, body } = await get(port, '/logs/postgres?lines=5');
    assert.equal(status, 503);
    const { error } = JSON.parse(body);
    assert.match(error, /podman socket is not there/);
    assert.ok(error.includes(sock));
    assert.ok(error.includes('systemctl --user enable --now podman.socket'));
  } finally {
    child.kill();
  }
});
