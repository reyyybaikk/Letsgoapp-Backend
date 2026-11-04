const TUG9_SIGNATURE_STAGES = [
  'approval',
  'warehouse_head',
  'inspector',
  'recipient'
];

const TUG9_NEXT_STAGE = new Map([
  ['approval', 'warehouse_head'],
  ['warehouse_head', 'inspector'],
  ['inspector', 'recipient'],
  ['recipient', 'ready']
]);

const TUG9_STAGE_ROLES = new Map([
  ['approval', 'manager'],
  ['warehouse_head', 'pic_gudang'],
  ['inspector', 'pemeriksa'],
  ['recipient', 'lapangan']
]);

function isTug9V2(transaction) {
  return transaction?.doc_type === 'TUG9_PEMAKAIAN' &&
    Number(transaction.tug9_workflow_version) === 2;
}

function isLegacyTug9(transaction) {
  return transaction?.doc_type === 'TUG9_PEMAKAIAN' &&
    Number(transaction.tug9_workflow_version) === 1;
}

function nextTug9Stage(stage) {
  return TUG9_NEXT_STAGE.get(stage) || null;
}

function canRoleSignTug9Stage(role, stage) {
  return TUG9_STAGE_ROLES.get(stage) === role;
}

module.exports = {
  TUG9_SIGNATURE_STAGES,
  canRoleSignTug9Stage,
  isLegacyTug9,
  isTug9V2,
  nextTug9Stage
};
