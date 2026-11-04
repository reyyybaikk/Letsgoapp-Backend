const TRANSACTION_DOC_TYPES = new Set([
  'TUG3_4_PENERIMAAN',
  'TUG5_PERMINTAAN',
  'TUG8_MUTASI_KELUAR',
  'TUG81_MUTASI_MASUK',
  'TUG9_PEMAKAIAN',
  'TUG10_RETURN'
]);

const TRANSACTION_STATUSES = new Set([
  'DRAFT',
  'SUBMITTED',
  'VERIFIED',
  'APPROVED',
  'NEEDS_CORRECTION',
  'REJECTED',
  'COMPLETED',
  'CANCELLED'
]);

const ITEM_CONDITIONS = new Set(['BAIK', 'RUSAK_RINGAN', 'RUSAK_BERAT', 'AFKIR']);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const EDITABLE_TRANSACTION_FIELDS = new Set([
  'transaction_date',
  'target_unit_id',
  'vendor_id',
  'contract_id',
  'request_reference',
  'work_name',
  'function_name',
  'handed_over_by',
  'recipient_name',
  'inspector_name',
  'photo_delivery_order_url',
  'notes'
]);

function validateTransactionItems(items) {
  if (!Array.isArray(items) || items.length === 0 || items.length > 100) {
    return 'Daftar items harus berisi 1 sampai 100 barang.';
  }

  for (const item of items) {
    if (!item || typeof item !== 'object' || !UUID_PATTERN.test(String(item.item_id || ''))) {
      return 'Setiap item harus memiliki item_id yang valid.';
    }

    const quantity = Number(item.quantity);
    const unitPrice = Number(item.unit_price ?? 0);
    if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 9999999999.99) {
      return 'Kuantitas item tidak valid.';
    }
    if (!Number.isFinite(unitPrice) || unitPrice < 0 || unitPrice > 9999999999999.99) {
      return 'Harga satuan item tidak valid.';
    }
    if (item.condition && !ITEM_CONDITIONS.has(item.condition)) {
      return 'Kondisi item tidak valid.';
    }
    for (const field of ['remarks', 'item_photo_url']) {
      if (item[field] != null && typeof item[field] !== 'string') {
        return `Field ${field} harus berupa teks.`;
      }
    }
  }

  return null;
}

function validateTransactionChanges(changes) {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) {
    return 'Perubahan transaksi harus berupa objek.';
  }

  const keys = Object.keys(changes);
  if (keys.length === 0) return 'Tidak ada perubahan yang dikirim.';

  const invalidField = keys.find(key => key !== 'items' && !EDITABLE_TRANSACTION_FIELDS.has(key));
  if (invalidField) return `Field ${invalidField} tidak dapat diubah.`;

  if (Object.hasOwn(changes, 'transaction_date')) {
    const date = changes.transaction_date;
    const parsedDate = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)
      ? new Date(`${date}T00:00:00Z`)
      : null;
    if (!parsedDate || Number.isNaN(parsedDate.getTime()) ||
        parsedDate.toISOString().slice(0, 10) !== date) {
      return 'Tanggal transaksi tidak valid.';
    }
  }

  for (const field of ['target_unit_id', 'vendor_id', 'contract_id']) {
    if (Object.hasOwn(changes, field) && changes[field] != null &&
        !UUID_PATTERN.test(String(changes[field]))) {
      return `Field ${field} tidak valid.`;
    }
  }

  const textLimits = {
    request_reference: 150,
    work_name: 255,
    function_name: 100,
    handed_over_by: 255,
    recipient_name: 255,
    inspector_name: 255
  };
  for (const [field, maxLength] of Object.entries(textLimits)) {
    if (Object.hasOwn(changes, field) && changes[field] != null &&
        (typeof changes[field] !== 'string' || changes[field].length > maxLength)) {
      return `Field ${field} tidak valid.`;
    }
  }

  for (const field of ['photo_delivery_order_url', 'notes']) {
    if (Object.hasOwn(changes, field) && changes[field] != null &&
        typeof changes[field] !== 'string') {
      return `Field ${field} harus berupa teks.`;
    }
  }

  if (Object.hasOwn(changes, 'items')) {
    const itemError = validateTransactionItems(changes.items);
    if (itemError) return itemError;
  }

  return null;
}

function sanitizeSearchTerm(value) {
  return String(value ?? '')
    .trim()
    .replace(/[,%()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
}

module.exports = {
  TRANSACTION_DOC_TYPES,
  TRANSACTION_STATUSES,
  EDITABLE_TRANSACTION_FIELDS,
  sanitizeSearchTerm,
  validateTransactionChanges,
  validateTransactionItems
};
