const GLOBAL_ROLES = new Set(['admin', 'manager']);

function normalizeOptionalId(value) {
  if (value === undefined || value === null) return null;
  const normalized = String(value).trim();
  return normalized === '' || normalized === 'undefined' || normalized === 'null'
    ? null
    : normalized;
}

function isGlobalRole(user) {
  return GLOBAL_ROLES.has(user?.role) && user?.manager_unit !== true;
}

function requireRoles(...roles) {
  const allowedRoles = new Set(roles);
  return (req, res, next) => {
    if (!allowedRoles.has(req.user?.role)) {
      return res.status(403).json({ success: false, message: 'Anda tidak memiliki izin untuk melakukan tindakan ini.' });
    }
    return next();
  };
}

function resolveWarehouseScope(req, requestedWarehouseId, res) {
  const normalizedRequestedWarehouseId = normalizeOptionalId(requestedWarehouseId);
  if (isGlobalRole(req.user)) return normalizedRequestedWarehouseId;

  const assignedWarehouseId = req.user?.warehouse_id;
  if (!assignedWarehouseId) {
    res.status(403).json({ success: false, message: 'Akun ini belum terhubung ke gudang.' });
    return undefined;
  }

  if (normalizedRequestedWarehouseId && normalizedRequestedWarehouseId !== assignedWarehouseId) {
    res.status(403).json({ success: false, message: 'Akses ke gudang tersebut ditolak.' });
    return undefined;
  }

  return assignedWarehouseId;
}

function applyTransactionWarehouseScope(query, warehouseId) {
  const normalizedWarehouseId = normalizeOptionalId(warehouseId);
  if (!normalizedWarehouseId) return query;
  return query.or(`source_warehouse_id.eq.${normalizedWarehouseId},target_warehouse_id.eq.${normalizedWarehouseId}`);
}

module.exports = {
  applyTransactionWarehouseScope,
  isGlobalRole,
  normalizeOptionalId,
  requireRoles,
  resolveWarehouseScope
};
