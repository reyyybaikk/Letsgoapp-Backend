const SIGNATURE_STAGE_ROLES = new Map([
  ['inspector', new Set(['pemeriksa'])],
  ['recipient', new Set(['pic_gudang', 'lapangan'])],
  ['warehouse_head', new Set(['pic_gudang'])],
  ['verification', new Set(['pemeriksa'])],
  ['approval', new Set(['manager'])]
]);

const WORKFLOW_ACTION_ROLES = new Map([
  ['SUBMIT', new Set(['pic_gudang'])],
  ['VERIFY', new Set(['pemeriksa'])],
  ['APPROVE', new Set(['manager'])],
  ['PUBLISH', new Set(['manager'])],
  ['RETURN_FOR_CORRECTION', new Set(['manager'])]
]);
const CORRECTION_RESUME_ROLES = new Map([
  ['DRAFT', new Set(['pic_gudang'])],
  ['SUBMITTED', new Set(['pemeriksa'])],
  ['VERIFIED', new Set(['manager'])]
]);

function isAuthorizedForSignatureStage(role, stage) {
  return SIGNATURE_STAGE_ROLES.get(stage)?.has(role) === true;
}

function isAuthorizedForWorkflowAction(role, action) {
  return WORKFLOW_ACTION_ROLES.get(action)?.has(role) === true;
}

function isWorkflowAction(action) {
  return WORKFLOW_ACTION_ROLES.has(action) || action === 'RESUME_CORRECTION';
}

function isAuthorizedForCorrectionResume(role, resumeStatus) {
  return CORRECTION_RESUME_ROLES.get(resumeStatus)?.has(role) === true;
}

module.exports = {
  isAuthorizedForCorrectionResume,
  isAuthorizedForSignatureStage,
  isAuthorizedForWorkflowAction,
  isWorkflowAction
};
