const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const createRequestLogger = require('../middlewares/requestLogger');

function createResponse() {
  const response = new EventEmitter();
  response.headers = {};
  response.statusCode = 200;
  response.writableFinished = false;
  response.setHeader = (name, value) => {
    response.headers[name] = value;
  };
  response.json = body => {
    response.body = body;
    return response;
  };
  return response;
}

test('logs response metadata and actor without query parameters or request body', () => {
  const output = [];
  let time = 10n;
  const middleware = createRequestLogger({
    write: line => output.push(line),
    now: () => {
      time += 5_000_000n;
      return time;
    }
  });
  const req = {
    method: 'PATCH',
    path: '/transactions/123',
    originalUrl: '/api/transactions/123?secret=query-value',
    body: { password: 'secret-body' },
    user: { id: 'user-123', role: 'manager' }
  };
  const res = createResponse();
  let nextCalled = false;

  middleware(req, res, () => {
    nextCalled = true;
  });
  res.statusCode = 200;
  res.writableFinished = true;
  res.emit('finish');

  assert.equal(nextCalled, true);
  assert.match(res.headers['X-Request-Id'], /^[0-9a-f-]{36}$/i);
  assert.equal(output.length, 1);
  const record = JSON.parse(output[0]);
  assert.equal(record.event, 'http_request');
  assert.equal(record.method, 'PATCH');
  assert.equal(record.path, '/api/transactions/123');
  assert.equal(record.status, 200);
  assert.equal(record.actor_id, 'user-123');
  assert.equal(record.actor_role, 'manager');
  assert.equal(record.duration_ms, 5);
  assert.equal(output[0].includes('secret'), false);
});

test('marks failed responses as warnings and does not log the same request twice', () => {
  const output = [];
  const middleware = createRequestLogger({ write: line => output.push(line) });
  const req = { method: 'GET', path: '/api/items' };
  const res = createResponse();

  middleware(req, res, () => {});
  res.statusCode = 404;
  res.writableFinished = true;
  res.emit('finish');
  res.emit('close');

  assert.equal(output.length, 1);
  assert.equal(JSON.parse(output[0]).level, 'warn');
  assert.equal(JSON.parse(output[0]).status, 404);
});

test('logs sanitized JSON response bodies for failed requests', () => {
  const output = [];
  const middleware = createRequestLogger({ write: line => output.push(line) });
  const req = { method: 'POST', path: '/api/transactions/123/signatures/verification' };
  const res = createResponse();

  middleware(req, res, () => {});
  res.statusCode = 404;
  res.json({
    success: false,
    message: 'Transaksi tidak ditemukan.',
    signature_url: 'https://storage.example/private-signature',
    access_token: 'sensitive-token'
  });
  res.writableFinished = true;
  res.emit('finish');

  const record = JSON.parse(output[0]);
  assert.equal(record.response_body.includes('Transaksi tidak ditemukan.'), true);
  assert.equal(record.response_body.includes('private-signature'), false);
  assert.equal(record.response_body.includes('sensitive-token'), false);
  assert.equal(record.response_body.includes('[redacted]'), true);
});

test('marks requests closed before completion as aborted', () => {
  const output = [];
  const middleware = createRequestLogger({ write: line => output.push(line) });
  const req = { method: 'POST', path: '/api/upload' };
  const res = createResponse();

  middleware(req, res, () => {});
  res.statusCode = 200;
  res.emit('close');

  const record = JSON.parse(output[0]);
  assert.equal(record.status, 499);
  assert.equal(record.level, 'warn');
});
