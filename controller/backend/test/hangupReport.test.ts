// Issue #100: a session end must say which endpoint did not hang up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { endReasonWith, failedHangups } from '../src/services/hangupReport';

const targets = [
  { endpoint_id: 'e1', name: 'Front desk' },
  { endpoint_id: 'e2', name: 'Store' },
  { endpoint_id: 'e3', name: 'Yard' },
];

test('failedHangups names only the endpoints whose hang-up was rejected', () => {
  const results: PromiseSettledResult<unknown>[] = [
    { status: 'fulfilled', value: undefined },
    { status: 'rejected', reason: new Error('HTTP 500') },
    { status: 'fulfilled', value: undefined },
  ];
  assert.deepEqual(failedHangups(targets, results), ['Store']);
});

test('failedHangups is empty when every hang-up worked', () => {
  const results: PromiseSettledResult<unknown>[] = targets.map(() => ({ status: 'fulfilled', value: undefined }));
  assert.deepEqual(failedHangups(targets, results), []);
});

test('endReasonWith leaves the reason alone when nothing failed', () => {
  assert.equal(endReasonWith('operator', []), 'operator');
});

test('endReasonWith names the endpoints that did not hang up', () => {
  assert.equal(endReasonWith('operator', ['Store', 'Yard']), 'operator (hang-up failed: Store, Yard)');
});
