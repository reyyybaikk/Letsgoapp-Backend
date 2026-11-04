const crypto = require('node:crypto');

const TRANSACTION_SIGNATURE_BUCKET = 'transaction-signatures';
const TRANSACTION_SIGNATURE_REFERENCE_PREFIX = `storage://${TRANSACTION_SIGNATURE_BUCKET}/`;
const TRANSACTION_SIGNATURE_MAX_SIZE = 5 * 1024 * 1024;
const TRANSACTION_SIGNATURE_SIGNED_URL_TTL = 5 * 60;
const TRANSACTION_SIGNATURE_MIME_TYPES = new Map([
  ['image/jpeg', {
    extension: 'jpg',
    signature: buffer => buffer.length >= 3 &&
      buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff
  }],
  ['image/png', {
    extension: 'png',
    signature: buffer => buffer.length >= 8 &&
      buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  }]
]);
const TRANSACTION_SIGNATURE_STAGES = new Set([
  'inspector',
  'recipient',
  'warehouse_head',
  'verification',
  'approval'
]);

function createTransactionSignatureObjectPath(transactionId, stage, mimeType) {
  const fileType = TRANSACTION_SIGNATURE_MIME_TYPES.get(mimeType);
  if (!fileType) throw new Error('Unsupported transaction signature MIME type.');
  if (!TRANSACTION_SIGNATURE_STAGES.has(stage)) throw new Error('Unsupported transaction signature stage.');
  return `${transactionId}/${stage}-${crypto.randomUUID()}.${fileType.extension}`;
}

function validateTransactionSignature(buffer, mimeType) {
  const fileType = TRANSACTION_SIGNATURE_MIME_TYPES.get(mimeType);
  if (!fileType) return 'Tanda tangan harus berupa JPEG atau PNG.';
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return 'File tanda tangan kosong atau tidak valid.';
  if (buffer.length > TRANSACTION_SIGNATURE_MAX_SIZE) return 'Ukuran tanda tangan maksimal 5 MB.';
  if (!fileType.signature(buffer)) return 'Isi file tidak sesuai dengan format tanda tangan yang dipilih.';
  return null;
}

function createTransactionSignatureReference(objectPath) {
  return `${TRANSACTION_SIGNATURE_REFERENCE_PREFIX}${objectPath}`;
}

function getTransactionSignatureObjectPath(reference, transactionId) {
  if (typeof reference !== 'string' ||
      !reference.startsWith(TRANSACTION_SIGNATURE_REFERENCE_PREFIX)) {
    return null;
  }
  const objectPath = reference.slice(TRANSACTION_SIGNATURE_REFERENCE_PREFIX.length);
  if (!objectPath.startsWith(`${transactionId}/`) || objectPath.includes('..')) {
    throw new Error('Transaction signature reference does not match its transaction.');
  }
  return objectPath;
}

module.exports = {
  TRANSACTION_SIGNATURE_BUCKET,
  TRANSACTION_SIGNATURE_MAX_SIZE,
  TRANSACTION_SIGNATURE_SIGNED_URL_TTL,
  TRANSACTION_SIGNATURE_STAGES,
  createTransactionSignatureObjectPath,
  createTransactionSignatureReference,
  getTransactionSignatureObjectPath,
  validateTransactionSignature
};
