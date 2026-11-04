const assert = require('node:assert/strict');
const test = require('node:test');
const {
  isAssignedManagerWork,
  normalizeWorkName
} = require('../lib/managerWorkflowAssignment');

test('manager work assignments match the assigned warehouse and normalized work name', () => {
  const assignments = [
    { warehouse_id: 'upkal2', work_name: 'Gardu Induk 20kV' }
  ];

  assert.equal(isAssignedManagerWork(assignments, 'upkal2', '  gardu   induk 20kV '), true);
  assert.equal(isAssignedManagerWork(assignments, 'banjarmasin', 'Gardu Induk 20kV'), false);
  assert.equal(isAssignedManagerWork(assignments, 'upkal2', 'Pelayanan Teknik'), false);
  assert.equal(normalizeWorkName('  BĀNjar  '), 'bānjar');
});
