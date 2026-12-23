import assert from 'node:assert/strict';
import { test } from 'node:test';
import { csvCell } from '../src/services/csvCell';

test('plain text and numbers are written as they are', () => {
  assert.equal(csvCell('hello'), 'hello');
  assert.equal(csvCell(42), '42');
  assert.equal(csvCell(null), '');
  assert.equal(csvCell(undefined), '');
});

test('values that start like a formula get a leading apostrophe', () => {
  assert.equal(csvCell('=1+1'), "'=1+1");
  assert.equal(csvCell('+44 20 7946 0000'), "'+44 20 7946 0000");
  assert.equal(csvCell('-5'), "'-5");
  assert.equal(csvCell('@SUM(A1)'), "'@SUM(A1)");
});

test('a leading tab or carriage return is neutralised; a carriage return is also quoted', () => {
  assert.equal(csvCell('\t=1+1'), "'\t=1+1");
  assert.equal(csvCell('\r=1+1'), "\"'\r=1+1\"");
});

test('a formula that also holds a comma or quote is still quoted correctly', () => {
  assert.equal(csvCell('=A1,"x"'), "\"'=A1,\"\"x\"\"\"");
});

test('text that only contains a formula mark later on is left alone', () => {
  assert.equal(csvCell('price = 5'), 'price = 5');
  assert.equal(csvCell('a-b'), 'a-b');
});
