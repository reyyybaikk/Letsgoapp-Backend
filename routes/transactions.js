const express = require('express');
const router = express.Router();
const crypto = require('node:crypto');
const supabase = require('../config/supabase');
const xlsx = require('xlsx');
const multer = require('multer');
const authMiddleware = require('../middlewares/auth');
const {
  applyTransactionWarehouseScope,
  isGlobalRole,
  normalizeOptionalId,
  requireRoles,
  resolveWarehouseScope
} = require('../middlewares/access');
const { parseLimit, parsePage } = require('../lib/pagination');
const {
  INSPECTION_PHOTO_BUCKET,
  INSPECTION_PHOTO_DOC_TYPES,
  INSPECTION_PHOTO_MAX_SIZE,
  INSPECTION_PHOTO_ROLES,
  INSPECTION_PHOTO_SIGNED_URL_TTL,
  createInspectionPhotoObjectPath,
  createInspectionPhotoReference,
  getInspectionPhotoObjectPath,
  validateInspectionPhoto
} = require('../lib/transactionPhoto');
const {
  TRANSACTION_SIGNATURE_BUCKET,
  TRANSACTION_SIGNATURE_MAX_SIZE,
  TRANSACTION_SIGNATURE_SIGNED_URL_TTL,
  TRANSACTION_SIGNATURE_STAGES,
  createTransactionSignatureObjectPath,
  createTransactionSignatureReference,
  getTransactionSignatureObjectPath,
  validateTransactionSignature
} = require('../lib/transactionSignature');
const { createTransactionPdfBuffer } = require('../lib/transactionPdf');
const {
  canRoleSignTug9Stage,
  isLegacyTug9,
  isTug9V2
} = require('../lib/tug9Workflow');
const {
  isAssignedManagerWork,
  normalizeWorkName
} = require('../lib/managerWorkflowAssignment');
const {
  isAuthorizedForCorrectionResume,
  isAuthorizedForSignatureStage,
  isAuthorizedForWorkflowAction,
  isWorkflowAction
} = require('../lib/transactionWorkflowAuthorization');
const {
  TRANSACTION_DOC_TYPES,
  TRANSACTION_STATUSES,
  sanitizeSearchTerm,
  validateTransactionChanges,
  validateTransactionItems
} = require('../lib/transactionWorkflow');

const TRANSACTION_LIST_SELECT = [
  'id',
  'doc_number',
  'doc_type',
  'transaction_date',
  'status',
  'source_warehouse_id',
  'target_warehouse_id',
  'target_unit_id',
  'recipient_name',
  'inspector_name',
  'work_name',
  'function_name',
  'photo_item_url',
  'photo_delivery_order_url',
  'sig_inspector_url',
  'sig_recipient_url',
  'sig_warehouse_head_url',
  'tug9_workflow_version',
  'tug9_workflow_stage',
  'created_at',
  'updated_at',
  'vendors(name)',
  'source_warehouse:warehouses!source_warehouse_id(name)',
  'target_warehouse:warehouses!target_warehouse_id(name)',
  'operational_units(unit_name)'
].join(', ');

const inspectionPhotoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: INSPECTION_PHOTO_MAX_SIZE, files: 1 },
  fileFilter: (req, file, callback) => {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) {
      return callback(new Error('Foto harus berupa JPEG, PNG, atau WebP.'));
    }
    return callback(null, true);
  }
}).single('file');
const transactionSignatureUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: TRANSACTION_SIGNATURE_MAX_SIZE, files: 1 },
  fileFilter: (req, file, callback) => {
    if (!['image/jpeg', 'image/png'].includes(file.mimetype)) {
      return callback(new Error('Tanda tangan harus berupa JPEG atau PNG.'));
    }
    return callback(null, true);
  }
}).single('file');

const STAGED_PUBLICATION_DOC_TYPES = new Set([
  'TUG3_4_PENERIMAAN',
  'TUG8_MUTASI_KELUAR',
  'TUG9_PEMAKAIAN',
  'TUG10_RETURN'
]);
const TRANSACTION_DOCUMENT_BUCKET = 'transaction-documents';
const TRANSACTION_DOCUMENT_SIGNED_URL_TTL = 5 * 60;

function isUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || ''));
}

async function createInspectionPhotoSignedUrl(reference, transactionId) {
  const objectPath = getInspectionPhotoObjectPath(reference, transactionId);
  if (!objectPath) return null;

  const { data, error } = await supabase.storage
    .from(INSPECTION_PHOTO_BUCKET)
    .createSignedUrl(objectPath, INSPECTION_PHOTO_SIGNED_URL_TTL);
  if (error) throw error;
  return data.signedUrl;
}

async function createStorageSignedUrl(bucket, reference, transactionId, ttl) {
  if (typeof reference !== 'string') return null;
  const prefix = `storage://${bucket}/`;
  if (!reference.startsWith(prefix)) {
    return /^https?:\/\//i.test(reference) ? reference : null;
  }
  const objectPath = reference.slice(prefix.length);
  if (!objectPath.startsWith(`${transactionId}/`) || objectPath.includes('..')) {
    throw new Error('Storage reference does not match its transaction.');
  }
  const { data, error } = await supabase.storage.from(bucket).createSignedUrl(objectPath, ttl);
  if (error) throw error;
  return data.signedUrl;
}

async function getTug9TargetWarehouseId(transaction) {
  if (!transaction?.target_unit_id) return null;
  const { data, error } = await supabase
    .from('operational_units')
    .select('warehouse_id')
    .eq('id', transaction.target_unit_id)
    .maybeSingle();
  if (error) throw error;
  return data?.warehouse_id || null;
}

async function canSignTug9Stage(user, transaction, stage) {
  const isLegacyVerifier = isLegacyTug9(transaction) &&
    stage === 'verification' &&
    user?.role === 'pic_gudang';
  if (!isLegacyVerifier && !canRoleSignTug9Stage(user?.role, stage)) return false;
  if (stage === 'verification' && isLegacyTug9(transaction)) {
    if (user.role !== 'pic_gudang' || !transaction.source_warehouse_id) return false;
    const { data, error } = await supabase
      .from('transaction_workflow_approvers')
      .select('id')
      .eq('doc_type', 'TUG9_PEMAKAIAN')
      .eq('stage', 'verification')
      .eq('warehouse_id', transaction.source_warehouse_id)
      .eq('user_id', user.id)
      .eq('is_active', true)
      .limit(1);
    if (error) throw error;
    return Boolean(data?.length);
  }

  if (stage === 'warehouse_head') {
    if (!transaction.source_warehouse_id) return false;
    const { data, error } = await supabase
      .from('transaction_workflow_approvers')
      .select('id')
      .eq('doc_type', 'TUG9_PEMAKAIAN')
      .eq('stage', 'warehouse_head')
      .eq('warehouse_id', transaction.source_warehouse_id)
      .eq('user_id', user.id)
      .eq('is_active', true)
      .limit(1);
    if (error) throw error;
    return Boolean(data?.length);
  }

  const targetWarehouseId = await getTug9TargetWarehouseId(transaction);
  if (!targetWarehouseId) return false;

  if (stage === 'approval') {
    return authorizeTug9ManagerUnit(user, transaction);
  }

  if (stage === 'recipient') {
    const { data, error } = await supabase
      .from('users')
      .select('primary_warehouse_id')
      .eq('id', user.id)
      .eq('is_active', true)
      .maybeSingle();
    if (error) throw error;
    if (!data || data.primary_warehouse_id !== targetWarehouseId) return false;
    return user.role === 'lapangan';
  }

  if (stage === 'inspector') {
    if (transaction.inspector_name?.trim() !== String(user.full_name || '').trim()) return false;
    const { data, error } = await supabase
      .from('warehouse_officers')
      .select('id')
      .eq('warehouse_id', transaction.source_warehouse_id)
      .eq('user_id', user.id)
      .eq('position_type', 'PEMERIKSA')
      .eq('is_active', true)
      .limit(1);
    if (error) throw error;
    return Boolean(data?.length);
  }

  return false;
}

async function authorizeTug9ManagerUnit(user, transaction) {
  if (user?.role !== 'manager' || transaction?.doc_type !== 'TUG9_PEMAKAIAN') return true;
  const targetWarehouseId = await getTug9TargetWarehouseId(transaction);
  const { data, error } = await supabase
    .from('users')
    .select('primary_warehouse_id')
    .eq('id', user.id)
    .eq('is_active', true)
    .maybeSingle();
  if (error) throw error;
  if (targetWarehouseId && data?.primary_warehouse_id === targetWarehouseId) return true;

  const { data: assignments, error: assignmentError } = await supabase
    .from('transaction_workflow_manager_assignments')
    .select('warehouse_id, work_name')
    .eq('doc_type', 'TUG9_PEMAKAIAN')
    .eq('user_id', user.id)
    .eq('is_active', true);
  if (assignmentError) throw assignmentError;
  return (targetWarehouseId &&
      isAssignedManagerWork(assignments || [], targetWarehouseId, transaction.work_name)) ||
    (transaction.source_warehouse_id &&
      isAssignedManagerWork(assignments || [], transaction.source_warehouse_id, transaction.work_name));
}

async function managerUnitCanAccessTransaction(user, transaction) {
  if (user?.role !== 'manager' || user?.manager_unit !== true) return true;
  if (transaction?.doc_type === 'TUG9_PEMAKAIAN') {
    return authorizeTug9ManagerUnit(user, transaction);
  }
  const warehouseId = user.warehouse_id;
  return Boolean(warehouseId && (
    transaction?.source_warehouse_id === warehouseId ||
    transaction?.target_warehouse_id === warehouseId
  ));
}

function managerAssignmentScopes(assignments, units) {
  const workNamesByWarehouse = new Map();
  for (const assignment of assignments || []) {
    const workNames = workNamesByWarehouse.get(assignment.warehouse_id) || new Set();
    workNames.add(assignment.work_name);
    workNamesByWarehouse.set(assignment.warehouse_id, workNames);
  }

  return [...workNamesByWarehouse.entries()].map(([warehouseId, workNames]) => {
    const names = [...workNames];
    const normalizedNames = names.map(normalizeWorkName);
    const unitIds = units
      .filter(unit => unit.warehouse_id === warehouseId &&
        normalizedNames.some(workName =>
          normalizeWorkName(unit.job_type) === workName ||
          normalizeWorkName(unit.unit_name).startsWith(workName)
        ))
      .map(unit => unit.id);
    return { unitIds, workNames: names };
  }).filter(scope => scope.workNames.length);
}

async function applyTug9ManagerListScope(query, user, docType, searchTerm = '') {
  if (user?.manager_unit !== true) return query;

  const { data: manager, error: managerError } = await supabase
    .from('users')
    .select('primary_warehouse_id')
    .eq('id', user.id)
    .eq('is_active', true)
    .maybeSingle();
  if (managerError) throw managerError;
  const { data: assignments, error: assignmentError } = await supabase
    .from('transaction_workflow_manager_assignments')
    .select('warehouse_id, work_name')
    .eq('doc_type', 'TUG9_PEMAKAIAN')
    .eq('user_id', user.id)
    .eq('is_active', true);
  if (assignmentError) throw assignmentError;

  const managerWarehouseId = normalizeOptionalId(
    manager?.primary_warehouse_id || user?.warehouse_id
  );
  const validAssignments = (assignments || []).filter(assignment =>
    normalizeOptionalId(assignment.warehouse_id)
  );
  const warehouseIds = [...new Set([
    managerWarehouseId,
    ...validAssignments.map(assignment => normalizeOptionalId(assignment.warehouse_id))
  ].filter(Boolean))];
  let units = [];
  if (warehouseIds.length) {
    const { data, error } = await supabase
      .from('operational_units')
      .select('id, warehouse_id, unit_name, job_type')
      .in('warehouse_id', warehouseIds);
    if (error) throw error;
    units = data || [];
  }
  const homeUnitIds = units
    .filter(unit => normalizeOptionalId(unit.warehouse_id) === managerWarehouseId)
    .map(unit => normalizeOptionalId(unit.id))
    .filter(Boolean);
  const assignmentScopes = managerAssignmentScopes(validAssignments, units)
    .map(scope => ({
      ...scope,
      warehouseId: normalizeOptionalId(scope.warehouseId),
      unitIds: scope.unitIds.map(unitId => normalizeOptionalId(unitId)).filter(Boolean)
    }))
    .filter(scope => scope.warehouseId);
  const assignmentClauses = assignmentScopes.flatMap(scope => {
    const workNames = scope.workNames
      .map(name => `"${name.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)
      .join(',');
    return [
      `and(source_warehouse_id.eq.${scope.warehouseId},work_name.in.(${workNames}))`,
      ...(scope.unitIds.length
        ? [`and(target_unit_id.in.(${scope.unitIds.join(',')}),work_name.in.(${workNames}))`]
        : [])
    ];
  });
  const search = searchTerm
    ? `or(doc_number.ilike.%${searchTerm}%,recipient_name.ilike.%${searchTerm}%,work_name.ilike.%${searchTerm}%,inspector_name.ilike.%${searchTerm}%)`
    : null;
  const noUnits = 'target_unit_id.eq.00000000-0000-0000-0000-000000000000';
  if (docType === 'TUG9_PEMAKAIAN') {
    const allowedClauses = [
      ...(homeUnitIds.length ? [`target_unit_id.in.(${homeUnitIds.join(',')})`] : []),
      ...assignmentClauses
    ];
    query = allowedClauses.length
      ? query.or(allowedClauses.join(','))
      : query.eq('target_unit_id', '00000000-0000-0000-0000-000000000000');
    return search ? query.or(search.slice(3, -1)) : query;
  }
  if (docType) return search ? query.or(search.slice(3, -1)) : query;

  const allowedUnits = [
    ...(homeUnitIds.length ? [`target_unit_id.in.(${homeUnitIds.join(',')})`] : []),
    ...assignmentClauses
  ].join(',');
  const allowedTug9Units = allowedUnits || noUnits;
  const warehouseScope = managerWarehouseId
    ? `or(source_warehouse_id.eq.${managerWarehouseId},target_warehouse_id.eq.${managerWarehouseId})`
    : 'or(source_warehouse_id.eq.00000000-0000-0000-0000-000000000000,target_warehouse_id.eq.00000000-0000-0000-0000-000000000000)';
  const nonTug9 = search
    ? `and(doc_type.neq.TUG9_PEMAKAIAN,${warehouseScope},${search})`
    : `and(doc_type.neq.TUG9_PEMAKAIAN,${warehouseScope})`;
  const allowedTug9 = search
    ? `and(doc_type.eq.TUG9_PEMAKAIAN,or(${allowedTug9Units}),${search})`
    : `and(doc_type.eq.TUG9_PEMAKAIAN,or(${allowedTug9Units}))`;
  return query.or(`${nonTug9},${allowedTug9}`);
}

async function authorizeSignatureStage(req, res, transaction, stage) {
  const role = req.user?.role;
  if (isLegacyTug9(transaction) && stage === 'verification') {
    if (transaction.status !== 'SUBMITTED' &&
        !(transaction.status === 'NEEDS_CORRECTION' &&
          transaction.correction_stage === 'verification')) {
      res.status(409).json({ success: false, message: 'Tahap verifikasi TUG 9 belum aktif.' });
      return false;
    }
    if (!await canSignTug9Stage(req.user, transaction, stage)) {
      res.status(403).json({ success: false, message: 'Akun tidak ditugaskan sebagai verifikator TUG 9 untuk gudang ini.' });
      return false;
    }
    return true;
  }

  if (isTug9V2(transaction)) {
    if (transaction.tug9_workflow_stage !== stage ||
        !['DRAFT', 'NEEDS_CORRECTION'].includes(transaction.status)) {
      res.status(409).json({ success: false, message: 'Tahap tanda tangan ini belum aktif.' });
      return false;
    }
    if (transaction.status === 'NEEDS_CORRECTION' &&
        transaction.correction_stage !== stage) {
      res.status(409).json({ success: false, message: 'Tahap tanda tangan ini belum aktif untuk koreksi.' });
      return false;
    }
    if (!await canSignTug9Stage(req.user, transaction, stage)) {
      res.status(403).json({ success: false, message: 'Akun tidak ditugaskan untuk menandatangani tahap TUG 9 ini.' });
      return false;
    }
    if (stage === 'inspector' &&
        transaction.inspector_name?.trim() !== String(req.user.full_name || '').trim()) {
      res.status(403).json({ success: false, message: 'Nama pemeriksa pada transaksi tidak sesuai dengan akun yang menandatangani.' });
      return false;
    }
    return true;
  }

  if (!isAuthorizedForSignatureStage(role, stage)) {
    res.status(403).json({ success: false, message: 'Role akun tidak berwenang mengisi tanda tangan tahap ini.' });
    return false;
  }

  const transactionWarehouses = [
    transaction.source_warehouse_id,
    transaction.target_warehouse_id
  ].filter(Boolean);
  const assignedWarehouseId = req.user?.warehouse_id;
  if (!transactionWarehouses.length ||
      (assignedWarehouseId && !transactionWarehouses.includes(assignedWarehouseId)) ||
      (!assignedWarehouseId && !isGlobalRole(req.user))) {
    res.status(403).json({ success: false, message: 'Akses tanda tangan untuk gudang ini ditolak.' });
    return false;
  }
  if (stage === 'inspector') {
    const { data, error } = await supabase
      .from('warehouse_officers')
      .select('id')
      .in('warehouse_id', transactionWarehouses)
      .eq('user_id', req.user.id)
      .eq('position_type', 'PEMERIKSA')
      .eq('is_active', true)
      .limit(1);
    if (error) {
      console.error('Inspector eligibility lookup failed:', error.message);
      res.status(500).json({ success: false, message: 'Kewenangan pemeriksa belum dapat diverifikasi.' });
      return false;
    }
    if (!data?.length) {
      res.status(403).json({ success: false, message: 'Akun tidak tercatat sebagai pemeriksa aktif di gudang transaksi.' });
      return false;
    }
    if (transaction.inspector_name &&
        transaction.inspector_name.trim() !== String(req.user.full_name || '').trim()) {
      res.status(403).json({ success: false, message: 'Nama pemeriksa pada transaksi tidak sesuai dengan akun yang menandatangani.' });
      return false;
    }
    return true;
  }

  return true;
}

function sendWorkflowError(res, error, fallbackMessage) {
  if (error?.code === 'P0001') {
    const message = String(error.message || '');
    if (message.includes('not found')) {
      return res.status(404).json({ success: false, message: 'Transaksi tidak ditemukan.' });
    }
    if (message.includes('All required signatures are present')) {
      return res.status(409).json({ success: false, message: 'Semua tanda tangan sudah lengkap; transaksi tidak memerlukan koreksi.' });
    }
    if (message.includes('Correction reason')) {
      return res.status(400).json({ success: false, message: 'Alasan koreksi wajib diisi (3–1000 karakter).' });
    }
    if (message.includes('Signature is not') || message.includes('Correction requirements') ||
        message.includes('Correction signature') || message.includes('incomplete') ||
        message.includes('are incomplete')) {
      return res.status(409).json({ success: false, message: 'Tahap belum dapat dilanjutkan. Periksa kembali tanda tangan dan persyaratan tahap ini.' });
    }
    if (message.includes('Only approved transactions')) {
      return res.status(409).json({ success: false, message: 'Pengembalian koreksi hanya tersedia untuk transaksi yang sudah disetujui.' });
    }
    return res.status(409).json({ success: false, message: 'Transaksi tidak dapat berpindah tahap dari status saat ini.' });
  }
  console.error(fallbackMessage, error?.message || error);
  return res.status(500).json({ success: false, message: fallbackMessage });
}

async function publishApprovedTransaction(transactionId, actorId, res) {
  const { data: prepared, error: prepareError } = await supabase.rpc(
    'prepare_transaction_publication',
    { payload: { transaction_id: transactionId } }
  );
  if (prepareError) {
    sendWorkflowError(res, prepareError, 'Dokumen belum siap diterbitkan.');
    return null;
  }

  const { data: transaction, error: lookupError } = await supabase
    .from('transactions')
    .select('id, doc_number, doc_type, transaction_date, tug9_workflow_version, source_warehouse:warehouses!source_warehouse_id(name), target_warehouse:warehouses!target_warehouse_id(name), operational_units(unit_name), work_name, function_name, request_reference, handed_over_by, inspector_name, recipient_name, sig_inspector_url, sig_recipient_url, sig_warehouse_head_url, sig_verification_url, sig_approval_url, transaction_items(id, item_index, quantity, unit_price, total_price, condition, remarks, items(item_code, name, unit_of_measure)), transaction_audit_events(event_type, reason, created_at, actor:users!actor_id(full_name))')
    .eq('id', transactionId)
    .maybeSingle();
  if (lookupError || !transaction || transaction.doc_number !== prepared?.doc_number) {
    console.error('Approved transaction lookup failed:', lookupError?.message || 'document number mismatch');
    res.status(500).json({ success: false, message: 'Data dokumen belum dapat disiapkan untuk PDF.' });
    return null;
  }

  let uploadedPath;
  let publicationCompleted = false;
  try {
    const pdfBuffer = await createTransactionPdfBuffer(supabase, transaction);
    uploadedPath = `${transaction.id}/${crypto.randomUUID()}.pdf`;
    const { error: uploadError } = await supabase.storage
      .from(TRANSACTION_DOCUMENT_BUCKET)
      .upload(uploadedPath, pdfBuffer, {
        contentType: 'application/pdf',
        cacheControl: '3600',
        upsert: false
      });
    if (uploadError) throw uploadError;

    const pdfReference = `storage://${TRANSACTION_DOCUMENT_BUCKET}/${uploadedPath}`;
    const { data, error } = await supabase.rpc('complete_transaction_publication', {
      payload: {
        transaction_id: transactionId,
        actor_id: actorId,
        pdf_reference: pdfReference
      }
    });
    if (error) {
      const { data: current, error: lookupError } = await supabase
        .from('transactions')
        .select('id, doc_number, status, pdf_tug_doc_url')
        .eq('id', transactionId)
        .maybeSingle();
      if (lookupError) {
        console.error('Publication status lookup failed:', lookupError.message);
        res.status(500).json({ success: false, message: 'Status penerbitan belum dapat dipastikan. Periksa kembali dokumen sebelum mencoba ulang.' });
        return null;
      }
      publicationCompleted = current?.status === 'COMPLETED' &&
        current.pdf_tug_doc_url === pdfReference;
      if (!publicationCompleted) {
        const { error: cleanupError } = await supabase.storage
          .from(TRANSACTION_DOCUMENT_BUCKET)
          .remove([uploadedPath]);
        if (cleanupError) console.error('Unpublished PDF cleanup failed:', cleanupError.message);
        sendWorkflowError(res, error, 'PDF resmi belum dapat diterbitkan.');
        return null;
      }
    }
    publicationCompleted = true;

    const signedUrl = await createStorageSignedUrl(
      TRANSACTION_DOCUMENT_BUCKET,
      pdfReference,
      transactionId,
      TRANSACTION_DOCUMENT_SIGNED_URL_TTL
    );
    return { ...(data || { id: transactionId, doc_number: transaction.doc_number, status: 'COMPLETED', pdf_tug_doc_url: pdfReference }), pdf_signed_url: signedUrl };
  } catch (error) {
    if (uploadedPath && !publicationCompleted) {
      const { error: cleanupError } = await supabase.storage
        .from(TRANSACTION_DOCUMENT_BUCKET)
        .remove([uploadedPath]);
      if (cleanupError) console.error('Unpublished PDF cleanup failed:', cleanupError.message);
    }
    console.error('Transaction PDF publication failed:', error.message);
    res.status(500).json({ success: false, message: 'PDF resmi belum dapat diterbitkan. Silakan coba lagi.' });
    return null;
  }
}

router.use(authMiddleware);

// 0. GET: /api/transactions/export-xlsx (Export File Excel Transaksi)
router.get('/export-xlsx', async (req, res) => {
  try {
    const { doc_type, start_date, end_date, q } = req.query;
    const searchTerm = sanitizeSearchTerm(q);
    const warehouseId = resolveWarehouseScope(req, req.query.warehouse_id, res);
    if (res.headersSent) return;

    let query = supabase
      .from('transactions')
      .select('id, doc_number, doc_type, transaction_date, status, recipient_name, work_name, vendors(name), source_warehouse:warehouses!source_warehouse_id(name), target_warehouse:warehouses!target_warehouse_id(name), transaction_items(quantity, unit_price, total_price, items(item_code, name, unit_of_measure))')
      .order('transaction_date', { ascending: false });

    if (doc_type) query = query.eq('doc_type', doc_type);
    const isManagerUnit = req.user?.role === 'manager' && req.user?.manager_unit === true;
    if (!isManagerUnit || (doc_type && doc_type !== 'TUG9_PEMAKAIAN')) {
      query = applyTransactionWarehouseScope(query, warehouseId);
    }
    if (isManagerUnit) {
      query = await applyTug9ManagerListScope(query, req.user, doc_type, searchTerm);
    }
    if (start_date) query = query.gte('transaction_date', start_date);
    if (end_date) query = query.lte('transaction_date', end_date);
    if (searchTerm && !(isManagerUnit && !doc_type)) {
      query = query.or(`doc_number.ilike.%${searchTerm}%,recipient_name.ilike.%${searchTerm}%,work_name.ilike.%${searchTerm}%`);
    }

    const { data, error } = await query;
    if (error) return res.status(500).json({ success: false, message: error.message });

    // Format Baris Excel
    const rows = [];
    let no = 1;
    (data || []).forEach(tx => {
      const items = tx.transaction_items || [];
      if (items.length === 0) {
        rows.push({
          'No': no++,
          'No Dokumen': tx.doc_number,
          'Tanggal': tx.transaction_date,
          'Jenis Dokumen': tx.doc_type,
          'Status': tx.status,
          'Gudang Asal': tx.source_warehouse?.name || '-',
          'Gudang Tujuan': tx.target_warehouse?.name || '-',
          'Penerima / Pemohon': tx.recipient_name || '-',
          'Pekerjaan / Mitra': tx.work_name || (tx.vendors?.name || '-'),
          'Kode Barang': '-',
          'Nama Material': '-',
          'Jumlah': 0,
          'Satuan': '-',
          'Harga Satuan': 0,
          'Total Nilai': 0
        });
      } else {
        items.forEach(itm => {
          rows.push({
            'No': no++,
            'No Dokumen': tx.doc_number,
            'Tanggal': tx.transaction_date,
            'Jenis Dokumen': tx.doc_type,
            'Status': tx.status,
            'Gudang Asal': tx.source_warehouse?.name || '-',
            'Gudang Tujuan': tx.target_warehouse?.name || '-',
            'Penerima / Pemohon': tx.recipient_name || '-',
            'Pekerjaan / Mitra': tx.work_name || (tx.vendors?.name || '-'),
            'Kode Barang': itm.items?.item_code || '-',
            'Nama Material': itm.items?.name || '-',
            'Jumlah': itm.quantity || 0,
            'Satuan': itm.items?.unit_of_measure || 'pcs',
            'Harga Satuan': itm.unit_price || 0,
            'Total Nilai': itm.total_price || 0
          });
        });
      }
    });

    const worksheet = xlsx.utils.json_to_sheet(rows);
    const workbook = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(workbook, worksheet, 'Data Transaksi');
    const buffer = xlsx.write(workbook, { type: 'buffer', bookType: 'xlsx' });
    const filename = `Monitoring_Transaksi_${doc_type || 'Semua'}_${Date.now()}.xlsx`;

    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    return res.send(buffer);
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// 1. GET: /api/transactions (Daftar Transaksi + Filter Doc Type, Tanggal, dan Search)
router.get('/', async (req, res) => {
  try {
    const { doc_type, status, start_date, end_date, q } = req.query;
    const warehouseId = resolveWarehouseScope(req, req.query.warehouse_id, res);
    if (res.headersSent) return;
    const limit = parseLimit(req.query.limit, 100, 500);
    const page = parsePage(req.query.page, 1);
    const offset = (page - 1) * limit;
    if (!Number.isSafeInteger(offset) || offset > 1000000) {
      return res.status(400).json({ success: false, message: 'Nomor halaman terlalu besar.' });
    }
    if (doc_type && !TRANSACTION_DOC_TYPES.has(String(doc_type))) {
      return res.status(400).json({ success: false, message: 'Jenis dokumen transaksi tidak valid.' });
    }
    if (status && !TRANSACTION_STATUSES.has(String(status))) {
      return res.status(400).json({ success: false, message: 'Status transaksi tidak valid.' });
    }
    const searchTerm = sanitizeSearchTerm(q);

    let query = supabase
      .from('transactions')
      .select(TRANSACTION_LIST_SELECT, { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (doc_type) query = query.eq('doc_type', doc_type);
    const managerTug9ApprovalQueue = req.user?.role === 'manager' &&
      status === 'SUBMITTED' &&
      (!doc_type || doc_type === 'TUG9_PEMAKAIAN');
    if (managerTug9ApprovalQueue) {
      query = doc_type === 'TUG9_PEMAKAIAN'
        ? query.or('status.eq.SUBMITTED,and(status.eq.DRAFT,tug9_workflow_version.eq.2,tug9_workflow_stage.eq.approval)')
        : query.or('status.eq.SUBMITTED,and(doc_type.eq.TUG9_PEMAKAIAN,status.eq.DRAFT,tug9_workflow_version.eq.2,tug9_workflow_stage.eq.approval)');
    } else if (status) {
      query = query.eq('status', status);
    }
    const isManagerUnit = req.user?.role === 'manager' && req.user?.manager_unit === true;
    if (!isManagerUnit || (doc_type && doc_type !== 'TUG9_PEMAKAIAN')) {
      query = applyTransactionWarehouseScope(query, warehouseId);
    }
    if (isManagerUnit) {
      query = await applyTug9ManagerListScope(query, req.user, doc_type, searchTerm);
    }
    if (start_date) query = query.gte('transaction_date', start_date);
    if (end_date) query = query.lte('transaction_date', end_date);
    if (searchTerm && !(isManagerUnit && !doc_type)) {
      query = query.or(`doc_number.ilike.%${searchTerm}%,recipient_name.ilike.%${searchTerm}%,work_name.ilike.%${searchTerm}%,inspector_name.ilike.%${searchTerm}%`);
    }

    const { data, error, count } = await query;
    if (error) {
      console.error('Transaction list lookup failed:', error.message);
      return res.status(500).json({ success: false, message: 'Daftar transaksi belum dapat dimuat.' });
    }

    return res.json({
      success: true,
      transactions: data || [],
      pagination: {
        page,
        limit,
        total: count || 0,
        total_pages: Math.ceil((count || 0) / limit)
      }
    });
  } catch (err) {
    console.error('Transaction list lookup failed:', err.message);
    return res.status(500).json({ success: false, message: 'Daftar transaksi belum dapat dimuat.' });
  }
});

router.get('/:id/qr', async (req, res) => {
  try {
    if (!isUuid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'ID transaksi tidak valid.' });
    }
    const warehouseId = resolveWarehouseScope(req, req.query.warehouse_id, res);
    if (res.headersSent) return;

    let query = supabase
      .from('transactions')
      .select('id, doc_number, doc_type, status, source_warehouse_id, target_warehouse_id, target_unit_id, work_name, tug9_workflow_version')
      .eq('id', req.params.id);
    const isManagerUnit = req.user?.role === 'manager' && req.user?.manager_unit === true;
    if (!isManagerUnit) query = applyTransactionWarehouseScope(query, warehouseId);

    const { data, error } = await query.maybeSingle();
    if (error) {
      console.error('Transaction QR lookup failed:', error.message);
      return res.status(500).json({ success: false, message: 'Referensi QR belum dapat dibuat.' });
    }
    if (!data) return res.status(404).json({ success: false, message: 'Transaksi tidak ditemukan.' });
    if (!await managerUnitCanAccessTransaction(req.user, data)) {
      return res.status(404).json({ success: false, message: 'Transaksi tidak ditemukan.' });
    }
    if (data.status !== 'COMPLETED' || !data.doc_number) {
      return res.status(409).json({ success: false, message: 'QR resmi tersedia setelah dokumen diterbitkan.' });
    }

    return res.json({
      success: true,
      qr: {
        format: 'letsgo.transaction.v1',
        payload: `letsgo://transactions/${data.id}`,
        transaction_id: data.id,
        doc_number: data.doc_number,
        doc_type: data.doc_type
      }
    });
  } catch (error) {
    console.error('Transaction QR lookup failed:', error.message);
    return res.status(500).json({ success: false, message: 'Referensi QR belum dapat dibuat.' });
  }
});

router.post('/:id/signatures/:stage', async (req, res, next) => {
  try {
    const stage = String(req.params.stage || '').toLowerCase();
    if (!TRANSACTION_SIGNATURE_STAGES.has(stage)) {
      return res.status(400).json({ success: false, message: 'Tahap tanda tangan tidak valid.' });
    }
    const transaction = await loadScopedTransaction(req, res);
    if (!transaction) return;
    if (!STAGED_PUBLICATION_DOC_TYPES.has(transaction.doc_type)) {
      return res.status(400).json({ success: false, message: 'Jenis dokumen ini belum menggunakan tanda tangan bertahap.' });
    }
    if (stage === 'warehouse_head' && !isTug9V2(transaction)) {
      return res.status(400).json({ success: false, message: 'Tanda tangan Kepala Gudang hanya tersedia pada workflow TUG 9 baru.' });
    }
    if (stage === 'recipient' && !transaction.recipient_name?.trim()) {
      return res.status(400).json({ success: false, message: 'Nama penerima wajib diisi sebelum tanda tangan.' });
    }
    if (stage === 'inspector' && !transaction.inspector_name?.trim()) {
      return res.status(400).json({ success: false, message: 'Nama pemeriksa wajib diisi sebelum tanda tangan.' });
    }
    if (isTug9V2(transaction) &&
        transaction.tug9_workflow_stage !== stage) {
      return res.status(409).json({ success: false, message: 'Tahap tanda tangan ini belum aktif.' });
    }
    if (transaction.status === 'NEEDS_CORRECTION' && transaction.correction_stage !== stage) {
      return res.status(409).json({ success: false, message: 'Tahap tanda tangan ini belum aktif untuk koreksi.' });
    }
    if (!await authorizeSignatureStage(req, res, transaction, stage)) return;
    req.signatureTransaction = transaction;
    req.signatureStage = stage;
    transactionSignatureUpload(req, res, error => {
      if (error) return next(error);
      return next();
    });
  } catch (error) {
    return next(error);
  }
}, async (req, res) => {
  let uploadedPath;
  try {
    const transaction = req.signatureTransaction;
    const stage = req.signatureStage;
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'Gambar tanda tangan wajib diunggah.' });
    }
    const validationError = validateTransactionSignature(req.file.buffer, req.file.mimetype);
    if (validationError) return res.status(400).json({ success: false, message: validationError });

    uploadedPath = createTransactionSignatureObjectPath(
      transaction.id,
      stage,
      req.file.mimetype
    );
    const { error: uploadError } = await supabase.storage
      .from(TRANSACTION_SIGNATURE_BUCKET)
      .upload(uploadedPath, req.file.buffer, {
        contentType: req.file.mimetype,
        cacheControl: '3600',
        upsert: false
      });
    if (uploadError) {
      console.error('Transaction signature upload failed:', uploadError.message);
      return res.status(500).json({ success: false, message: 'Tanda tangan belum dapat disimpan.' });
    }

    const signatureReference = createTransactionSignatureReference(uploadedPath);
    const signatureRpc = isTug9V2(transaction)
      ? 'record_tug9_signature'
      : transaction.status === 'NEEDS_CORRECTION'
        ? 'record_transaction_correction_signature'
        : 'record_transaction_signature';
    const { error } = await supabase.rpc(signatureRpc, {
      payload: {
        transaction_id: transaction.id,
        actor_id: req.user.id,
        stage,
        signature_reference: signatureReference
      }
    });
    if (error) {
      const { error: cleanupError } = await supabase.storage
        .from(TRANSACTION_SIGNATURE_BUCKET)
        .remove([uploadedPath]);
      if (cleanupError) console.error('Unattached signature cleanup failed:', cleanupError.message);
      return sendWorkflowError(res, error, 'Tanda tangan belum dapat dikaitkan dengan transaksi.');
    }

    // TUG 9 v2 is complete after the recipient signs. Publish the official
    // document immediately so APPROVED is accompanied by a downloadable PDF.
    if (stage === 'recipient' && isTug9V2(transaction)) {
      const published = await publishApprovedTransaction(transaction.id, req.user.id, res);
      if (!published) return;
      return res.json({
        success: true,
        message: 'Tanda tangan penerima berhasil disimpan dan PDF resmi diterbitkan.',
        stage,
        transaction: published
      });
    }

    return res.json({
      success: true,
      message: 'Tanda tangan berhasil disimpan.',
      stage
    });
  } catch (error) {
    if (uploadedPath) {
      const { error: cleanupError } = await supabase.storage
        .from(TRANSACTION_SIGNATURE_BUCKET)
        .remove([uploadedPath]);
      if (cleanupError) console.error('Unattached signature cleanup failed:', cleanupError.message);
    }
    console.error('Transaction signature processing failed:', error.message);
    return res.status(500).json({ success: false, message: 'Tanda tangan belum dapat diproses.' });
  }
});

router.post('/:id/workflow', async (req, res) => {
  try {
    const action = String(req.body?.action || '').toUpperCase();
    const transaction = await loadScopedTransaction(req, res);
    if (!transaction) return;
    if (!STAGED_PUBLICATION_DOC_TYPES.has(transaction.doc_type)) {
      return res.status(400).json({ success: false, message: 'Jenis dokumen ini belum menggunakan workflow bertahap.' });
    }

    if (!isWorkflowAction(action)) {
      return res.status(400).json({ success: false, message: 'Aksi workflow tidak valid.' });
    }
    if (isTug9V2(transaction) &&
        !['PUBLISH', 'RETURN_FOR_CORRECTION'].includes(action)) {
      return res.status(409).json({ success: false, message: 'TUG 9 menggunakan urutan tanda tangan khusus; tahapnya tidak dapat dilompati.' });
    }
    const authorized = action === 'RESUME_CORRECTION'
      ? isLegacyTug9(transaction) && transaction.correction_resume_status === 'SUBMITTED'
        ? await canSignTug9Stage(req.user, transaction, 'verification')
        : isAuthorizedForCorrectionResume(req.user.role, transaction.correction_resume_status)
      : action === 'VERIFY' && isLegacyTug9(transaction)
        ? await canSignTug9Stage(req.user, transaction, 'verification')
        : isAuthorizedForWorkflowAction(req.user.role, action);
    if (!authorized) {
      return res.status(403).json({ success: false, message: 'Role akun tidak berwenang menjalankan tahap ini.' });
    }
    if (transaction.doc_type === 'TUG9_PEMAKAIAN' &&
        !await authorizeTug9ManagerUnit(req.user, transaction)) {
      return res.status(403).json({ success: false, message: 'Manager hanya dapat memproses TUG 9 untuk gudang unit yang ditugaskan.' });
    }

    if (action === 'RETURN_FOR_CORRECTION') {
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
      if (reason.length < 3 || reason.length > 1000) {
        return res.status(400).json({ success: false, message: 'Alasan koreksi wajib diisi (3–1000 karakter).' });
      }
      if (transaction.status !== 'APPROVED') {
        return res.status(409).json({ success: false, message: 'Pengembalian koreksi hanya tersedia untuk transaksi yang sudah disetujui.' });
      }
      const correctionRpc = isTug9V2(transaction)
        ? 'return_tug9_transaction_for_correction'
        : 'return_approved_transaction_for_correction';
      const { data, error } = await supabase.rpc(correctionRpc, {
        payload: { transaction_id: transaction.id, actor_id: req.user.id, reason }
      });
      if (error) return sendWorkflowError(res, error, 'Transaksi belum dapat dikembalikan untuk koreksi.');
      return res.json({
        success: true,
        message: 'Transaksi dikembalikan untuk melengkapi tanda tangan.',
        transaction: data
      });
    }

    if (action === 'RESUME_CORRECTION') {
      if (transaction.status !== 'NEEDS_CORRECTION') {
        return res.status(409).json({ success: false, message: 'Transaksi tidak sedang menunggu koreksi.' });
      }
      const { data, error } = await supabase.rpc('resume_transaction_correction', {
        payload: { transaction_id: transaction.id, actor_id: req.user.id }
      });
      if (error) return sendWorkflowError(res, error, 'Tahap koreksi belum dapat dilanjutkan.');
      return res.json({
        success: true,
        message: `Koreksi selesai. Transaksi kembali ke tahap ${data.status}.`,
        transaction: data
      });
    }

    if (action === 'PUBLISH') {
      if (transaction.status === 'COMPLETED') {
        const signedUrl = await createStorageSignedUrl(
          TRANSACTION_DOCUMENT_BUCKET,
          transaction.pdf_tug_doc_url,
          transaction.id,
          TRANSACTION_DOCUMENT_SIGNED_URL_TTL
        );
        return res.json({
          success: true,
          message: `Dokumen ${transaction.doc_number} sudah diterbitkan.`,
          transaction: { id: transaction.id, doc_number: transaction.doc_number, status: transaction.status, pdf_signed_url: signedUrl }
        });
      }
      if (transaction.status !== 'APPROVED') {
        return res.status(409).json({ success: false, message: 'Dokumen hanya dapat diterbitkan setelah Approval.' });
      }
      const published = await publishApprovedTransaction(transaction.id, req.user.id, res);
      if (!published) return;
      return res.json({
        success: true,
        message: `Dokumen ${published.doc_number} berhasil diterbitkan.`,
        transaction: published
      });
    }

    if (action === 'SUBMIT' && transaction.status !== 'DRAFT') {
      return res.status(409).json({ success: false, message: 'Hanya draft yang dapat diajukan.' });
    }
    if (action === 'VERIFY' && transaction.status !== 'SUBMITTED') {
      return res.status(409).json({ success: false, message: 'Verifikasi hanya dapat dilakukan setelah pengajuan.' });
    }
    if (action === 'APPROVE' && transaction.status !== 'VERIFIED') {
      return res.status(409).json({ success: false, message: 'Approval hanya dapat dilakukan setelah verifikasi.' });
    }

    const { data, error } = await supabase.rpc('advance_transaction_workflow', {
      payload: {
        transaction_id: transaction.id,
        actor_id: req.user.id,
        action
      }
    });
    if (error) return sendWorkflowError(res, error, 'Tahap workflow belum dapat diperbarui.');
    return res.json({
      success: true,
      message: `Tahap transaksi berhasil diperbarui menjadi ${data.status}.`,
      transaction: data
    });
  } catch (error) {
    console.error('Transaction workflow transition failed:', error.message);
    return res.status(500).json({ success: false, message: 'Tahap transaksi belum dapat diperbarui.' });
  }
});

router.post('/:id/photo', async (req, res, next) => {
  try {
    if (!INSPECTION_PHOTO_ROLES.has(req.user?.role)) {
      return res.status(403).json({ success: false, message: 'Hanya Pemeriksa yang dapat mengunggah foto verifikasi.' });
    }

    const transaction = await loadScopedTransaction(req, res);
    if (!transaction) return;
    if (!INSPECTION_PHOTO_DOC_TYPES.has(transaction.doc_type)) {
      return res.status(400).json({ success: false, message: 'Unggah foto verifikasi hanya tersedia untuk TUG 3/4, 8, 9, dan 10.' });
    }
    if (!['DRAFT', 'SUBMITTED'].includes(transaction.status)) {
      return res.status(409).json({ success: false, message: 'Foto pemeriksaan hanya dapat ditambahkan sebelum verifikasi.' });
    }

    req.scopedTransaction = transaction;
    return inspectionPhotoUpload(req, res, error => {
      if (error) return next(error);
      return next();
    });
  } catch (error) {
    return next(error);
  }
}, async (req, res) => {
  let uploadedObjectPath;
  try {
    const transaction = req.scopedTransaction;
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'Pilih satu foto untuk diunggah.' });
    }

    const validationError = validateInspectionPhoto(req.file.buffer, req.file.mimetype);
    if (validationError) return res.status(400).json({ success: false, message: validationError });

    uploadedObjectPath = createInspectionPhotoObjectPath(transaction.id, req.file.mimetype);
    const { error: uploadError } = await supabase.storage
      .from(INSPECTION_PHOTO_BUCKET)
      .upload(uploadedObjectPath, req.file.buffer, {
        contentType: req.file.mimetype,
        cacheControl: '3600',
        upsert: false
      });
    if (uploadError) {
      console.error('Inspection photo upload failed:', uploadError.message);
      return res.status(500).json({ success: false, message: 'Foto belum dapat disimpan ke penyimpanan.' });
    }

    const photoReference = createInspectionPhotoReference(uploadedObjectPath);
    const signedUrl = await createInspectionPhotoSignedUrl(photoReference, transaction.id);
    const updateRpc = transaction.status === 'DRAFT'
      ? 'update_draft_transaction'
      : 'update_submitted_transaction';
    if (isTug9V2(transaction) && transaction.tug9_workflow_stage !== 'approval') {
      return res.status(409).json({ success: false, message: 'Draft TUG 9 tidak dapat diubah setelah proses tanda tangan dimulai.' });
    }
    const { error: updateError } = await supabase.rpc(updateRpc, {
      payload: {
        transaction_id: transaction.id,
        actor_id: req.user.id,
        changes: { photo_item_url: photoReference }
      }
    });
    if (updateError) {
      const { error: cleanupError } = await supabase.storage
        .from(INSPECTION_PHOTO_BUCKET)
        .remove([uploadedObjectPath]);
      if (cleanupError) {
        console.error('Inspection photo cleanup failed:', cleanupError.message);
      }
      return sendWorkflowError(res, updateError, 'Foto belum dapat dikaitkan dengan transaksi.');
    }

    return res.json({
      success: true,
      message: 'Foto verifikasi berhasil disimpan.',
      photo: {
        signed_url: signedUrl,
        expires_in: INSPECTION_PHOTO_SIGNED_URL_TTL
      }
    });
  } catch (error) {
    if (uploadedObjectPath) {
      const { error: cleanupError } = await supabase.storage
        .from(INSPECTION_PHOTO_BUCKET)
        .remove([uploadedObjectPath]);
      if (cleanupError) console.error('Inspection photo cleanup failed:', cleanupError.message);
    }
    console.error('Inspection photo processing failed:', error.message);
    return res.status(500).json({ success: false, message: 'Foto verifikasi belum dapat diproses.' });
  }
});

router.get('/:id', async (req, res) => {
  try {
    if (!isUuid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'ID transaksi tidak valid.' });
    }
    const warehouseId = resolveWarehouseScope(req, req.query.warehouse_id, res);
    if (res.headersSent) return;

    let query = supabase
      .from('transactions')
      .select(`${TRANSACTION_LIST_SELECT}, vendor_id, contract_id, request_reference, handed_over_by, known_by_name, known_by_title, sig_verification_url, sig_approval_url, pdf_tug_doc_url, correction_stage, correction_resume_status, notes, submitted_by, transaction_items(id, item_id, item_index, quantity, unit_price, total_price, condition, remarks, item_photo_url, items(item_code, name, unit_of_measure)), transaction_audit_events(id, event_type, reason, created_at, actor:users!actor_id(full_name))`)
      .eq('id', req.params.id);
    const isManagerUnit = req.user?.role === 'manager' && req.user?.manager_unit === true;
    if (!isManagerUnit) query = applyTransactionWarehouseScope(query, warehouseId);

    const { data, error } = await query.maybeSingle();
    if (error) {
      console.error('Transaction detail lookup failed:', error.message);
      return res.status(500).json({ success: false, message: 'Detail transaksi belum dapat dimuat.' });
    }
    if (!data) return res.status(404).json({ success: false, message: 'Transaksi tidak ditemukan.' });
    if (!await managerUnitCanAccessTransaction(req.user, data)) {
      return res.status(404).json({ success: false, message: 'Transaksi tidak ditemukan.' });
    }

    const photoItemSignedUrl = await createInspectionPhotoSignedUrl(data.photo_item_url, data.id);
    const tug9SignableStage = isTug9V2(data) &&
      ['DRAFT', 'NEEDS_CORRECTION'].includes(data.status) &&
      data.tug9_workflow_stage &&
      await canSignTug9Stage(req.user, data, data.tug9_workflow_stage)
      ? data.tug9_workflow_stage
      : isLegacyTug9(data) &&
          ((data.status === 'SUBMITTED' && !data.sig_verification_url) ||
           (data.status === 'NEEDS_CORRECTION' &&
            data.correction_stage === 'verification' &&
            !data.sig_verification_url)) &&
          await canSignTug9Stage(req.user, data, 'verification')
        ? 'verification'
        : null;
    const tug9CanVerify = isLegacyTug9(data) &&
      ['SUBMITTED', 'NEEDS_CORRECTION'].includes(data.status) &&
      await canSignTug9Stage(req.user, data, 'verification');
    const signatureSignedUrls = {};
    for (const [column, responseColumn] of [
      ['sig_inspector_url', 'sig_inspector_signed_url'],
      ['sig_recipient_url', 'sig_recipient_signed_url'],
      ['sig_warehouse_head_url', 'sig_warehouse_head_signed_url'],
      ['sig_verification_url', 'sig_verification_signed_url'],
      ['sig_approval_url', 'sig_approval_signed_url']
    ]) {
      signatureSignedUrls[responseColumn] = await createStorageSignedUrl(
        TRANSACTION_SIGNATURE_BUCKET,
        data[column],
        data.id,
        TRANSACTION_SIGNATURE_SIGNED_URL_TTL
      );
    }
    const pdfSignedUrl = data.status === 'COMPLETED'
      ? await createStorageSignedUrl(
        TRANSACTION_DOCUMENT_BUCKET,
        data.pdf_tug_doc_url,
        data.id,
        TRANSACTION_DOCUMENT_SIGNED_URL_TTL
      )
      : null;
    return res.json({
      success: true,
      transaction: {
        ...data,
        photo_item_signed_url: photoItemSignedUrl,
        tug9_can_sign_stage: tug9SignableStage,
        tug9_can_verify: tug9CanVerify,
        ...signatureSignedUrls,
        pdf_signed_url: pdfSignedUrl
      }
    });
  } catch (error) {
    console.error('Transaction detail lookup failed:', error.message);
    return res.status(500).json({ success: false, message: 'Detail transaksi belum dapat dimuat.' });
  }
});

async function loadScopedTransaction(req, res) {
  if (!isUuid(req.params.id)) {
    res.status(400).json({ success: false, message: 'ID transaksi tidak valid.' });
    return null;
  }
  const warehouseId = resolveWarehouseScope(req, req.query.warehouse_id, res);
  if (res.headersSent) return null;

  let query = supabase
    .from('transactions')
    .select('id, doc_number, doc_type, status, correction_stage, correction_resume_status, source_warehouse_id, target_warehouse_id, target_unit_id, work_name, recipient_name, inspector_name, photo_item_url, pdf_tug_doc_url, sig_inspector_url, sig_recipient_url, sig_warehouse_head_url, sig_verification_url, sig_approval_url, tug9_workflow_version, tug9_workflow_stage')
    .eq('id', req.params.id);
  const isManagerUnit = req.user?.role === 'manager' && req.user?.manager_unit === true;
  if (!isManagerUnit) query = applyTransactionWarehouseScope(query, warehouseId);
  const { data, error } = await query.maybeSingle();
  if (error) {
    console.error('Transaction access check failed:', error.message);
    res.status(500).json({ success: false, message: 'Transaksi belum dapat diperiksa.' });
    return null;
  }
  if (!data) {
    res.status(404).json({ success: false, message: 'Transaksi tidak ditemukan.' });
    return null;
  }
  if (!await managerUnitCanAccessTransaction(req.user, data)) {
    res.status(404).json({ success: false, message: 'Transaksi tidak ditemukan.' });
    return null;
  }
  return data;
}

async function updateSubmittedTransaction(req, res) {
  try {
    const transaction = await loadScopedTransaction(req, res);
    if (!transaction) return;
    if (!TRANSACTION_DOC_TYPES.has(transaction.doc_type)) {
      return res.status(400).json({ success: false, message: 'Jenis dokumen ini tidak mendukung perubahan.' });
    }
    if (STAGED_PUBLICATION_DOC_TYPES.has(transaction.doc_type) && req.user?.role !== 'pic_gudang') {
      return res.status(403).json({ success: false, message: 'Hanya PIC Gudang yang dapat mengubah draft workflow TUG ini.' });
    }
    if (!['DRAFT', 'SUBMITTED'].includes(transaction.status)) {
      return res.status(409).json({ success: false, message: 'Transaksi hanya dapat diedit sebelum verifikasi.' });
    }

    const changes = req.body?.changes || req.body;
    const validationError = validateTransactionChanges(changes);
    if (validationError) return res.status(400).json({ success: false, message: validationError });

    const updateRpc = transaction.status === 'DRAFT'
      ? 'update_draft_transaction'
      : 'update_submitted_transaction';
    const { data, error } = await supabase.rpc(updateRpc, {
      payload: {
        transaction_id: transaction.id,
        actor_id: req.user.id,
        changes
      }
    });
    if (error) return sendWorkflowError(res, error, 'Perubahan transaksi belum dapat disimpan.');

    return res.json({
      success: true,
      message: transaction.doc_number
        ? `Dokumen ${transaction.doc_number} berhasil diperbarui.`
        : 'Draft transaksi berhasil diperbarui.',
      transaction: Array.isArray(data) ? data[0] : data
    });
  } catch (error) {
    console.error('Transaction update failed:', error.message);
    return res.status(500).json({ success: false, message: 'Perubahan transaksi belum dapat disimpan.' });
  }
}

router.patch('/:id', updateSubmittedTransaction);
router.put('/:id', updateSubmittedTransaction);

async function cancelSubmittedTransaction(req, res) {
  try {
    const transaction = await loadScopedTransaction(req, res);
    if (!transaction) return;
    if (STAGED_PUBLICATION_DOC_TYPES.has(transaction.doc_type) && req.user?.role !== 'pic_gudang') {
      return res.status(403).json({ success: false, message: 'Hanya PIC Gudang yang dapat membatalkan draft workflow TUG ini.' });
    }
    if (!['DRAFT', 'SUBMITTED'].includes(transaction.status)) {
      return res.status(409).json({ success: false, message: 'Transaksi hanya dapat dibatalkan sebelum verifikasi.' });
    }
    if (isTug9V2(transaction) && transaction.tug9_workflow_stage !== 'approval') {
      return res.status(409).json({ success: false, message: 'Draft TUG 9 tidak dapat dibatalkan setelah proses tanda tangan dimulai.' });
    }

    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    if (reason.length < 3 || reason.length > 1000) {
      return res.status(400).json({ success: false, message: 'Alasan pembatalan wajib diisi (3–1000 karakter).' });
    }

    const cancelRpc = transaction.status === 'DRAFT'
      ? 'cancel_draft_transaction'
      : 'cancel_submitted_transaction';
    const { data, error } = await supabase.rpc(cancelRpc, {
      payload: {
        transaction_id: transaction.id,
        actor_id: req.user.id,
        reason
      }
    });
    if (error) return sendWorkflowError(res, error, 'Transaksi belum dapat dibatalkan.');

    return res.json({
      success: true,
      message: `Dokumen ${transaction.doc_number} berhasil dibatalkan.`,
      transaction: Array.isArray(data) ? data[0] : data
    });
  } catch (error) {
    console.error('Transaction cancellation failed:', error.message);
    return res.status(500).json({ success: false, message: 'Transaksi belum dapat dibatalkan.' });
  }
}

router.post('/:id/cancel', cancelSubmittedTransaction);
router.delete('/:id', cancelSubmittedTransaction);

// 2. POST: /api/transactions/create (Universal Endpoint Pembuatan TUG)
router.post('/create', async (req, res) => {
  try {
    const body = req.body;
    const allowedDocTypes = new Set([
      'TUG3_4_PENERIMAAN',
      'TUG5_PERMINTAAN',
      'TUG8_MUTASI_KELUAR',
      'TUG81_MUTASI_MASUK',
      'TUG9_PEMAKAIAN',
      'TUG10_RETURN'
    ]);
    const { doc_type, items } = body;

    if (!allowedDocTypes.has(doc_type) || !Array.isArray(items) || items.length === 0 || items.length > 100) {
      return res.status(400).json({ success: false, message: 'doc_type dan daftar items (minimal 1 item) wajib diisi' });
    }
    if (STAGED_PUBLICATION_DOC_TYPES.has(doc_type) && req.user?.role !== 'pic_gudang') {
      return res.status(403).json({ success: false, message: 'Hanya PIC Gudang yang dapat membuat draft workflow TUG ini.' });
    }

    const itemValidationError = validateTransactionItems(items);
    if (itemValidationError) {
      return res.status(400).json({ success: false, message: itemValidationError });
    }

    const isGlobal = isGlobalRole(req.user);
    const assignedWarehouseId = req.user.warehouse_id;
    let sourceWarehouseId = body.source_warehouse_id || null;
    let targetWarehouseId = body.target_warehouse_id || null;

    if (!isGlobal) {
      if (!assignedWarehouseId) {
        return res.status(403).json({ success: false, message: 'Akun ini belum terhubung ke gudang.' });
      }

      if (doc_type === 'TUG3_4_PENERIMAAN' || doc_type === 'TUG10_RETURN' || doc_type === 'TUG81_MUTASI_MASUK') {
        if (targetWarehouseId && targetWarehouseId !== assignedWarehouseId) {
          return res.status(403).json({ success: false, message: 'Gudang tujuan tidak sesuai dengan penugasan akun.' });
        }
        targetWarehouseId = assignedWarehouseId;
      } else {
        if (sourceWarehouseId && sourceWarehouseId !== assignedWarehouseId) {
          return res.status(403).json({ success: false, message: 'Gudang asal tidak sesuai dengan penugasan akun.' });
        }
        sourceWarehouseId = assignedWarehouseId;
        if (doc_type === 'TUG5_PERMINTAAN') targetWarehouseId = assignedWarehouseId;
      }
    }

    const rpcName = STAGED_PUBLICATION_DOC_TYPES.has(doc_type)
      ? 'create_transaction_draft_with_items'
      : 'create_transaction_with_items';
    const { data, error } = await supabase.rpc(rpcName, {
      payload: {
        doc_type,
        transaction_date: body.transaction_date || new Date().toISOString().split('T')[0],
        source_warehouse_id: sourceWarehouseId,
        target_warehouse_id: targetWarehouseId,
        target_unit_id: body.target_unit_id || null,
        vendor_id: body.vendor_id || null,
        contract_id: body.contract_id || null,
        request_reference: body.request_reference || null,
        work_name: body.work_name || null,
        function_name: body.function_name || null,
        submitted_by: req.user.id,
        handed_over_by: body.handed_over_by || null,
        recipient_name: body.recipient_name || null,
        inspector_name: body.inspector_name || null,
        photo_delivery_order_url: body.photo_delivery_order_url || null,
        photo_item_url: STAGED_PUBLICATION_DOC_TYPES.has(doc_type)
          ? null
          : body.photo_item_url || null,
        sig_inspector_url: body.sig_inspector_url || null,
        sig_recipient_url: body.sig_recipient_url || null,
        items: items.map(item => ({
          item_id: item.item_id,
          quantity: Number(item.quantity),
          unit_price: Number(item.unit_price || 0),
          condition: item.condition || 'BAIK',
          remarks: item.remarks || null,
          item_photo_url: item.item_photo_url || null
        }))
      }
    });

    if (error) {
      console.error('Transaction creation failed:', error.message);
      return res.status(500).json({ success: false, message: 'Transaksi belum dapat disimpan.' });
    }

    const tx = Array.isArray(data) ? data[0] : data;
    if (!tx?.id) {
      console.error('Transaction RPC returned no transaction record.');
      return res.status(500).json({ success: false, message: 'Transaksi belum dapat disimpan.' });
    }

    return res.status(201).json({
      success: true,
      message: tx.status === 'DRAFT'
        ? 'Draft transaksi berhasil disimpan. Dokumen belum terbit.'
        : `Dokumen ${tx.doc_number} berhasil dibuat`,
      transaction: {
        id: tx.id,
        doc_number: tx.doc_number || null,
        doc_type: tx.doc_type,
        status: tx.status,
        created_at: tx.created_at
      }
    });
  } catch (error) {
    console.error('Transaction creation failed:', error.message);
    return res.status(500).json({ success: false, message: 'Transaksi belum dapat disimpan.' });
  }
});

// 3. POST: /api/transactions/approval (Manager Menyetujui atau Menolak Dokumen)
router.post('/approval', requireRoles('admin', 'manager'), async (req, res) => {
  try {
    const { transaction_id, action, notes } = req.body;

    if (!transaction_id || !['APPROVE', 'REJECT'].includes(action)) {
      return res.status(400).json({ success: false, message: 'transaction_id dan action APPROVE/REJECT wajib diisi.' });
    }

    const stagedTransaction = await loadScopedTransaction({
      ...req,
      params: { id: transaction_id },
      query: { warehouse_id: req.body?.warehouse_id }
    }, res);
    if (!stagedTransaction) return;
    if (STAGED_PUBLICATION_DOC_TYPES.has(stagedTransaction.doc_type)) {
      return res.status(409).json({
        success: false,
        message: 'Transaksi ini harus mengikuti tahap verifikasi dan tanda tangan sebelum approval.'
      });
    }

    const newStatus = action === 'REJECT' ? 'REJECTED' : 'APPROVED';
    const approverName = req.user.full_name || req.user.username;

    const { data: updated, error } = await supabase
      .from('transactions')
      .update({
        status: newStatus,
        known_by_name: approverName,
        notes: notes || (newStatus === 'APPROVED' ? 'Disetujui oleh Manager' : 'Ditolak'),
        updated_at: new Date().toISOString()
      })
      .eq('id', transaction_id)
      .eq('status', 'SUBMITTED')
      .select('id, doc_number, status, known_by_name')
      .maybeSingle();

    if (error) {
      console.error('Transaction approval failed:', error.message);
      return res.status(500).json({ success: false, message: 'Status transaksi belum dapat diperbarui.' });
    }
    if (!updated) {
      return res.status(404).json({ success: false, message: 'Transaksi tidak ditemukan atau sudah diproses.' });
    }

    return res.json({
      success: true,
      message: `Dokumen ${updated.doc_number} berhasil diperbarui menjadi ${newStatus}. Stok otomatis disinkronkan.`,
      transaction: updated
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
