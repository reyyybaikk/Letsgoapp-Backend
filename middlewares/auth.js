const jwt = require('jsonwebtoken');

module.exports = function authMiddleware(req, res, next) {
  const authHeader = req.headers['authorization'];
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ success: false, message: 'Akses ditolak. Token tidak disediakan.' });
  }

  const token = authHeader.split(' ')[1];
  try {
    const secret = process.env.JWT_SECRET;
    if (!secret) {
      return res.status(500).json({ success: false, message: 'Autentikasi server belum dikonfigurasi.' });
    }

    const decoded = jwt.verify(token, secret);
    if (!decoded.id || !decoded.role) {
      return res.status(401).json({ success: false, message: 'Token tidak valid atau kedaluwarsa.' });
    }
    if (decoded.must_change_password && req.path !== '/change-password') {
      return res.status(403).json({
        success: false,
        message: 'Ganti kata sandi sementara terlebih dahulu.',
        code: 'PASSWORD_CHANGE_REQUIRED'
      });
    }

    req.user = decoded;
    return next();
  } catch (err) {
    return res.status(401).json({ success: false, message: 'Token tidak valid atau kedaluwarsa.' });
  }
};
