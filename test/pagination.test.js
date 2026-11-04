const test = require('node:test');
const assert = require('node:assert/strict');
const { parseLimit, parsePage } = require('../lib/pagination');

test('pagination parsers apply defaults, reject invalid values, and cap limits', () => {
  assert.equal(parsePage('3'), 3);
  assert.equal(parsePage('-1'), 1);
  assert.equal(parseLimit('40', 20), 40);
  assert.equal(parseLimit('5000', 20, 500), 500);
  assert.equal(parseLimit('invalid', 20), 20);
});
