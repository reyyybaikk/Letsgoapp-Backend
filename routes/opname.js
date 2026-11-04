const express = require('express');
const supabase = require('../config/supabase');
const { requireRoles, resolveWarehouseScope } = require('../middlewares/access');

const router = express.Router();

router.get('/', async (req, res) => {
  try {
    const warehouseId = resolveWarehouseScope(req, req.query.warehouse_id, res);
    if (res.headersSent) return;

    let query = supabase
      .from('stock_opnames')
      .select('id, opname_number, opname_date, auditor_name, status, notes, warehouse_id, warehouses(name), stock_opname_items(id, system_qty, physical_qty, variance_qty, items(item_code, name, unit_of_measure))')
      .order('opname_date', { ascending: false });

    if (warehouseId) query = query.eq('warehouse_id', warehouseId);

    const { data, error } = await query;
    if (error) {
      console.error('Stock opname lookup failed:', error.message);
      return res.status(500).json({ success: false, message: 'Data opname belum dapat dimuat.' });
    }

    return res.json({ success: true, opnames: data });
  } catch (error) {
    console.error('Stock opname lookup failed:', error.message);
    return res.status(500).json({ success: false, message: 'Data opname belum dapat dimuat.' });
  }
});

router.post('/submit', requireRoles('admin', 'manager', 'pic_gudang', 'pemeriksa'), async (req, res) => {
  try {
    const { warehouse_id, items, notes } = req.body;
    if (!warehouse_id || !Array.isArray(items) || items.length === 0 || items.length > 1000) {
      return res.status(400).json({ success: false, message: 'warehouse_id dan daftar items audit wajib diisi.' });
    }

    const scopedWarehouseId = resolveWarehouseScope(req, warehouse_id, res);
    if (res.headersSent) return;

    const invalidItem = items.some(item =>
      !item || typeof item.item_id !== 'string' || !item.item_id ||
      !Number.isFinite(Number(item.physical_qty)) || Number(item.physical_qty) < 0
    );
    if (invalidItem) {
      return res.status(400).json({ success: false, message: 'Data item opname tidak valid.' });
    }

    const { data, error } = await supabase.rpc('submit_stock_opname', {
      payload: {
        warehouse_id: scopedWarehouseId,
        auditor_id: req.user.id,
        auditor_name: req.user.full_name || req.user.username,
        opname_date: req.body.audit_date || new Date().toISOString().split('T')[0],
        notes: notes || 'Stok Opname Fisik Berkala',
        items: items.map(item => ({
          item_id: item.item_id,
          physical_qty: Number(item.physical_qty),
          notes: item.notes || null,
          photo_evidence_url: item.photo_evidence_url || null
        }))
      }
    });

    if (error) {
      console.error('Stock opname submission failed:', error.message);
      return res.status(500).json({ success: false, message: 'Laporan opname belum dapat disimpan.' });
    }

    const opname = Array.isArray(data) ? data[0] : data;
    if (!opname?.id) {
      console.error('Stock opname RPC returned no record.');
      return res.status(500).json({ success: false, message: 'Laporan opname belum dapat disimpan.' });
    }

    return res.status(201).json({
      success: true,
      message: `Audit Stok Opname ${opname.opname_number} berhasil disimpan.`,
      opname
    });
  } catch (error) {
    console.error('Stock opname submission failed:', error.message);
    return res.status(500).json({ success: false, message: 'Laporan opname belum dapat disimpan.' });
  }
});

module.exports = router;
