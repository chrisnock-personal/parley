// Cross-site write check for cookie sessions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requireAppRequestHeader } from '../src/middleware/appRequest';

function run(method: string, headers: Record<string, string>, cookies: Record<string, string>) {
  const req = { method, headers, cookies } as any;
  let status = 0;
  let body: unknown;
  const res = { status(s: number) { status = s; return { json(b: unknown) { body = b; } }; } } as any;
  let passed = false;
  requireAppRequestHeader(req, res, () => { passed = true; });
  return { passed, status, body };
}

test('cookie write without the app header is refused', () => {
  const out = run('POST', {}, { intercom_session: 'tok' });
  assert.equal(out.passed, false);
  assert.equal(out.status, 403);
});

test('cookie write with the app header goes on', () => {
  assert.equal(run('POST', { 'x-parley-request': '1' }, { intercom_session: 'tok' }).passed, true);
});

test('reads with a cookie are never refused', () => {
  assert.equal(run('GET', {}, { intercom_session: 'tok' }).passed, true);
});

test('Bearer clients with no cookie are not affected', () => {
  assert.equal(run('POST', { authorization: 'Bearer abc' }, {}).passed, true);
});

test('client cookie write without the app header is refused', () => {
  const out = run('POST', {}, { intercom_client_session: 'tok' });
  assert.equal(out.passed, false);
  assert.equal(out.status, 403);
});

test('client cookie write with the app header goes on', () => {
  assert.equal(run('PATCH', { 'x-parley-request': '1' }, { intercom_client_session: 'tok' }).passed, true);
});

test('client cookie read is never refused', () => {
  assert.equal(run('GET', {}, { intercom_client_session: 'tok' }).passed, true);
});

test('a write with the app header but a non-app value is refused', () => {
  assert.equal(run('POST', { 'x-parley-request': 'yes' }, { intercom_client_session: 'tok' }).passed, false);
});
