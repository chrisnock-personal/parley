// Internal API TLS (issue #35): the TLS option for the internal HTTP surfaces,
// and a surface a caller trusts only through its CA. Run with `npm test`
// (builds TypeScript first). Needs the openssl command.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { mkdtempSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const { internalTlsOptions, hasBearer } = require('../dist/internalAuth');

const TOKEN = 'internal-tls-test-token-0123456789abcdef';

test('unset means plain HTTP: no TLS options', () => {
  assert.equal(internalTlsOptions({}), undefined);
});

test('a certificate without its key stops the service at start-up', () => {
  const r = spawnSync(process.execPath, ['-e',
    "require('./dist/internalAuth').internalTlsOptions({ INTERNAL_API_TLS_CERT: '/x' })"],
  { cwd: path.join(__dirname, '..'), encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /set both INTERNAL_API_TLS_CERT and INTERNAL_API_TLS_KEY/);
});

test('an HTTPS surface answers a caller that trusts its CA, and refuses one that does not', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'internal-tls-'));
  const certPath = path.join(dir, 'cert.pem');
  const keyPath = path.join(dir, 'key.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
    '-nodes', '-keyout', keyPath, '-out', certPath, '-days', '1', '-subj', '/CN=127.0.0.1',
    '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' });

  const opts = internalTlsOptions({ INTERNAL_API_TLS_CERT: certPath, INTERNAL_API_TLS_KEY: keyPath });
  const server = https.createServer(opts, (req, res) => {
    res.writeHead(hasBearer(req, TOKEN) ? 200 : 401);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const get = (ca) => new Promise((resolve, reject) => {
    const req = https.get({ host: '127.0.0.1', port, path: '/talking', ca,
      headers: { authorization: `Bearer ${TOKEN}` } }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
  });
  try {
    assert.equal(await get(readFileSync(certPath)), 200);
    await assert.rejects(get(undefined), /self[- ]signed|certificate|unable to verify/i);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('plain HTTP is refused on a TLS surface', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'internal-tls-'));
  const certPath = path.join(dir, 'cert.pem');
  const keyPath = path.join(dir, 'key.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
    '-nodes', '-keyout', keyPath, '-out', certPath, '-days', '1', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' });
  const server = https.createServer(internalTlsOptions({ INTERNAL_API_TLS_CERT: certPath, INTERNAL_API_TLS_KEY: keyPath }),
    (req, res) => res.end());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const status = await new Promise((resolve) => {
      const req = http.get({ host: '127.0.0.1', port, path: '/talking', headers: { authorization: `Bearer ${TOKEN}` } },
        (res) => { res.resume(); resolve(res.statusCode); });
      req.on('error', () => resolve('error'));
    });
    assert.notEqual(status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
