const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '.env') });

const express = require('express');
const cors = require('cors');
const authMiddleware = require('./middlewares/auth');
const createRequestLogger = require('./middlewares/requestLogger');

const authRoutes = require('./routes/auth');
const itemsRoutes = require('./routes/items');
const inventoriesRoutes = require('./routes/inventories');
const transactionsRoutes = require('./routes/transactions');
const opnameRoutes = require('./routes/opname');
const uploadRoutes = require('./routes/upload');
const masterRoutes = require('./routes/master');

const app = express();
const PORT = process.env.PORT || 5000;
app.disable('x-powered-by');

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  throw new Error('JWT_SECRET must be configured and contain at least 32 characters.');
}

// Middlewares
const allowedOrigins = (process.env.CORS_ORIGINS || '')
  .split(',')
  .map(origin => origin.trim())
  .filter(Boolean);
app.use(cors({
  origin: allowedOrigins.length > 0 ? allowedOrigins : false
}));
app.use(createRequestLogger());
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// Health Check Root
app.get('/', (req, res) => {
  res.json({
    status: 'ONLINE',
    app: 'Lets Go Monitoring REST API (PT PLN UPKAL 2)',
    version: '1.0.0',
    time: new Date().toISOString()
  });
});

// Registrasi API Routes
app.use('/api/auth', authRoutes);
app.use('/api', authMiddleware);
app.use('/api/items', itemsRoutes);
app.use('/api/inventories', inventoriesRoutes);
app.use('/api/transactions', transactionsRoutes);
app.use('/api/opname', opnameRoutes);
app.use('/api/upload', uploadRoutes);
app.use('/api/master', masterRoutes);

// 404 Handler
app.use((req, res) => {
  res.status(404).json({ success: false, message: `Endpoint ${req.method} ${req.url} tidak ditemukan.` });
});

// Error Handler
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  console.error('Server Error:', err.message);
  const isUploadError = err.name === 'MulterError' ||
    err.message === 'Jenis file tidak diizinkan.' ||
    err.message === 'Foto harus berupa JPEG, PNG, atau WebP.' ||
    err.message === 'Tanda tangan harus berupa JPEG atau PNG.';
  res.status(isUploadError ? 400 : 500).json({
    success: false,
    message: isUploadError ? err.message : 'Terjadi kesalahan pada server.'
  });
});

// Start Server
app.listen(PORT, () => {
  console.log(`=======================================================`);
  console.log(`🚀 LETS GO REST API SERVER AKTIF DI PORT: ${PORT}`);
  console.log(`📡 URL: http://localhost:${PORT}`);
  console.log(`⚡ Siap melayani request Android Kotlin & Postman`);
  console.log(`=======================================================`);
});
