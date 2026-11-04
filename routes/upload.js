const express = require('express');
const router = express.Router();
const multer = require('multer');
const crypto = require('crypto');
const supabase = require('../config/supabase');

const allowedBuckets = new Set(['delivery-orders', 'item-evidence', 'documents-tug']);
const allowedMimeTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, callback) => {
    if (!allowedMimeTypes.has(file.mimetype)) {
      return callback(new Error('Jenis file tidak diizinkan.'));
    }
    return callback(null, true);
  }
});

// POST: /api/upload (Upload gambar/PDF ke bucket Supabase: delivery-orders, item-evidence, documents-tug)
router.post('/', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'Tidak ada file yang diunggah' });
    }

    const bucketName = req.body.bucket || 'item-evidence';
    if (!allowedBuckets.has(bucketName)) {
      return res.status(400).json({ success: false, message: 'Bucket tujuan tidak valid.' });
    }

    const originalName = req.file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
    const fileName = `${crypto.randomUUID()}_${originalName}`;

    const { data, error } = await supabase.storage
      .from(bucketName)
      .upload(fileName, req.file.buffer, {
        contentType: req.file.mimetype,
        upsert: true
      });

    if (error) {
      return res.status(500).json({ success: false, message: error.message });
    }

    const { data: pub } = supabase.storage.from(bucketName).getPublicUrl(fileName);

    return res.json({
      success: true,
      message: 'File berhasil diunggah ke Supabase Storage',
      file_path: data.path,
      bucket: bucketName,
      public_url: pub.publicUrl
    });
  } catch (err) {
    console.error('File upload failed:', err.message);
    return res.status(500).json({ success: false, message: 'File belum dapat diunggah.' });
  }
});

module.exports = router;
