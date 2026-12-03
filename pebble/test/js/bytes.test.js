const test = require('node:test');
const assert = require('node:assert/strict');
const { capBytes } = require('../../src/pkjs/bytes');

const len = (s) => Buffer.byteLength(s, 'utf8');

test('short strings pass through', () => {
  assert.equal(capBytes('hello', 255), 'hello');
  assert.equal(capBytes('', 10), '');
});

test('multi-byte text is cut on a character boundary and ends with an ellipsis', () => {
  const r = capBytes('é'.repeat(200), 255);
  assert.ok(len(r) <= 255);
  assert.ok(r.endsWith('…'));
  assert.equal(Buffer.from(r).toString(), r);
  assert.ok(!r.includes('�'));
});

test('never splits a surrogate pair', () => {
  const r = capBytes('👍🏽'.repeat(100), 20);
  assert.ok(len(r) <= 20);
  assert.equal(Buffer.from(r).toString(), r);
  assert.ok(r.endsWith('…'));
  assert.ok(!/[\ud800-\udbff]$/.test(r.slice(0, -1)));
});

test('a string of exactly maxBytes is not cut', () => {
  assert.equal(capBytes('abcde', 5), 'abcde');
  assert.equal(capBytes('abcdef', 5), 'ab…');
});
