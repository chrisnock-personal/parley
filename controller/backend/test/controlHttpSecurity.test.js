// Issue #8 / review: the plain-HTTP control exemption must be opt-in on the
// nginx side, and nginx must tell the backend which protocol was used. These
// are deployment-file invariants (no running nginx here), paired with the
// HTTP behaviour tests in controlApi.test.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..', '..');
const conf = fs.readFileSync(path.join(root, 'controller/frontend/nginx.conf'), 'utf8');
const entrypoint = fs.readFileSync(path.join(root, 'controller/frontend/entrypoint.sh'), 'utf8');
// The nginx placeholders are filled in by render-nginx.sh, which entrypoint.sh sources and calls.
const renderNginx = fs.readFileSync(path.join(root, 'controller/frontend/render-nginx.sh'), 'utf8');
const compose = fs.readFileSync(path.join(root, 'docker-compose.yml'), 'utf8');
const configSource = fs.readFileSync(path.join(root, 'controller/backend/src/config.ts'), 'utf8');

test('nginx does not exempt the control API from the HTTPS redirect by default', () => {
  assert.ok(conf.includes('set $control_plain_http __CONTROL_PLAIN_HTTP__;'));
  assert.ok(conf.includes('set $control_path 0;'));
  assert.ok(conf.includes('set $control_path 1;'));
  assert.ok(conf.includes('set $control_both $control_path$control_plain_http;')
    && conf.includes('if ($control_both = 11) {'),
    'exemption requires BOTH the control path and the opt-in flag');
  assert.ok(!conf.includes('if ($uri ~ ^/api/control/v1/) {\n        set $to_https 0;'));
});

test('entrypoint turns the flag off by default and only on for true', () => {
  assert.ok(entrypoint.includes('CONTROL_HTTP_FLAG=0'));
  assert.ok(entrypoint.includes('if [ "${CONTROL_ALLOW_PLAIN_HTTP:-false}" = "true" ]; then'));
  assert.ok(entrypoint.includes('CONTROL_HTTP_FLAG=1'));
  assert.ok(entrypoint.includes('render_nginx_conf /etc/nginx/default.conf.template'));
  assert.ok(renderNginx.includes('s/__CONTROL_PLAIN_HTTP__/${CONTROL_HTTP_FLAG}/g'));
  assert.ok(entrypoint.includes('WARNING: plain HTTP enabled for /api/control/v1/'));
  assert.equal((compose.match(/CONTROL_ALLOW_PLAIN_HTTP: \$\{CONTROL_ALLOW_PLAIN_HTTP:-false\}/g) ?? []).length, 2,
    'both nginx and the backend receive the same opt-in flag');
});

test('both nginx control locations set X-Forwarded-Proto from $scheme', () => {
  const blocks = conf.match(/location \/api\/control\/v1\/ \{[\s\S]*?\n    \}/g) ?? [];
  assert.equal(blocks.length, 2, 'one plain-HTTP and one TLS location');
  for (const block of blocks) {
    assert.ok(block.includes('proxy_set_header X-Forwarded-Proto $scheme;'));
  }
  const plain = blocks[0], tls = blocks[1];
  assert.ok(plain.indexOf('listen 80') === -1); // server context, not location
  assert.ok(conf.indexOf('listen 80') < conf.indexOf(plain));
  assert.ok(conf.indexOf(plain) < conf.indexOf('listen 443 ssl'));
  assert.ok(conf.lastIndexOf(tls) > conf.indexOf('listen 443 ssl'));
});

test('backend config reads the same flag and defaults to HTTPS enforcement', () => {
  assert.ok(configSource.includes("controlAllowPlainHttp: process.env.CONTROL_ALLOW_PLAIN_HTTP === 'true'"));
});
