const express = require('express');
const router = express.Router();
const supabase = require('../config/supabase');
const { requireRoles, resolveWarehouseScope } = require('../middlewares/access');
const { parseLimit, parsePage } = require('../lib/pagination');

// GET: /api/items (Katalog Barang + Pencarian + Pagination)
router.get('/', async (req, res) => {
  try {
    const search = req.query.q || '';
    const categoryId = req.query.category_id;
    const limit = parseLimit(req.query.limit, 20);
    const page = parsePage(req.query.page);
    const offset = (page - 1) * limit;

    let query = supabase
      .from('items')
      .select('id, item_code, name, unit_of_measure, standard_price, last_eval_price, barcode, qr_code_url, item_categories(name)', { count: 'exact' });

    if (search) {
      query = query.or(`name.ilike.%${search}%,item_code.ilike.%${search}%,barcode.ilike.%${search}%`);
    }

    if (categoryId) {
      query = query.eq('category_id', categoryId);
    }

    const { data: items, count, error } = await query
      .range(offset, offset + limit - 1)
      .order('name', { ascending: true });

    if (error) return res.status(500).json({ success: false, message: error.message });

    return res.json({
      success: true,
      total: count,
      page,
      limit,
      total_pages: Math.ceil(count / limit),
      items
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// GET: /api/items/:code (Cari Cepat Barcode / QR Code dari Kamera HP)
router.get('/:code', async (req, res) => {
  try {
    let rawCode = decodeURIComponent(req.params.code).trim();
    const warehouseId = resolveWarehouseScope(req, req.query.warehouse_id, res);
    if (res.headersSent) return;

    let targetCode = rawCode;
    let koliMetadata = null;

    // Parsing jika format adalah QR Koli PLN: PLN-KOLI|<kode_barang>|QTY:<qty>|<satuan>|CTR:<no_kontrak>|WH:<kode_gudang>|DATE:<tgl_terima>
    if (rawCode.startsWith('PLN-KOLI|')) {
      const parts = rawCode.split('|');
      if (parts.length >= 2) {
        targetCode = parts[1]; // kode barang
      }
      koliMetadata = {
        raw: rawCode,
        itemCode: targetCode,
        qty: (parts.find(p => p.startsWith('QTY:')) || '').replace('QTY:', ''),
        uom: (parts[3] || ''),
        contract: (parts.find(p => p.startsWith('CTR:')) || '').replace('CTR:', ''),
        warehouseCode: (parts.find(p => p.startsWith('WH:')) || '').replace('WH:', ''),
        date: (parts.find(p => p.startsWith('DATE:')) || '').replace('DATE:', '')
      };
    }

    const { data: item, error } = await supabase
      .from('items')
      .select('id, item_code, name, unit_of_measure, standard_price, last_eval_price, barcode, qr_code_url, photo_url, item_categories(name)')
      .or(`item_code.eq.${targetCode},barcode.eq.${targetCode}`)
      .single();

    if (error || !item) {
      return res.status(404).json({ success: false, message: `Material '${targetCode}' tidak ditemukan di database` });
    }

    let stock = { current_stock: 0, physical_stock: 0, safety_stock: 0 };
    if (warehouseId) {
      const { data: inv, error: inventoryError } = await supabase
        .from('inventories')
        .select('current_stock, physical_stock, safety_stock')
        .eq('item_id', item.id)
        .eq('warehouse_id', warehouseId)
        .maybeSingle();
      if (inventoryError) {
        console.error('Item inventory lookup failed:', inventoryError.message);
        return res.status(500).json({ success: false, message: 'Data stok belum dapat dimuat.' });
      }
      if (inv) stock = inv;
    } else {
      // Ambil total stok dari semua gudang jika warehouseId tidak spesifik
      const { data: invList, error: inventoryError } = await supabase
        .from('inventories')
        .select('current_stock, physical_stock, safety_stock')
        .eq('item_id', item.id);
      if (inventoryError) {
        console.error('Item inventory lookup failed:', inventoryError.message);
        return res.status(500).json({ success: false, message: 'Data stok belum dapat dimuat.' });
      }
      if (invList && invList.length > 0) {
        stock.current_stock = invList.reduce((acc, curr) => acc + (Number(curr.current_stock) || 0), 0);
        stock.physical_stock = invList.reduce((acc, curr) => acc + (Number(curr.physical_stock) || 0), 0);
        stock.safety_stock = invList.reduce((acc, curr) => acc + (Number(curr.safety_stock) || 0), 0);
      }
    }

    return res.json({ success: true, item, stock, koliMetadata });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// POST: /api/items/create (Tambah Barang Baru)
router.post('/create', requireRoles('admin'), async (req, res) => {
  try {
    const { item_code, name, unit_of_measure, standard_price, category_id } = req.body;
    if (!item_code || !name) {
      return res.status(400).json({ success: false, message: 'Kode barang dan nama barang wajib diisi' });
    }

    const { data, error } = await supabase
      .from('items')
      .insert([
        {
          item_code: item_code.trim(),
          name: name.trim(),
          unit_of_measure: unit_of_measure || 'pcs',
          standard_price: parseFloat(standard_price || '0'),
          category_id: category_id ? parseInt(category_id) : null
        }
      ])
      .select()
      .single();

    if (error) return res.status(500).json({ success: false, message: error.message });

    return res.json({
      success: true,
      message: 'Material baru berhasil ditambahkan ke katalog',
      item: data
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
