const test = require('node:test');
const assert = require('node:assert/strict');
const {
  applyTransactionWarehouseScope,
  isGlobalRole,
  normalizeOptionalId,
  requireRoles,
  resolveWarehouseScope
} = require('../middlewares/access');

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

test('only admin and manager receive global warehouse scope', () => {
  assert.equal(isGlobalRole({ role: 'admin' }), true);
  assert.equal(isGlobalRole({ role: 'manager' }), true);
  assert.equal(isGlobalRole({ role: 'manager', manager_unit: true }), false);
  assert.equal(isGlobalRole({ role: 'pic_gudang' }), false);
});

test('warehouse scope defaults to the assigned warehouse and blocks overrides', () => {
  const req = { user: { role: 'pic_gudang', warehouse_id: 'warehouse-a' } };
  const res = createResponse();

  assert.equal(resolveWarehouseScope(req, null, res), 'warehouse-a');
  assert.equal(resolveWarehouseScope(req, 'warehouse-b', res), undefined);
  assert.equal(res.statusCode, 403);
});

test('global roles may select a warehouse or retain all-warehouse scope', () => {
  const req = { user: { role: 'manager' } };
  const res = createResponse();

  assert.equal(resolveWarehouseScope(req, null, res), null);
  assert.equal(resolveWarehouseScope(req, 'warehouse-b', res), 'warehouse-b');
});

test('Manager Unit accounts stay within their assigned warehouse', () => {
  const req = { user: { role: 'manager', manager_unit: true, warehouse_id: 'warehouse-a' } };
  const res = createResponse();

  assert.equal(resolveWarehouseScope(req, null, res), 'warehouse-a');
  assert.equal(resolveWarehouseScope(req, 'warehouse-b', res), undefined);
  assert.equal(res.statusCode, 403);
});

test('transaction scope filters to the assigned warehouse', () => {
  const query = {
    or(value) {
      this.filter = value;
      return this;
    }
  };

  assert.equal(applyTransactionWarehouseScope(query, 'warehouse-a').filter,
    'source_warehouse_id.eq.warehouse-a,target_warehouse_id.eq.warehouse-a');
  assert.equal(applyTransactionWarehouseScope(query, null), query);
});

test('undefined warehouse identifiers are treated as absent', () => {
  assert.equal(normalizeOptionalId(undefined), null);
  assert.equal(normalizeOptionalId('undefined'), null);
  assert.equal(normalizeOptionalId('null'), null);
  assert.equal(normalizeOptionalId(' warehouse-a '), 'warehouse-a');
});

test('role guard rejects unauthorized users and passes authorized users', () => {
  const middleware = requireRoles('admin', 'manager');
  const deniedResponse = createResponse();
  let nextCalled = false;

  middleware({ user: { role: 'lapangan' } }, deniedResponse, () => { nextCalled = true; });
  assert.equal(deniedResponse.statusCode, 403);
  assert.equal(nextCalled, false);

  middleware({ user: { role: 'manager' } }, createResponse(), () => { nextCalled = true; });
  assert.equal(nextCalled, true);
});
