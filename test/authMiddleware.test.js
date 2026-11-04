const assert = require('node:assert/strict');
const test = require('node:test');
const jwt = require('jsonwebtoken');
const authMiddleware = require('../middlewares/auth');

function createResponse() {
  return {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    }
  };
}

test('temporary-password tokens can access only the password change endpoint', () => {
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'test-secret-with-at-least-32-characters';
  const token = jwt.sign({
    id: 'user-id',
    role: 'pemeriksa',
    must_change_password: true
  }, process.env.JWT_SECRET);

  try {
    const blockedResponse = createResponse();
    authMiddleware({
      headers: { authorization: `Bearer ${token}` },
      path: '/transactions'
    }, blockedResponse, () => assert.fail('Protected request must not continue.'));
    assert.equal(blockedResponse.statusCode, 403);
    assert.equal(blockedResponse.body.code, 'PASSWORD_CHANGE_REQUIRED');

    const allowedResponse = createResponse();
    let nextCalled = false;
    authMiddleware({
      headers: { authorization: `Bearer ${token}` },
      path: '/change-password'
    }, allowedResponse, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, true);
  } finally {
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  }
});
