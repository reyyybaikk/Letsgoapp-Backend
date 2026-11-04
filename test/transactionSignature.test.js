const test = require('node:test');
const assert = require('node:assert/strict');
const {
  TRANSACTION_SIGNATURE_STAGES,
  createTransactionSignatureObjectPath,
  createTransactionSignatureReference,
  getTransactionSignatureObjectPath,
  validateTransactionSignature
} = require('../lib/transactionSignature');

const transactionId = 'c0a80123-4567-489a-8abc-1234567890ab';
const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

test('transaction signature accepts only valid JPEG and PNG content', () => {
  assert.equal(validateTransactionSignature(pngHeader, 'image/png'), null);
  assert.match(validateTransactionSignature(pngHeader, 'image/jpeg'), /Isi file/);
  assert.match(validateTransactionSignature(pngHeader, 'image/webp'), /JPEG atau PNG/);
  assert.match(validateTransactionSignature(Buffer.alloc(0), 'image/png'), /kosong/);
});

test('transaction signature storage paths are scoped to a valid transaction stage', () => {
  assert.equal(TRANSACTION_SIGNATURE_STAGES.has('approval'), true);
  assert.equal(TRANSACTION_SIGNATURE_STAGES.has('warehouse_head'), true);
  const objectPath = createTransactionSignatureObjectPath(transactionId, 'warehouse_head', 'image/png');
  assert.match(objectPath, new RegExp(`^${transactionId}/warehouse_head-[0-9a-f-]+\\.png$`));
  assert.equal(
    getTransactionSignatureObjectPath(createTransactionSignatureReference(objectPath), transactionId),
    objectPath
  );
  assert.throws(() => createTransactionSignatureObjectPath(transactionId, 'manager', 'image/png'));
  assert.throws(() => getTransactionSignatureObjectPath(
    createTransactionSignatureReference(`${transactionId}/../another.png`),
    transactionId
  ));
});
