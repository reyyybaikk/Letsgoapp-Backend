function normalizeWorkName(value) {
  return String(value || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLocaleLowerCase('id-ID');
}

function isAssignedManagerWork(assignments, warehouseId, workName) {
  const normalizedWorkName = normalizeWorkName(workName);
  if (!warehouseId || !normalizedWorkName) return false;
  return assignments.some(assignment =>
    assignment.warehouse_id === warehouseId &&
    normalizeWorkName(assignment.work_name) === normalizedWorkName
  );
}

module.exports = {
  isAssignedManagerWork,
  normalizeWorkName
};
