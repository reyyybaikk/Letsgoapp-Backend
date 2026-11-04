const crypto = require('crypto');
const { promisify } = require('util');

const scrypt = promisify(crypto.scrypt);
const KEY_LENGTH = 64;

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derivedKey = await scrypt(password, salt, KEY_LENGTH);
  return `scrypt$${salt.toString('base64')}$${derivedKey.toString('base64')}`;
}

async function verifyPassword(password, storedHash, allowLegacyPlaintext = false) {
  if (typeof storedHash !== 'string') return { valid: false, legacy: false };

  const [algorithm, saltValue, hashValue] = storedHash.split('$');
  if (algorithm === 'scrypt' && saltValue && hashValue) {
    try {
      const salt = Buffer.from(saltValue, 'base64');
      const expected = Buffer.from(hashValue, 'base64');
      if (expected.length !== KEY_LENGTH) return { valid: false, legacy: false };

      const actual = await scrypt(password, salt, expected.length);
      return {
        valid: crypto.timingSafeEqual(actual, expected),
        legacy: false
      };
    } catch (error) {
      throw new Error('Stored password hash is malformed.', { cause: error });
    }
  }

  if (!allowLegacyPlaintext) return { valid: false, legacy: false };
  const submitted = Buffer.from(password);
  const stored = Buffer.from(storedHash);
  const valid = submitted.length === stored.length && crypto.timingSafeEqual(submitted, stored);
  return { valid, legacy: valid };
}

module.exports = { hashPassword, verifyPassword };
