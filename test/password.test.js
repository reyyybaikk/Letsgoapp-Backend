const test = require('node:test');
const assert = require('node:assert/strict');
const { hashPassword, verifyPassword } = require('../lib/password');

test('scrypt password hashes validate only the original password', async () => {
  const hash = await hashPassword('sample secure password');

  assert.match(hash, /^scrypt\$/);
  assert.deepEqual(await verifyPassword('sample secure password', hash), { valid: true, legacy: false });
  assert.deepEqual(await verifyPassword('incorrect password', hash), { valid: false, legacy: false });
});

test('legacy plaintext passwords require explicit opt-in', async () => {
  assert.deepEqual(await verifyPassword('legacy-password', 'legacy-password'), { valid: false, legacy: false });
  assert.deepEqual(await verifyPassword('legacy-password', 'legacy-password', true), { valid: true, legacy: true });
  assert.deepEqual(await verifyPassword('incorrect', 'legacy-password', true), { valid: false, legacy: false });
});
