// log-reader TLS (issue #35). Run with `node --test log-reader/test/`.
// Needs the openssl command. The server is started as a real child process;
// the requests stop at the token check or the service-name check, so no
// podman socket is needed.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const { mkdtempSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const { tlsOptions } = require('../tls');

const SERVER = path.join(__dirname, '..', 'server.js');
const TOKEN = 'log-reader-tls-test-token-0123456789abcdef';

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

function makeCert() {
  const dir = mkdtempSync(path.join(tmpdir(), 'log-reader-tls-'));
  const certPath = path.join(dir, 'cert.pem');
  const keyPath = path.join(dir, 'key.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
    '-nodes', '-keyout', keyPath, '-out', certPath, '-days', '1', '-subj', '/CN=127.0.0.1',
    '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' });
  return { certPath, keyPath };
}

async function startServer(env) {
  const port = await freePort();
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, PORT: String(port), INTERNAL_API_TOKEN: TOKEN, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    let out = '';
    child.stdout.on('data', (d) => {
      out += d;
      if (out.includes('log-reader on')) resolve(out);
    });
    child.once('exit', (code) => reject(new Error(`server exited ${code}`)));
  });
  return { child, port };
}

function get(client, port, { auth, pathname = '/logs/nope', ca }) {
  return new Promise((resolve, reject) => {
    const opts = { host: '127.0.0.1', port, path: pathname, method: 'GET', headers: {} };
    if (auth) opts.headers.authorization = `Bearer ${TOKEN}`;
    if (ca) opts.ca = ca;
    const req = client.request(opts, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('unset means plain HTTP: no TLS options', () => {
  assert.equal(tlsOptions({}), undefined);
});

test('a certificate without its key stops the service at start-up', () => {
  const r = spawnSync(process.execPath, ['-e',
    "require('./tls').tlsOptions({ LOG_READER_TLS_CERT: '/x' })"],
  { cwd: path.join(__dirname, '..'), encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /set both LOG_READER_TLS_CERT and LOG_READER_TLS_KEY/);
});

test('plain HTTP server still answers and still checks the token', async () => {
  const { child, port } = await startServer({});
  try {
    const r = await get(http, port, { auth: false });
    assert.equal(r.status, 401);
    const ok = await get(http, port, { auth: true });
    assert.equal(ok.status, 404);
    assert.match(ok.body, /Unknown service/);
  } finally {
    child.kill();
  }
});

test('HTTPS server answers a caller that trusts its CA, and refuses one that does not', async () => {
  const { certPath, keyPath } = makeCert();
  const ca = require('node:fs').readFileSync(certPath);
  const { child, port } = await startServer({ LOG_READER_TLS_CERT: certPath, LOG_READER_TLS_KEY: keyPath });
  try {
    const trusted = await get(https, port, { auth: true, ca });
    assert.equal(trusted.status, 404);
    assert.match(trusted.body, /Unknown service/);

    const unauth = await get(https, port, { auth: false, ca });
    assert.equal(unauth.status, 401);

    await assert.rejects(get(https, port, { auth: true }), (err) => {
      assert.match(err.code || err.message, /CERT|SIGNATURE|self.signed|unable/i);
      return true;
    });
  } finally {
    child.kill();
  }
});
