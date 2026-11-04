const test = require('node:test');
const assert = require('node:assert/strict');
const {
  TUG9_SIGNATURE_STAGES,
  canRoleSignTug9Stage,
  isLegacyTug9,
  isTug9V2,
  nextTug9Stage
} = require('../lib/tug9Workflow');

test('new TUG 9 workflow follows the official signature order', () => {
  assert.deepEqual(TUG9_SIGNATURE_STAGES, [
    'approval',
    'warehouse_head',
    'inspector',
    'recipient'
  ]);
  assert.equal(nextTug9Stage('approval'), 'warehouse_head');
  assert.equal(nextTug9Stage('warehouse_head'), 'inspector');
  assert.equal(nextTug9Stage('inspector'), 'recipient');
  assert.equal(nextTug9Stage('recipient'), 'ready');
  assert.equal(nextTug9Stage('ready'), null);
});

test('TUG 9 signer roles do not grant the new stage to other roles', () => {
  assert.equal(canRoleSignTug9Stage('manager', 'approval'), true);
  assert.equal(canRoleSignTug9Stage('pic_gudang', 'warehouse_head'), true);
  assert.equal(canRoleSignTug9Stage('pemeriksa', 'inspector'), true);
  assert.equal(canRoleSignTug9Stage('lapangan', 'recipient'), true);
  assert.equal(canRoleSignTug9Stage('admin', 'approval'), false);
  assert.equal(canRoleSignTug9Stage('pic_gudang', 'recipient'), false);
});

test('only TUG 9 transactions explicitly created with workflow version 2 use the new flow', () => {
  assert.equal(isTug9V2({ doc_type: 'TUG9_PEMAKAIAN', tug9_workflow_version: 2 }), true);
  assert.equal(isTug9V2({ doc_type: 'TUG9_PEMAKAIAN', tug9_workflow_version: 1 }), false);
  assert.equal(isTug9V2({ doc_type: 'TUG8_MUTASI_KELUAR', tug9_workflow_version: 2 }), false);
  assert.equal(isLegacyTug9({ doc_type: 'TUG9_PEMAKAIAN', tug9_workflow_version: 1 }), true);
  assert.equal(isLegacyTug9({ doc_type: 'TUG9_PEMAKAIAN', tug9_workflow_version: 2 }), false);
});
