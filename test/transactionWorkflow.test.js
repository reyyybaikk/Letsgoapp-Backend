const test = require('node:test');
const assert = require('node:assert/strict');
const {
  TRANSACTION_DOC_TYPES,
  TRANSACTION_STATUSES,
  sanitizeSearchTerm,
  validateTransactionChanges,
  validateTransactionItems
} = require('../lib/transactionWorkflow');

const itemId = 'c0a80123-4567-489a-8abc-1234567890ab';

test('transaction workflow recognizes every supported document and status', () => {
  for (const type of [
    'TUG3_4_PENERIMAAN',
    'TUG5_PERMINTAAN',
    'TUG8_MUTASI_KELUAR',
    'TUG81_MUTASI_MASUK',
    'TUG9_PEMAKAIAN',
    'TUG10_RETURN'
  ]) {
    assert.equal(TRANSACTION_DOC_TYPES.has(type), true);
  }
  assert.equal(TRANSACTION_STATUSES.has('CANCELLED'), true);
  assert.equal(TRANSACTION_STATUSES.has('NEEDS_CORRECTION'), true);
  assert.equal(TRANSACTION_DOC_TYPES.has('TUG4'), false);
});

test('transaction item validation accepts valid details and rejects invalid quantities', () => {
  assert.equal(validateTransactionItems([{
    item_id: itemId,
    quantity: 2,
    unit_price: 1500,
    condition: 'BAIK'
  }]), null);
  assert.match(validateTransactionItems([]), /1 sampai 100/);
  assert.match(validateTransactionItems([{
    item_id: itemId,
    quantity: 0
  }]), /Kuantitas/);
  assert.match(validateTransactionItems([{
    item_id: 'not-a-uuid',
    quantity: 1
  }]), /item_id/);
});

test('transaction edits reject immutable fields and validate metadata and items', () => {
  assert.equal(validateTransactionChanges({ recipient_name: 'Penerima' }), null);
  assert.equal(validateTransactionChanges({
    items: [{ item_id: itemId, quantity: 1 }]
  }), null);
  assert.match(validateTransactionChanges({ status: 'APPROVED' }), /tidak dapat diubah/);
  assert.match(validateTransactionChanges({ sig_approval_url: 'https://example.test/signature.png' }), /tidak dapat diubah/);
  assert.match(validateTransactionChanges({ pdf_tug_doc_url: 'https://example.test/form.pdf' }), /tidak dapat diubah/);
  assert.match(validateTransactionChanges({ photo_item_url: 'https://example.test/photo.png' }), /tidak dapat diubah/);
  assert.match(validateTransactionChanges({ transaction_date: '2026-02-31' }), /Tanggal/);
  assert.match(validateTransactionChanges({ items: [] }), /items/);
  assert.match(validateTransactionChanges({}), /Tidak ada perubahan/);
});

test('transaction search removes PostgREST filter syntax and caps input length', () => {
  assert.equal(sanitizeSearchTerm('  TUG9%,(1)  '), 'TUG9 1');
  assert.equal(sanitizeSearchTerm('a'.repeat(150)).length, 100);
});
