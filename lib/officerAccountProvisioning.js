const crypto = require('node:crypto');

const OFFICER_ROLE_MAP = new Map([
  ['MANAGER', 'manager'],
  ['MANAGER_UNIT', 'manager'],
  ['PEMERIKSA', 'pemeriksa'],
  ['PIC_GUDANG', 'pic_gudang']
]);

function normalizeUsername(value) {
  const username = String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.|\.$/g, '')
    .slice(0, 100);
  return username.length >= 3 ? username : '';
}

function createUniqueUsername(fullName, officerId, occupiedUsernames) {
  const base = normalizeUsername(fullName) || 'petugas';
  const occupied = new Set([...occupiedUsernames].map(value => String(value).toLowerCase()));
  if (!occupied.has(base)) return base;

  const suffix = String(officerId).replace(/-/g, '').slice(0, 8).toLowerCase();
  const candidate = `${base.slice(0, 90)}.${suffix}`;
  if (occupied.has(candidate)) {
    throw new Error('Unable to allocate a unique officer username.');
  }
  return candidate;
}

function createTemporaryPassword() {
  return crypto.randomBytes(18).toString('base64url');
}

function roleForOfficerPosition(positionType, roleTitle) {
  const normalizedTitle = String(roleTitle || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (normalizedTitle.startsWith('MANAGERUNIT')) return 'manager';
  return OFFICER_ROLE_MAP.get(String(positionType || '').trim().toUpperCase()) || null;
}

module.exports = {
  createTemporaryPassword,
  createUniqueUsername,
  normalizeUsername,
  roleForOfficerPosition
};
