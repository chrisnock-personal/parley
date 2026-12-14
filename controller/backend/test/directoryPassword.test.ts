// Directory user passwords need at least 8 characters on create and reset (#64).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertDirectoryPassword, DIRECTORY_PASSWORD_MIN_LENGTH } from '../src/services/directoryPassword';

test('the directory password minimum is 8 characters', () => {
  assert.equal(DIRECTORY_PASSWORD_MIN_LENGTH, 8);
});

test('a 1-character password is refused with 400', () => {
  assert.throws(() => assertDirectoryPassword('x'), (err: any) => err.statusCode === 400);
});

test('a 4-character password (the old reset minimum) is refused', () => {
  assert.throws(() => assertDirectoryPassword('1234'), (err: any) => err.statusCode === 400);
});

test('a 7-character password is refused and an 8-character one is accepted', () => {
  assert.throws(() => assertDirectoryPassword('abcdefg'), (err: any) => err.statusCode === 400);
  assert.doesNotThrow(() => assertDirectoryPassword('abcdefgh'));
});

test('a missing or non-string password is refused', () => {
  assert.throws(() => assertDirectoryPassword(undefined), (err: any) => err.statusCode === 400);
  assert.throws(() => assertDirectoryPassword(12345678), (err: any) => err.statusCode === 400);
});
