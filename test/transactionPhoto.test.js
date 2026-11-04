const assert = require('node:assert/strict');
const test = require('node:test');
const {
  INSPECTION_PHOTO_MAX_SIZE,
  INSPECTION_PHOTO_DOC_TYPES,
  INSPECTION_PHOTO_ROLES,
  createInspectionPhotoObjectPath,
  createInspectionPhotoReference,
  getInspectionPhotoObjectPath,
  validateInspectionPhoto
} = require('../lib/transactionPhoto');

const transactionId = '128e3424-cd56-4d81-90ec-08843ee22d6f';

test('inspection photo references are transaction-scoped and extension comes from MIME', () => {
  const objectPath = createInspectionPhotoObjectPath(transactionId, 'image/jpeg');
  assert.match(objectPath, new RegExp(`^${transactionId}/[0-9a-f-]+\\.jpg$`));
  assert.equal(
    getInspectionPhotoObjectPath(createInspectionPhotoReference(objectPath), transactionId),
    objectPath
  );
  assert.equal(getInspectionPhotoObjectPath('https://public.example/photo.jpg', transactionId), null);
});

test('inspection photo references cannot be used across transactions or with traversal paths', () => {
  const objectPath = createInspectionPhotoObjectPath(transactionId, 'image/png');
  const reference = createInspectionPhotoReference(objectPath);
  assert.throws(() => getInspectionPhotoObjectPath(reference, '228e3424-cd56-4d81-90ec-08843ee22d6f'));
  assert.throws(() => getInspectionPhotoObjectPath('storage://transaction-inspection/id/../private.png', 'id'));
});

test('inspection photo validation checks MIME, file signature, empty files, and maximum size', () => {
  const jpegHeader = Buffer.from([0xff, 0xd8, 0xff, 0x00]);
  assert.equal(validateInspectionPhoto(jpegHeader, 'image/jpeg'), null);
  assert.match(validateInspectionPhoto(jpegHeader, 'image/png'), /format foto/);
  assert.match(validateInspectionPhoto(Buffer.alloc(0), 'image/jpeg'), /kosong/);
  assert.match(validateInspectionPhoto(Buffer.alloc(INSPECTION_PHOTO_MAX_SIZE + 1), 'image/jpeg'), /10 MB/);
  assert.match(validateInspectionPhoto(jpegHeader, 'application/pdf'), /JPEG, PNG, atau WebP/);
});

test('inspection photo upload is limited to inspectors', () => {
  assert.equal(INSPECTION_PHOTO_ROLES.has('pemeriksa'), true);
  assert.equal(INSPECTION_PHOTO_ROLES.has('admin'), false);
  assert.equal(INSPECTION_PHOTO_ROLES.has('manager'), false);
  assert.equal(INSPECTION_PHOTO_ROLES.has('lapangan'), false);
  assert.equal(INSPECTION_PHOTO_ROLES.has('pic_gudang'), false);
});

test('inspection photo upload only supports the four requested TUG document types', () => {
  for (const docType of [
    'TUG3_4_PENERIMAAN',
    'TUG8_MUTASI_KELUAR',
    'TUG9_PEMAKAIAN',
    'TUG10_RETURN'
  ]) {
    assert.equal(INSPECTION_PHOTO_DOC_TYPES.has(docType), true);
  }
  assert.equal(INSPECTION_PHOTO_DOC_TYPES.has('TUG5_PERMINTAAN'), false);
  assert.equal(INSPECTION_PHOTO_DOC_TYPES.has('TUG81_MUTASI_MASUK'), false);
});
