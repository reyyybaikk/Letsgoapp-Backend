const express = require('express');
const router = express.Router();
const supabase = require('../config/supabase');
const { isGlobalRole, requireRoles, resolveWarehouseScope } = require('../middlewares/access');

function reportAnalyticsQueryError(res, error, operation) {
  if (!error) return false;
  console.error(`Monitoring analytics ${operation} failed:`, error.message);
  res.status(500).json({ success: false, message: 'Gagal memuat analitik monitoring.' });
  return true;
}

// 1. GET: /api/master/warehouses (Daftar Gudang + Titik Koordinat GPS)
router.get('/warehouses', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('warehouses')
      .select('id, code, name, type, warehouse_locations(latitude, longitude, geofence_radius_meters)')
      .eq('is_active', true);

    if (error) return res.status(500).json({ success: false, message: error.message });
    return res.json({ success: true, warehouses: data });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// 2. GET: /api/master/vendors (Daftar Mitra / Vendor)
router.get('/vendors', async (req, res) => {
  try {
    const { data, error } = await supabase.from('vendors').select('id, name, address, phone').order('name');
    if (error) return res.status(500).json({ success: false, message: error.message });
    return res.json({ success: true, vendors: data });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// 3. GET: /api/master/contracts (Daftar Kontrak KR & SPK)
router.get('/contracts', async (req, res) => {
  try {
    const type = req.query.type; // KR atau SPK
    let query = supabase.from('contracts').select('id, contract_number, contract_type, division, status, total_amount, vendors(name)').order('contract_date', { ascending: false });
    if (type) query = query.eq('contract_type', type);

    const { data, error } = await query;
    if (error) return res.status(500).json({ success: false, message: error.message });
    return res.json({ success: true, contracts: data });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// 4. GET: /api/master/dashboard-summary (Ringkasan KPI Dashboard Eksekutif)
router.get('/dashboard-summary', async (req, res) => {
  try {
    const warehouseId = resolveWarehouseScope(req, req.query.warehouse_id, res);
    if (res.headersSent) return;

    let totalItems = 0;
    let pendingTugs = 0;

    if (warehouseId) {
      // Jika login per unit gudang: hitung total SKU material yang terdaftar di gudang tersebut
      const { count: warehouseItemsCount } = await supabase
        .from('inventories')
        .select('*', { count: 'exact', head: true })
        .eq('warehouse_id', warehouseId);

      totalItems = warehouseItemsCount || 0;

      // Hitung dokumen pending approval untuk unit gudang tersebut
      const { count: warehousePending } = await supabase
        .from('transactions')
        .select('*', { count: 'exact', head: true })
        .or([
          `and(status.eq.SUBMITTED,or(source_warehouse_id.eq.${warehouseId},target_warehouse_id.eq.${warehouseId}))`,
          `and(doc_type.eq.TUG9_PEMAKAIAN,status.eq.DRAFT,tug9_workflow_version.eq.2,tug9_workflow_stage.eq.approval,or(source_warehouse_id.eq.${warehouseId},target_warehouse_id.eq.${warehouseId}))`
        ].join(','));

      pendingTugs = warehousePending || 0;
    } else {
      // Global (jika super admin tanpa gudang spesifik)
      const { count: allItems } = await supabase.from('items').select('*', { count: 'exact', head: true });
      totalItems = allItems || 0;

      const { count: allPending } = await supabase
        .from('transactions')
        .select('*', { count: 'exact', head: true })
        .or('status.eq.SUBMITTED,and(doc_type.eq.TUG9_PEMAKAIAN,status.eq.DRAFT,tug9_workflow_version.eq.2,tug9_workflow_stage.eq.approval)');
      pendingTugs = allPending || 0;
    }

    // Ambil daftar gudang
    const { data: warehouses, error: warehouseError } = await supabase
      .from('warehouses')
      .select('id, name, code')
      .eq('is_active', true);
    if (warehouseError) {
      console.error('Dashboard warehouse lookup failed:', warehouseError.message);
      return res.status(500).json({ success: false, message: 'Data gudang belum dapat dimuat.' });
    }

    return res.json({
      success: true,
      summary: {
        total_items: totalItems || 0,
        pending_approvals: pendingTugs || 0,
        warehouses: warehouses || []
      }
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// 5. GET: /api/master/officers (Daftar Pejabat & Pemeriksa Gudang)
router.get('/officers', async (req, res) => {
  try {
    const position = req.query.position; // e.g. PEMERIKSA, MANAGER, PIC_GUDANG
    let query = supabase.from('warehouse_officers').select('id, officer_name, role_title, position_type, phone_number, warehouse_id').eq('is_active', true).order('officer_name');
    if (!isGlobalRole(req.user)) {
      if (!req.user.warehouse_id) {
        return res.status(403).json({ success: false, message: 'Akun ini belum terhubung ke gudang.' });
      }
      query = query.eq('warehouse_id', req.user.warehouse_id);
    }
    if (position) query = query.eq('position_type', position);

    const { data, error } = await query;
    if (error) return res.status(500).json({ success: false, message: error.message });
    return res.json({ success: true, officers: data });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// 7. GET: /api/master/functions-works (Daftar Bidang & Pekerjaan Real Database)
router.get('/functions-works', async (req, res) => {
  try {
    // Ambil daftar divisi kontrak yang ada di database
    const { data: contractDivs } = await supabase.from('contracts').select('division');
    const functions = [...new Set(contractDivs?.map(c => c.division).filter(Boolean))];

    // Daftar pekerjaan operasional PLN dari riwayat transaksi & sheet TUG
    const works = [
      'Pelayanan Teknik',
      'Pemeliharaan Distribusi',
      'Operasi Gardu Induk & Transmisi',
      'Ground Patrol & Inspeksi',
      'Rabas-Rabas Pohon (ROW)',
      'Operasi Pembangkit Tersebar',
      'Beyond kWh & Layanan Khusus'
    ];

    return res.json({
      success: true,
      functions: functions.length > 0 ? functions : ['PEMBANGKITAN', 'DISTRIBUSI', 'TRANSMISI DAN GARDU INDUK', 'PELAYANAN PELANGGAN', 'BEYOND KWH'],
      works: works
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// 6. GET: /api/master/categories (Kategori Barang)
router.get('/categories', async (req, res) => {
  try {
    const { data, error } = await supabase.from('item_categories').select('id, name').order('name');
    if (error) return res.status(500).json({ success: false, message: error.message });
    return res.json({ success: true, categories: data });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// 8. GET: /api/master/units (Daftar Unit Operasional Asal/Tujuan)
router.get('/units', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('operational_units')
      .select('id, unit_name, job_type, function_name, warehouse_id')
      .order('unit_name');

    if (error) return res.status(500).json({ success: false, message: error.message });
    return res.json({ success: true, units: data });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// 9. GET: /api/master/monitoring-analytics (Dashboard Monitoring - Analitik Pemakaian Material)
router.get('/monitoring-analytics', async (req, res) => {
  try {
    const warehouseId = resolveWarehouseScope(req, req.query.warehouse_id, res);
    if (res.headersSent) return;

    // ── 1. Summary KPI ──────────────────────────────────────────────────────
    let totalItems = 0;
    let criticalStockCount = 0;
    let pendingTugs = 0;
    let totalAssetValue = 0;

    if (warehouseId) {
      // Hitung total SKU di gudang
      const { count: whItems, error: whItemsError } = await supabase
        .from('inventories')
        .select('*', { count: 'exact', head: true })
        .eq('warehouse_id', warehouseId);
      if (reportAnalyticsQueryError(res, whItemsError, 'inventory count')) return;
      totalItems = whItems || 0;

      // Hitung stok kritis (current_stock <= safety_stock)
      // Ambil data inventori untuk hitung kritis & nilai aset
      const { data: invData, error: invError } = await supabase
        .from('inventories')
        .select('current_stock, safety_stock, items(standard_price)')
        .eq('warehouse_id', warehouseId);
      if (reportAnalyticsQueryError(res, invError, 'inventory summary')) return;

      if (invData) {
        criticalStockCount = invData.filter(i => (i.current_stock || 0) <= (i.safety_stock || 0)).length;
        totalAssetValue = invData.reduce((sum, i) => {
          const price = i.items?.standard_price || 0;
          return sum + (i.current_stock || 0) * price;
        }, 0);
      }

      // Pending TUG untuk gudang
      const { count: wPending, error: pendingError } = await supabase
        .from('transactions')
        .select('*', { count: 'exact', head: true })
        .eq('status', 'SUBMITTED')
        .or(`source_warehouse_id.eq.${warehouseId},target_warehouse_id.eq.${warehouseId}`);
      if (reportAnalyticsQueryError(res, pendingError, 'pending transaction count')) return;
      pendingTugs = wPending || 0;

    } else {
      // Global - semua gudang
      const { count: allItems, error: allItemsError } = await supabase.from('items').select('*', { count: 'exact', head: true });
      if (reportAnalyticsQueryError(res, allItemsError, 'item count')) return;
      totalItems = allItems || 0;

      const { data: allInv, error: allInvError } = await supabase
        .from('inventories')
        .select('current_stock, safety_stock, items(standard_price)');
      if (reportAnalyticsQueryError(res, allInvError, 'global inventory summary')) return;
      if (allInv) {
        criticalStockCount = allInv.filter(i => (i.current_stock || 0) <= (i.safety_stock || 0)).length;
        totalAssetValue = allInv.reduce((sum, i) => {
          const price = i.items?.standard_price || 0;
          return sum + (i.current_stock || 0) * price;
        }, 0);
      }

      const { count: allPending, error: allPendingError } = await supabase
        .from('transactions')
        .select('*', { count: 'exact', head: true })
        .eq('status', 'SUBMITTED');
      if (reportAnalyticsQueryError(res, allPendingError, 'global pending transaction count')) return;
      pendingTugs = allPending || 0;
    }

    // ── 2. Monthly Usage (TUG9_PEMAKAIAN + TUG8_MUTASI_KELUAR per bulan 2026) ──
    let txQuery = supabase
      .from('transactions')
      .select('id, transaction_date, doc_type, source_warehouse_id, target_warehouse_id, transaction_items(quantity)')
      .in('doc_type', ['TUG9_PEMAKAIAN', 'TUG8_MUTASI_KELUAR'])
      .gte('transaction_date', '2026-01-01')
      .lte('transaction_date', '2026-12-31');

    if (warehouseId) {
      txQuery = txQuery.eq('source_warehouse_id', warehouseId);
    }

    const { data: txData, error: txError } = await txQuery;
    if (reportAnalyticsQueryError(res, txError, 'monthly usage')) return;

    const monthLabels = ['Jan','Feb','Mar','Apr','Mei','Jun','Jul','Agt','Sep','Okt','Nov','Des'];
    const monthlyMap = {};
    for (let m = 1; m <= 12; m++) {
      monthlyMap[m] = { month: m, label: monthLabels[m - 1], count: 0, qty: 0 };
    }

    if (txData) {
      txData.forEach(tx => {
        const month = new Date(tx.transaction_date).getMonth() + 1;
        if (monthlyMap[month]) {
          monthlyMap[month].count += 1;
          const totalQty = (tx.transaction_items || []).reduce((s, item) => s + (item.quantity || 0), 0);
          monthlyMap[month].qty += totalQty;
        }
      });
    }
    const monthlyUsage = Object.values(monthlyMap);

    // ── 3. Fast-Moving Items (Top 5 berdasarkan total qty pemakaian) ──────────
    let fastQuery = supabase
      .from('transaction_items')
      .select('quantity, items(item_code, name, unit_of_measure), transactions!inner(doc_type, source_warehouse_id, transaction_date)')
      .in('transactions.doc_type', ['TUG9_PEMAKAIAN', 'TUG8_MUTASI_KELUAR'])
      .gte('transactions.transaction_date', '2026-01-01');

    const { data: fastData, error: fastError } = await fastQuery;
    if (reportAnalyticsQueryError(res, fastError, 'fast-moving items')) return;

    const itemMap = {};
    if (fastData) {
      fastData.forEach(row => {
        const tx = row.transactions;
        // Filter by warehouse if specified
        if (warehouseId && tx?.source_warehouse_id !== warehouseId) return;
        const code = row.items?.item_code;
        if (!code) return;
        if (!itemMap[code]) {
          itemMap[code] = {
            item_code: code,
            name: row.items?.name || code,
            total_qty: 0,
            uom: row.items?.unit_of_measure || 'pcs'
          };
        }
        itemMap[code].total_qty += row.quantity || 0;
      });
    }

    const fastMovingItems = Object.values(itemMap)
      .sort((a, b) => b.total_qty - a.total_qty)
      .slice(0, 5);

    // ── 4. Usage by Function (from operational_units join transactions) ────────
    let unitTxQuery = supabase
      .from('transactions')
      .select('work_name, source_warehouse_id, transaction_items(quantity)')
      .in('doc_type', ['TUG9_PEMAKAIAN', 'TUG8_MUTASI_KELUAR'])
      .gte('transaction_date', '2026-01-01');

    if (warehouseId) {
      unitTxQuery = unitTxQuery.eq('source_warehouse_id', warehouseId);
    }

    const { data: unitTxData, error: unitTxError } = await unitTxQuery;
    if (reportAnalyticsQueryError(res, unitTxError, 'usage by function')) return;
    const funcMap = {};
    let grandTotal = 0;

    if (unitTxData) {
      unitTxData.forEach(tx => {
        const fn = tx.work_name || 'Umum';
        const qty = (tx.transaction_items || []).reduce((s, i) => s + (i.quantity || 0), 0);
        if (!funcMap[fn]) funcMap[fn] = 0;
        funcMap[fn] += qty;
        grandTotal += qty;
      });
    }

    const usageByFunction = Object.entries(funcMap)
      .sort(([, a], [, b]) => b - a)
      .slice(0, 5)
      .map(([fn, qty]) => ({
        function_name: fn,
        total_qty: qty,
        percentage: grandTotal > 0 ? Math.round((qty / grandTotal) * 100) : 0
      }));

    return res.json({
      success: true,
      summary: {
        total_items: totalItems,
        total_asset_value: totalAssetValue,
        critical_stock_count: criticalStockCount,
        pending_tugs: pendingTugs
      },
      monthly_usage: monthlyUsage,
      fast_moving_items: fastMovingItems,
      usage_by_function: usageByFunction
    });

  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// 10. POST: /api/master/units/create (Tambah Unit Operasional Baru)
router.post('/units/create', requireRoles('admin'), async (req, res) => {
  try {
    const { unit_name, job_type, function_name, warehouse_id } = req.body;
    if (!unit_name) {
      return res.status(400).json({ success: false, message: 'Nama unit wajib diisi' });
    }

    const { data, error } = await supabase
      .from('operational_units')
      .insert([
        {
          unit_name: unit_name.trim(),
          job_type: job_type ? job_type.trim() : null,
          function_name: function_name ? function_name.trim() : null,
          warehouse_id: warehouse_id || null
        }
      ])
      .select()
      .single();

    if (error) return res.status(500).json({ success: false, message: error.message });

    return res.json({
      success: true,
      message: 'Unit operasional berhasil ditambahkan',
      unit: data
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// 11. POST: /api/master/vendors/create (Tambah Mitra / Rekanan Baru)
router.post('/vendors/create', requireRoles('admin'), async (req, res) => {
  try {
    const { name, address, phone } = req.body;
    if (!name) {
      return res.status(400).json({ success: false, message: 'Nama mitra/vendor wajib diisi' });
    }

    const { data, error } = await supabase
      .from('vendors')
      .insert([
        {
          name: name.trim(),
          address: address ? address.trim() : null,
          phone: phone ? phone.trim() : null
        }
      ])
      .select()
      .single();

    if (error) return res.status(500).json({ success: false, message: error.message });

    return res.json({
      success: true,
      message: 'Mitra vendor baru berhasil ditambahkan',
      vendor: data
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
