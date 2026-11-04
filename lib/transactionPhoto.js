const crypto = require('node:crypto');

const INSPECTION_PHOTO_BUCKET = 'transaction-inspection';
const INSPECTION_PHOTO_REFERENCE_PREFIX = `storage://${INSPECTION_PHOTO_BUCKET}/`;
const INSPECTION_PHOTO_MAX_SIZE = 10 * 1024 * 1024;
const INSPECTION_PHOTO_SIGNED_URL_TTL = 5 * 60;
const INSPECTION_PHOTO_MIME_TYPES = new Map([
  ['image/jpeg', { extension: 'jpg', signature: buffer => buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff }],
  ['image/png', { extension: 'png', signature: buffer => buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) }],
  ['image/webp', {
    extension: 'webp',
    signature: buffer => buffer.length >= 12 &&
      buffer.toString('ascii', 0, 4) === 'RIFF' &&
      buffer.toString('ascii', 8, 12) === 'WEBP'
  }]
]);
const INSPECTION_PHOTO_ROLES = new Set(['pemeriksa']);
const INSPECTION_PHOTO_DOC_TYPES = new Set([
  'TUG3_4_PENERIMAAN',
  'TUG8_MUTASI_KELUAR',
  'TUG9_PEMAKAIAN',
  'TUG10_RETURN'
]);

function createInspectionPhotoObjectPath(transactionId, mimeType) {
  const fileType = INSPECTION_PHOTO_MIME_TYPES.get(mimeType);
  if (!fileType) throw new Error('Unsupported inspection photo MIME type.');
  return `${transactionId}/${crypto.randomUUID()}.${fileType.extension}`;
}

function validateInspectionPhoto(buffer, mimeType) {
  const fileType = INSPECTION_PHOTO_MIME_TYPES.get(mimeType);
  if (!fileType) return 'Foto harus berupa JPEG, PNG, atau WebP.';
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return 'File foto kosong atau tidak valid.';
  if (buffer.length > INSPECTION_PHOTO_MAX_SIZE) return 'Ukuran foto maksimal 10 MB.';
  if (!fileType.signature(buffer)) return 'Isi file tidak sesuai dengan format foto yang dipilih.';
  return null;
}

function getInspectionPhotoObjectPath(reference, transactionId) {
  if (typeof reference !== 'string' || !reference.startsWith(INSPECTION_PHOTO_REFERENCE_PREFIX)) {
    return null;
  }
  const objectPath = reference.slice(INSPECTION_PHOTO_REFERENCE_PREFIX.length);
  if (!objectPath.startsWith(`${transactionId}/`) || objectPath.includes('..')) {
    throw new Error('Inspection photo reference does not match its transaction.');
  }
  return objectPath;
}

function createInspectionPhotoReference(objectPath) {
  return `${INSPECTION_PHOTO_REFERENCE_PREFIX}${objectPath}`;
}

module.exports = {
  INSPECTION_PHOTO_BUCKET,
  INSPECTION_PHOTO_DOC_TYPES,
  INSPECTION_PHOTO_MAX_SIZE,
  INSPECTION_PHOTO_ROLES,
  INSPECTION_PHOTO_SIGNED_URL_TTL,
  createInspectionPhotoObjectPath,
  createInspectionPhotoReference,
  getInspectionPhotoObjectPath,
  validateInspectionPhoto
};
