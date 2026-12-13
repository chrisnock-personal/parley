// Login throttle for the console and client sign-in (#66).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { LoginThrottle, ACCOUNT_LIMITS, IP_LIMITS } from '../src/middleware/loginThrottle';

const MIN = 60_000;

function clock(startMs = 0) {
  let t = startMs;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
}

test('ten failures on one account lock it for every address', () => {
  const c = clock();
  const throttle = new LoginThrottle('console', IP_LIMITS, ACCOUNT_LIMITS, c.now);
  for (let i = 0; i < ACCOUNT_LIMITS.maxFailures; i++) throttle.failed(`10.0.0.${i}`, 'admin@example.test');
  assert.ok(throttle.retryAfter('10.9.9.9', 'admin@example.test') > 0, 'the locked account is refused from a new address');
  assert.equal(throttle.retryAfter('10.9.9.9', 'someone-else@example.test'), 0, 'other accounts are not locked');
});

test('the lock ends after its duration', () => {
  const c = clock();
  const throttle = new LoginThrottle('console', IP_LIMITS, ACCOUNT_LIMITS, c.now);
  for (let i = 0; i < ACCOUNT_LIMITS.maxFailures; i++) throttle.failed('10.0.0.1', 'alice');
  assert.ok(throttle.retryAfter('10.0.0.1', 'alice') > 0);
  c.advance(ACCOUNT_LIMITS.lockMs + 1000);
  assert.equal(throttle.retryAfter('10.0.0.1', 'alice'), 0);
});

test('fifty failures from one address lock that address for other accounts', () => {
  const c = clock();
  const throttle = new LoginThrottle('client', IP_LIMITS, ACCOUNT_LIMITS, c.now);
  for (let i = 0; i < IP_LIMITS.maxFailures; i++) throttle.failed('203.0.113.7', `user${i}`);
  assert.ok(throttle.retryAfter('203.0.113.7', 'zed') > 0, 'the address is locked');
  assert.equal(throttle.retryAfter('198.51.100.1', 'zed'), 0, 'other addresses are not');
});

test('a good password clears that account\'s failures', () => {
  const c = clock();
  const throttle = new LoginThrottle('console', IP_LIMITS, ACCOUNT_LIMITS, c.now);
  for (let i = 0; i < ACCOUNT_LIMITS.maxFailures - 1; i++) throttle.failed('10.0.0.1', 'alice');
  throttle.succeeded('alice');
  for (let i = 0; i < ACCOUNT_LIMITS.maxFailures - 1; i++) throttle.failed('10.0.0.1', 'alice');
  assert.equal(throttle.retryAfter('10.0.0.2', 'alice'), 0);
});

test('account names are compared without case or surrounding spaces', () => {
  const c = clock();
  const throttle = new LoginThrottle('console', IP_LIMITS, ACCOUNT_LIMITS, c.now);
  for (let i = 0; i < ACCOUNT_LIMITS.maxFailures; i++) {
    throttle.failed(`10.0.1.${i}`, i % 2 === 0 ? 'Alice' : ' alice ');
  }
  assert.ok(throttle.retryAfter('10.0.9.9', 'ALICE') > 0);
});

test('a lock keeps running when its failure window ends', () => {
  const c = clock();
  const throttle = new LoginThrottle('console', IP_LIMITS, ACCOUNT_LIMITS, c.now);
  for (let i = 0; i < ACCOUNT_LIMITS.maxFailures - 1; i++) throttle.failed('10.0.0.1', 'alice');
  c.advance(14 * MIN);
  throttle.failed('10.0.0.1', 'alice'); // the tenth failure starts the lock, until minute 29
  c.advance(2 * MIN);                    // minute 16: the 15-minute window has ended
  throttle.failed('10.0.0.1', 'alice');
  assert.ok(throttle.retryAfter('10.0.0.1', 'alice') > 0, 'the running lock is not dropped');
});

test('the tracked keys stay under their cap', () => {
  const c = clock();
  const throttle = new LoginThrottle('console', IP_LIMITS, ACCOUNT_LIMITS, c.now);
  for (let i = 0; i < 10_500; i++) throttle.failed('10.0.0.1', `account${i}`);
  assert.ok(throttle.size <= 10_000, `tracked ${throttle.size} keys, above the cap`);
});

test('the console and client routes check the lock before the password (#66)', () => {
  const root = path.resolve(__dirname, '..');
  const authSrc = fs.readFileSync(path.join(root, 'src/routes/auth.ts'), 'utf8');
  const clientSrc = fs.readFileSync(path.join(root, 'src/routes/intercomClient.ts'), 'utf8');
  const indexSrc = fs.readFileSync(path.join(root, 'src/index.ts'), 'utf8');
  for (const [name, src, check] of [
    ['console', authSrc, 'authenticate(email, password)'],
    ['client', clientSrc, 'authenticateDirectoryUser(extension, password)'],
  ] as const) {
    const lock = src.indexOf('.retryAfter(');
    const verify = src.indexOf(check);
    assert.ok(lock > 0, `${name} login asks the throttle`);
    assert.ok(lock < verify, `${name} login checks the lock before the password`);
    assert.ok(src.includes('.failed(ip'), `${name} login counts failures`);
  }
  assert.ok(indexSrc.includes("app.set('trust proxy', 1)"), 'req.ip is the client behind nginx');
});
