// Tests for the directory-change LISTEN connection (parley #81, reviewer's blocking point):
// a dropped or failed LISTEN connection must reconnect, clear the cache, and resume dropping entries.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { startDirectoryListener, __userCacheForTests, dropUserPolicy } from '../src/db';

class FakeClient extends EventEmitter {
  static created: FakeClient[] = [];
  static failConnectsLeft = 0;
  queries: string[] = [];
  ended = false;
  constructor() { super(); FakeClient.created.push(this); }
  async connect(): Promise<void> {
    if (FakeClient.failConnectsLeft > 0) { FakeClient.failConnectsLeft--; throw new Error('ECONNREFUSED'); }
  }
  async query(text: string): Promise<unknown> { this.queries.push(text); return {}; }
  end(): void { this.ended = true; }
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const FAST = { makeClient: () => new FakeClient() as never, minDelayMs: 5, maxDelayMs: 20 };

beforeEach(() => {
  FakeClient.created = [];
  FakeClient.failConnectsLeft = 0;
  __userCacheForTests().clear();
});

test('a notification drops that extension from the cache, ignoring case', async () => {
  startDirectoryListener(FAST);
  await wait(5);
  const cache = __userCacheForTests();
  cache.set('1001', 'ha1');
  const client = FakeClient.created[0];
  assert.deepEqual(client.queries, ['LISTEN intercom_directory_changes']);
  client.emit('notification', { channel: 'intercom_directory_changes', payload: 'ABC' });
  cache.set('abc', 'ha1');
  client.emit('notification', { channel: 'intercom_directory_changes', payload: '1001' });
  assert.equal(cache.has('1001'), false);
  assert.equal(cache.has('abc'), true, 'other extensions stay cached');
  dropUserPolicy('abc');
  assert.equal(cache.has('abc'), false);
});

test('when the LISTEN connection ends it reconnects, clears the cache and listens again', async () => {
  startDirectoryListener(FAST);
  await wait(5);
  __userCacheForTests().set('1002', 'ha1');
  FakeClient.created[0].emit('end');
  assert.equal(__userCacheForTests().has('1002'), false, 'changes may have been missed: cache cleared');
  await wait(30);
  assert.equal(FakeClient.created.length, 2, 'a new connection was made');
  assert.deepEqual(FakeClient.created[1].queries, ['LISTEN intercom_directory_changes']);
  // and the new connection drops entries again
  __userCacheForTests().set('1003', 'ha1');
  FakeClient.created[1].emit('notification', { channel: 'intercom_directory_changes', payload: '1003' });
  assert.equal(__userCacheForTests().has('1003'), false);
});

test('a failed first connect is retried with back-off until LISTEN succeeds', async () => {
  FakeClient.failConnectsLeft = 2;
  startDirectoryListener(FAST);
  await wait(80);
  assert.equal(FakeClient.created.length, 3, 'two failures, then a successful connection');
  assert.deepEqual(FakeClient.created[2].queries, ['LISTEN intercom_directory_changes']);
});

test('an error followed by end on one connection reconnects only once', async () => {
  startDirectoryListener(FAST);
  await wait(5);
  const first = FakeClient.created[0];
  first.emit('error', new Error('terminating connection'));
  first.emit('end');
  await wait(30);
  assert.equal(FakeClient.created.length, 2, 'one reconnect for one drop');
  assert.equal(first.ended, true, 'the broken client is closed');
});
