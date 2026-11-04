const express = require('express');
const jwt = require('jsonwebtoken');
const crypto = require('node:crypto');
const supabase = require('../config/supabase');
const authMiddleware = require('../middlewares/auth');
const { isGlobalRole, requireRoles } = require('../middlewares/access');
const { hashPassword, verifyPassword } = require('../lib/password');
const {
  createTemporaryPassword,
  createUniqueUsername,
  roleForOfficerPosition
} = require('../lib/officerAccountProvisioning');

const router = express.Router();

router.post('/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password) {
      return res.status(400).json({ success: false, message: 'Username dan password wajib diisi.' });
    }

    const { data: user, error } = await supabase
      .from('users')
      .select('id, username, password_hash, full_name, primary_warehouse_id, is_active, must_change_password, roles(role_key, name), warehouses(id, code, name)')
      .eq('username', username.trim())
      .eq('is_active', true)
      .maybeSingle();

    if (error) {
      console.error('Login user lookup failed:', error.message);
      return res.status(500).json({ success: false, message: 'Login belum dapat diproses.' });
    }

    if (!user || !user.roles?.role_key || !user.password_hash) {
      return res.status(401).json({ success: false, message: 'Username atau kata sandi salah.' });
    }

    const allowLegacyPlaintext = process.env.ALLOW_LEGACY_PLAINTEXT_PASSWORDS === 'true';
    const passwordResult = await verifyPassword(password, user.password_hash, allowLegacyPlaintext);
    if (!passwordResult.valid) {
      return res.status(401).json({ success: false, message: 'Username atau kata sandi salah.' });
    }

    if (passwordResult.legacy) {
      const passwordHash = await hashPassword(password);
      const { error: upgradeError } = await supabase
        .from('users')
        .update({ password_hash: passwordHash })
        .eq('id', user.id);
      if (upgradeError) {
        console.error('Password hash upgrade failed:', upgradeError.message);
        return res.status(500).json({ success: false, message: 'Akun belum dapat diamankan. Hubungi administrator.' });
      }
    }

    const role = user.roles.role_key;
    let managerUnit = false;
    if (role === 'manager') {
      const { data: officers, error: officerError } = await supabase
        .from('warehouse_officers')
        .select('warehouse_id, role_title, position_type')
        .eq('user_id', user.id)
        .eq('is_active', true)
        .limit(1);
      if (officerError) {
        console.error('Manager unit assignment lookup failed:', officerError.message);
        return res.status(500).json({ success: false, message: 'Penugasan Manager Unit belum dapat diverifikasi.' });
      }
      const officer = officers?.[0];
      managerUnit = roleForOfficerPosition(officer?.position_type, officer?.role_title) === 'manager';
      if (managerUnit && officer.warehouse_id !== user.primary_warehouse_id) {
        return res.status(403).json({ success: false, message: 'Gudang akun tidak sesuai dengan penugasan Manager Unit.' });
      }
    }

    const isGlobal = isGlobalRole({ role, manager_unit: managerUnit });
    const effectiveWarehouseId = isGlobal ? null : user.primary_warehouse_id;
    const effectiveWarehouse = isGlobal
      ? { id: null, code: 'UP_KAL2', name: 'Konsolidasi Semua Unit UPKAL 2' }
      : user.warehouses;
    const secret = process.env.JWT_SECRET;
    if (!secret || secret.length < 32) {
      console.error('JWT_SECRET is missing or shorter than 32 characters.');
      return res.status(500).json({ success: false, message: 'Autentikasi server belum dikonfigurasi.' });
    }

    const mustChangePassword = user.must_change_password === true;
    const token = jwt.sign({
      id: user.id,
      username: user.username,
      full_name: user.full_name,
      role,
      manager_unit: managerUnit,
      warehouse_id: effectiveWarehouseId,
      must_change_password: mustChangePassword
    }, secret, { expiresIn: mustChangePassword ? '15m' : '8h' });

    return res.json({
      success: true,
      message: 'Login berhasil.',
      token,
      must_change_password: mustChangePassword,
      user: {
        id: user.id,
        username: user.username,
        full_name: user.full_name,
        role,
        role_name: user.roles.name || 'User',
        warehouse: effectiveWarehouse
      }
    });
  } catch (error) {
    console.error('Login failed:', error.message);
    return res.status(500).json({ success: false, message: 'Login belum dapat diproses.' });
  }
});

router.post('/change-password', authMiddleware, async (req, res) => {
  try {
    const currentPassword = req.body?.current_password;
    const newPassword = req.body?.new_password;
    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string' ||
        newPassword.length < 12 || newPassword.length > 256) {
      return res.status(400).json({
        success: false,
        message: 'Kata sandi baru wajib berisi 12–256 karakter.'
      });
    }

    const { data: user, error: lookupError } = await supabase
      .from('users')
      .select('id, username, password_hash, full_name, primary_warehouse_id, roles(role_key)')
      .eq('id', req.user.id)
      .eq('is_active', true)
      .maybeSingle();
    if (lookupError) {
      console.error('Password change user lookup failed:', lookupError.message);
      return res.status(500).json({ success: false, message: 'Kata sandi belum dapat diperbarui.' });
    }
    if (!user?.password_hash || !user.roles?.role_key) {
      return res.status(404).json({ success: false, message: 'Akun tidak ditemukan atau tidak aktif.' });
    }

    const currentCheck = await verifyPassword(currentPassword, user.password_hash);
    if (!currentCheck.valid) {
      return res.status(401).json({ success: false, message: 'Kata sandi sementara tidak sesuai.' });
    }
    const newPasswordCheck = await verifyPassword(newPassword, user.password_hash);
    if (newPasswordCheck.valid) {
      return res.status(400).json({ success: false, message: 'Kata sandi baru harus berbeda dari kata sandi sementara.' });
    }

    const role = user.roles.role_key;
    let managerUnit = false;
    if (role === 'manager') {
      const { data: officers, error: officerError } = await supabase
        .from('warehouse_officers')
        .select('warehouse_id, role_title, position_type')
        .eq('user_id', user.id)
        .eq('is_active', true)
        .limit(1);
      if (officerError) {
        console.error('Manager unit assignment lookup failed during password change:', officerError.message);
        return res.status(500).json({ success: false, message: 'Penugasan Manager Unit belum dapat diverifikasi.' });
      }
      const officer = officers?.[0];
      managerUnit = roleForOfficerPosition(officer?.position_type, officer?.role_title) === 'manager';
      if (managerUnit && officer.warehouse_id !== user.primary_warehouse_id) {
        return res.status(403).json({ success: false, message: 'Gudang akun tidak sesuai dengan penugasan Manager Unit.' });
      }
    }
    const newHash = await hashPassword(newPassword);
    const { error: updateError } = await supabase
      .from('users')
      .update({ password_hash: newHash, must_change_password: false })
      .eq('id', user.id);
    if (updateError) {
      console.error('Password change update failed:', updateError.message);
      return res.status(500).json({ success: false, message: 'Kata sandi belum dapat diperbarui.' });
    }

    const warehouseId = isGlobalRole({ role, manager_unit: managerUnit }) ? null : user.primary_warehouse_id;
    const token = jwt.sign({
      id: user.id,
      username: user.username,
      full_name: user.full_name,
      role,
      manager_unit: managerUnit,
      warehouse_id: warehouseId,
      must_change_password: false
    }, process.env.JWT_SECRET, { expiresIn: '8h' });

    return res.json({
      success: true,
      message: 'Kata sandi berhasil diperbarui.',
      token
    });
  } catch (error) {
    console.error('Password change failed:', error.message);
    return res.status(500).json({ success: false, message: 'Kata sandi belum dapat diperbarui.' });
  }
});

router.post('/provision-warehouse-officers', authMiddleware, requireRoles('admin'), async (_req, res) => {
  try {
    const [{ data: officers, error: officersError }, { data: users, error: usersError }] = await Promise.all([
      supabase
        .from('warehouse_officers')
        .select('id, officer_name, role_title, position_type')
        .eq('is_active', true)
        .is('user_id', null),
      supabase.from('users').select('username')
    ]);

    if (officersError || usersError) {
      const error = officersError || usersError;
      console.error('Officer account provisioning lookup failed:', error.message);
      return res.status(500).json({ success: false, message: 'Daftar petugas belum dapat diperiksa.' });
    }
    if (!officers?.length) {
      return res.json({
        success: true,
        message: 'Tidak ada petugas aktif tanpa akun yang perlu dibuat.',
        accounts: []
      });
    }

    const occupiedUsernames = new Set((users || []).map(user => user.username));
    const credentials = [];
    const payload = [];
    for (const officer of officers) {
      const roleKey = roleForOfficerPosition(officer.position_type, officer.role_title);
      if (!roleKey) {
        return res.status(409).json({
          success: false,
          message: `Posisi petugas ${officer.id} belum memiliki pemetaan role.`
        });
      }

      const username = createUniqueUsername(officer.officer_name, officer.id, occupiedUsernames);
      occupiedUsernames.add(username);
      const temporaryPassword = createTemporaryPassword();
      const passwordHash = await hashPassword(temporaryPassword);
      payload.push({
        officer_id: officer.id,
        username,
        password_hash: passwordHash,
        role_key: roleKey
      });
      credentials.push({
        full_name: officer.officer_name,
        username,
        temporary_password: temporaryPassword,
        role: roleKey
      });
    }

    const { error: provisionError } = await supabase.rpc('provision_warehouse_officer_accounts', {
      payload
    });
    if (provisionError) {
      console.error('Officer account provisioning failed:', provisionError.message);
      return res.status(500).json({
        success: false,
        message: 'Akun belum dibuat. Pastikan migrasi akun petugas sudah diterapkan.'
      });
    }

    return res.status(201).json({
      success: true,
      message: `${credentials.length} akun petugas berhasil dibuat. Kata sandi sementara hanya ditampilkan satu kali.`,
      accounts: credentials
    });
  } catch (error) {
    console.error('Officer account provisioning failed:', error.message);
    return res.status(500).json({ success: false, message: 'Akun petugas belum dapat dibuat.' });
  }
});

router.get('/me', authMiddleware, async (req, res) => {
  try {
    const { data: user, error } = await supabase
      .from('users')
      .select('id, username, full_name, phone_number, roles(role_key, name, permissions), warehouses(id, code, name)')
      .eq('id', req.user.id)
      .eq('is_active', true)
      .maybeSingle();

    if (error) {
      console.error('Current user lookup failed:', error.message);
      return res.status(500).json({ success: false, message: 'Data user belum dapat dimuat.' });
    }

    if (!user) {
      return res.status(404).json({ success: false, message: 'Data user tidak ditemukan.' });
    }

    return res.json({ success: true, user });
  } catch (error) {
    console.error('Current user request failed:', error.message);
    return res.status(500).json({ success: false, message: 'Data user belum dapat dimuat.' });
  }
});

router.post('/reset-pending-warehouse-officer-passwords', authMiddleware, requireRoles('admin'), async (_req, res) => {
  try {
    const { data: officers, error: officersError } = await supabase
      .from('warehouse_officers')
      .select('id, officer_name, role_title, position_type, user_id')
      .eq('is_active', true)
      .not('user_id', 'is', null);

    if (officersError) {
      console.error('Pending officer password reset lookup failed:', officersError.message);
      return res.status(500).json({ success: false, message: 'Daftar akun petugas belum dapat diperiksa.' });
    }

    const linkedOfficers = officers || [];
    if (!linkedOfficers.length) {
      return res.json({
        success: true,
        message: 'Tidak ada akun petugas tertaut yang perlu direset.',
        accounts: []
      });
    }

    const officerByUserId = new Map(linkedOfficers.map(officer => [officer.user_id, officer]));
    const { data: users, error: usersError } = await supabase
      .from('users')
      .select('id, username, must_change_password, is_active, roles(role_key)')
      .in('id', [...officerByUserId.keys()])
      .eq('is_active', true)
      .eq('must_change_password', true);

    if (usersError) {
      console.error('Pending officer account lookup failed:', usersError.message);
      return res.status(500).json({ success: false, message: 'Status akun petugas belum dapat diperiksa.' });
    }

    const credentials = [];
    const payload = [];
    for (const user of users || []) {
      const officer = officerByUserId.get(user.id);
      const expectedRole = roleForOfficerPosition(officer?.position_type, officer?.role_title);
      if (!officer || !expectedRole || user.roles?.role_key !== expectedRole) {
        console.error(`Pending officer password reset skipped due to mismatched account role: ${user.id}`);
        return res.status(409).json({
          success: false,
          message: 'Terdapat akun petugas dengan posisi dan role yang tidak sesuai. Hubungi administrator.'
        });
      }

      const temporaryPassword = createTemporaryPassword();
      payload.push({
        officer_id: officer.id,
        password_hash: await hashPassword(temporaryPassword)
      });
      credentials.push({
        full_name: officer.officer_name,
        username: user.username,
        temporary_password: temporaryPassword,
        role: expectedRole
      });
    }

    if (!payload.length) {
      return res.json({
        success: true,
        message: 'Tidak ada akun petugas yang masih menunggu penggantian kata sandi.',
        accounts: []
      });
    }

    const { error: resetError } = await supabase.rpc('reset_pending_warehouse_officer_passwords', {
      payload
    });
    if (resetError) {
      console.error('Pending officer password reset failed:', resetError.message);
      return res.status(500).json({
        success: false,
        message: 'Password sementara belum dapat diterbitkan ulang. Pastikan migrasi reset password sudah diterapkan.'
      });
    }

    return res.json({
      success: true,
      message: `${credentials.length} password sementara diterbitkan ulang. Password hanya ditampilkan satu kali.`,
      accounts: credentials
    });
  } catch (error) {
    console.error('Pending officer password reset failed:', error.message);
    return res.status(500).json({ success: false, message: 'Password sementara belum dapat diterbitkan ulang.' });
  }
});

module.exports = router;
