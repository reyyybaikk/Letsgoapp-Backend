const express = require('express');
const router = express.Router();
const supabase = require('../config/supabase');
const xlsx = require('xlsx');
const { resolveWarehouseScope } = require('../middlewares/access');
const { parseLimit, parsePage } = require('../lib/pagination');

// GET: /api/inventories/export-stock-xlsx (Export File Excel Persediaan Material & APD)
router.get('/export-stock-xlsx', async (req, res) => {
  try {
    const { q } = req.query;
    const warehouseId = resolveWarehouseScope(req, req.query.warehouse_id, res);
    if (res.headersSent) return;

    let query = supabase
      .from('inventories')
      .select('id, warehouse_id, initial_stock, current_stock, physical_stock, variance_stock, safety_stock, last_updated, warehouses(name, code), items!inner(id, item_code, name, unit_of_measure, standard_price, item_categories(name))');

    if (warehouseId) query = query.eq('warehouse_id', warehouseId);

    if (q) {
      query = query.or(`name.ilike.%${q}%,item_code.ilike.%${q}%`, { referencedTable: 'items' });
    }

    const { data, error } = await query.order('current_stock', { ascending: false });
    if (error) return res.status(500).json({ success: false, message: error.message });

    const rows = (data || []).map((row, idx) => ({
      'No': idx + 1,
      'Gudang': row.warehouses?.name || '-',
      'Kode Barang': row.items?.item_code || '-',
      'Nama Material': row.items?.name || '-',
      'Kategori': row.items?.item_categories?.name || 'Material Logistik',
      'Satuan': row.items?.unit_of_measure || 'pcs',
      'Stok Saat Ini': row.current_stock || 0,
      'Safety Stock': row.safety_stock || 0,
      'Harga Standar': row.items?.standard_price || 0,
      'Total Nilai Persediaan': (row.current_stock || 0) * (row.items?.standard_price || 0)
    }));

    const worksheet = xlsx.utils.json_to_sheet(rows);
    const workbook = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(workbook, worksheet, 'Data Persediaan');
    const buffer = xlsx.write(workbook, { type: 'buffer', bookType: 'xlsx' });
    const filename = `Monitoring_Persediaan_${Date.now()}.xlsx`;

    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    return res.send(buffer);
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// GET: /api/inventories (Stok Material per Unit Gudang)
router.get('/', async (req, res) => {
  try {
    const warehouseId = resolveWarehouseScope(req, req.query.warehouse_id, res);
    if (res.headersSent) return;
    const search = req.query.q || '';
    const limit = parseLimit(req.query.limit, 30);
    const page = parsePage(req.query.page);
    const offset = (page - 1) * limit;

    let query = supabase
      .from('inventories')
      .select('id, warehouse_id, initial_stock, current_stock, physical_stock, variance_stock, safety_stock, last_updated, warehouses(name, code), items!inner(id, item_code, name, unit_of_measure, standard_price)', { count: 'exact' });

    if (warehouseId) {
      query = query.eq('warehouse_id', warehouseId);
    }

    if (search) {
      query = query.or(`name.ilike.%${search}%,item_code.ilike.%${search}%`, { referencedTable: 'items' });
    }

    const { data: inventories, count, error } = await query
      .range(offset, offset + limit - 1)
      .order('current_stock', { ascending: false });

    if (error) return res.status(500).json({ success: false, message: error.message });

    return res.json({
      success: true,
      total: count,
      page,
      limit,
      inventories
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// GET: /api/inventories/reorder-point (Data Rencana Pengadaan Barang ROP)
router.get('/reorder-point', async (req, res) => {
  try {
    const warehouseId = resolveWarehouseScope(req, req.query.warehouse_id, res);
    if (res.headersSent) return;
    const search = req.query.q || '';
    const limit = parseLimit(req.query.limit, 100);
    const page = parsePage(req.query.page);
    const offset = (page - 1) * limit;

    let query = supabase
      .from('inventories')
      .select(`
        id,
        warehouse_id,
        item_id,
        current_stock,
        avg_monthly_usage,
        safety_stock,
        procurement_request,
        notes,
        last_updated,
        warehouses(id, name, code),
        items!inner(id, item_code, name, unit_of_measure, standard_price)
      `, { count: 'exact' });

    if (warehouseId) {
      query = query.eq('warehouse_id', warehouseId);
    }

    if (search) {
      query = query.or(`name.ilike.%${search}%,item_code.ilike.%${search}%`, { referencedTable: 'items' });
    }

    const { data, count, error } = await query
      .range(offset, offset + limit - 1)
      .order('procurement_request', { ascending: false });

    if (error) return res.status(500).json({ success: false, message: error.message });

    const formattedData = (data || []).map((row, idx) => {
      const stockAkhir = Number(row.current_stock || 0);
      const rata2Pemakaian = Number(row.avg_monthly_usage || 0);
      const safetyStock = Number(row.safety_stock || 0);
      const pengajuan = Number(row.procurement_request || 0);
      const hargaSatuan = Number(row.items?.standard_price || 0);
      const rpPengajuan = pengajuan * hargaSatuan;

      let keterangan = row.notes;
      if (!keterangan) {
        if (pengajuan > 0 || stockAkhir <= safetyStock) {
          keterangan = 'ORDER SEGERA';
        } else {
          keterangan = 'STOCK CUKUP';
        }
      }

      return {
        no: offset + idx + 1,
        id: row.id,
        warehouse_id: row.warehouse_id,
        warehouse_name: row.warehouses?.name || '-',
        item_id: row.item_id,
        item_code: row.items?.item_code || '-',
        item_description: row.items?.name || '-',
        unit_of_measure: row.items?.unit_of_measure || 'pcs',
        stock_akhir: stockAkhir,
        rata2_pemakaian: rata2Pemakaian,
        safety_stock: safetyStock,
        keterangan: keterangan,
        pengajuan: pengajuan,
        harga_satuan: hargaSatuan,
        rp_pengajuan: rpPengajuan
      };
    });

    return res.json({
      success: true,
      total: count,
      page,
      limit,
      data: formattedData
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// GET: /api/inventories/reorder-point/export-xlsx (Export Rencana Pengadaan Barang ke XLSX)
router.get('/reorder-point/export-xlsx', async (req, res) => {
  try {
    const warehouseId = resolveWarehouseScope(req, req.query.warehouse_id, res);
    if (res.headersSent) return;
    const search = req.query.q || '';

    let query = supabase
      .from('inventories')
      .select(`
        id,
        warehouse_id,
        item_id,
        current_stock,
        avg_monthly_usage,
        safety_stock,
        procurement_request,
        notes,
        warehouses(id, name, code),
        items!inner(id, item_code, name, unit_of_measure, standard_price)
      `);

    if (warehouseId) query = query.eq('warehouse_id', warehouseId);

    if (search) {
      query = query.or(`name.ilike.%${search}%,item_code.ilike.%${search}%`, { referencedTable: 'items' });
    }

    const { data, error } = await query
      .order('procurement_request', { ascending: false })
      .limit(1000);

    if (error) return res.status(500).json({ success: false, message: error.message });

    // Format Baris untuk Excel
    const rows = (data || []).map((row, idx) => {
      const stockAkhir = Number(row.current_stock || 0);
      const rata2Pemakaian = Number(row.avg_monthly_usage || 0);
      const safetyStock = Number(row.safety_stock || 0);
      const pengajuan = Number(row.procurement_request || 0);
      const hargaSatuan = Number(row.items?.standard_price || 0);
      const rpPengajuan = pengajuan * hargaSatuan;

      let keterangan = row.notes;
      if (!keterangan) {
        if (pengajuan > 0 || stockAkhir <= safetyStock) {
          keterangan = 'ORDER SEGERA';
        } else {
          keterangan = 'STOCK CUKUP';
        }
      }

      return {
        'NO': idx + 1,
        'KODE MATERIAL': row.items?.item_code || '',
        'ITEM DESCRIPTION': row.items?.name || '',
        'SATUAN': row.items?.unit_of_measure || '',
        'STOCK AKHIR': stockAkhir,
        'RATA2 PEMAKAIAN': rata2Pemakaian,
        'SAFETY STOCK': safetyStock,
        'KETERANGAN': keterangan,
        'PENGAJUAN': pengajuan,
        'HARGA SATUAN (RP)': hargaSatuan,
        'RP. PENGAJUAN': rpPengajuan
      };
    });

    const worksheet = xlsx.utils.json_to_sheet(rows);
    const workbook = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(workbook, worksheet, 'Rencana Pengadaan');
    const buffer = xlsx.write(workbook, { type: 'buffer', bookType: 'xlsx' });
    const filename = `Rencana_Pengadaan_${Date.now()}.xlsx`;

    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    return res.send(buffer);
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
