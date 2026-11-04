const assert = require('node:assert/strict');
const test = require('node:test');
const {
  createTemporaryPassword,
  createUniqueUsername,
  normalizeUsername,
  roleForOfficerPosition
} = require('../lib/officerAccountProvisioning');

test('officer position maps only to supported operational roles', () => {
  assert.equal(roleForOfficerPosition('PEMERIKSA'), 'pemeriksa');
  assert.equal(roleForOfficerPosition('PIC_GUDANG'), 'pic_gudang');
  assert.equal(roleForOfficerPosition('MANAGER'), 'manager');
  assert.equal(roleForOfficerPosition(' manager_unit '), 'manager');
  assert.equal(roleForOfficerPosition(null, ' Manager Unit '), 'manager');
  assert.equal(roleForOfficerPosition(null, 'Manager Unit - Approval Dokumen'), 'manager');
});

test('officer usernames are normalized and avoid existing account names', () => {
  assert.equal(normalizeUsername('  José   Mangga '), 'jose.mangga');
  assert.equal(createUniqueUsername('Nama Petugas', '12345678-0000-4000-8000-000000000000', new Set()), 'nama.petugas');
  assert.equal(
    createUniqueUsername('Nama Petugas', '12345678-0000-4000-8000-000000000000', new Set(['nama.petugas'])),
    'nama.petugas.12345678'
  );
});

test('temporary passwords are random high-entropy values', () => {
  const first = createTemporaryPassword();
  const second = createTemporaryPassword();

  assert.equal(first.length >= 24, true);
  assert.notEqual(first, second);
  assert.match(first, /^[A-Za-z0-9_-]+$/);
});
