const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isAuthorizedForCorrectionResume,
  isAuthorizedForSignatureStage,
  isAuthorizedForWorkflowAction,
  isWorkflowAction
} = require('../lib/transactionWorkflowAuthorization');

test('signature stages require the configured operational role', () => {
  assert.equal(isAuthorizedForSignatureStage('pemeriksa', 'inspector'), true);
  assert.equal(isAuthorizedForSignatureStage('pic_gudang', 'recipient'), true);
  assert.equal(isAuthorizedForSignatureStage('lapangan', 'recipient'), true);
  assert.equal(isAuthorizedForSignatureStage('pemeriksa', 'verification'), true);
  assert.equal(isAuthorizedForSignatureStage('manager', 'approval'), true);
  assert.equal(isAuthorizedForSignatureStage('pic_gudang', 'warehouse_head'), true);
  assert.equal(isAuthorizedForSignatureStage('pemeriksa', 'warehouse_head'), false);
  assert.equal(isAuthorizedForSignatureStage('manager', 'verification'), false);
  assert.equal(isAuthorizedForSignatureStage('pic_gudang', 'approval'), false);
  assert.equal(isAuthorizedForSignatureStage('admin', 'approval'), false);
});

test('workflow actions distinguish invalid actions from unauthorized roles', () => {
  assert.equal(isWorkflowAction('SUBMIT'), true);
  assert.equal(isWorkflowAction('FORCE_COMPLETE'), false);
  assert.equal(isAuthorizedForWorkflowAction('pic_gudang', 'SUBMIT'), true);
  assert.equal(isAuthorizedForWorkflowAction('pemeriksa', 'SUBMIT'), false);
  assert.equal(isAuthorizedForWorkflowAction('manager', 'APPROVE'), true);
  assert.equal(isAuthorizedForWorkflowAction('admin', 'PUBLISH'), false);
  assert.equal(isAuthorizedForWorkflowAction('manager', 'RETURN_FOR_CORRECTION'), true);
  assert.equal(isAuthorizedForWorkflowAction('admin', 'RETURN_FOR_CORRECTION'), false);
  assert.equal(isWorkflowAction('RESUME_CORRECTION'), true);
  assert.equal(isWorkflowAction('UNKNOWN_ACTION'), false);
  assert.equal(isAuthorizedForCorrectionResume('pic_gudang', 'DRAFT'), true);
  assert.equal(isAuthorizedForCorrectionResume('pemeriksa', 'SUBMITTED'), true);
  assert.equal(isAuthorizedForCorrectionResume('manager', 'VERIFIED'), true);
  assert.equal(isAuthorizedForCorrectionResume('admin', 'VERIFIED'), false);
});
