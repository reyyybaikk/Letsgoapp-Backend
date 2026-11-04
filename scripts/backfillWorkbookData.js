const path = require('path');
const xlsx = require('xlsx');
const supabase = require('../config/supabase');

const workbookPath = path.resolve(__dirname, '../../Lets Go (Monitoring) 2026.xlsx');
const applyChanges = process.argv.includes('--apply');
const warehouseSheets = [
  'Unit Pelaksana Kalimantan 2',
  'Unit Layanan Banjarmasin',
  'Unit Layanan Barabai',
  'Unit Layanan Kuala Kapuas',
  'Unit Layanan Palangka Raya',
  'Unit Layanan Pangkalan Bun'
];

function normalize(value) {
  return String(value ?? '').trim().toUpperCase();
}

function cleanItemDescription(value, fallback) {
  const description = String(value ?? '').split(/[\t\r\n]/, 1)[0].trim();
  return description || fallback;
}

function parseNumber(value, fallback = 0) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallback;
  const parsed = Number(String(value ?? '').replace(/,/g, '').trim());
  return Number.isFinite(parsed) ? parsed : fallback;
}

function safeUnitPrice(sourcePrice, standardPrice) {
  const maxUnitPrice = 9999999999999.99;
  if (Number.isFinite(sourcePrice) && sourcePrice >= 0 && sourcePrice <= maxUnitPrice) {
    return sourcePrice;
  }
  return parseNumber(standardPrice);
}

function excelDateToIso(value) {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'number') {
    return new Date(Math.round((value - 25569) * 86400 * 1000)).toISOString().slice(0, 10);
  }
  const text = String(value ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
  return null;
}

function readRows(workbook, sheetName) {
  const sheet = workbook.Sheets[sheetName];
  if (!sheet) throw new Error(`Sheet "${sheetName}" tidak ditemukan.`);
  return xlsx.utils.sheet_to_json(sheet, { defval: null });
}

async function loadAll(table, columns) {
  const rows = [];
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await supabase.from(table).select(columns).range(offset, offset + pageSize - 1);
    if (error) throw new Error(`Gagal membaca ${table}: ${error.message}`);
    rows.push(...(data || []));
    if (!data || data.length < pageSize) return rows;
  }
}

async function writeBatches(table, rows, batchSize = 100) {
  for (let offset = 0; offset < rows.length; offset += batchSize) {
    const { error } = await supabase.from(table).upsert(rows.slice(offset, offset + batchSize), {
      onConflict: table === 'items'
        ? 'item_code'
        : table === 'inventories'
          ? 'warehouse_id,item_id'
          : table === 'transactions'
            ? 'doc_number'
            : 'name',
      ignoreDuplicates: true
    });
    if (error) throw new Error(`Gagal menulis ${table}: ${error.message}`);
  }
}

function buildItemCatalog(workbook) {
  const catalog = new Map();
  const priceRows = readRows(workbook, 'Daftar Harga Barang');
  for (const row of priceRows) {
    const code = String(row['Item No.'] ?? '').trim();
    if (!code) continue;
    catalog.set(normalize(code), {
      item_code: code,
      name: cleanItemDescription(row['Item Description'], code),
      unit_of_measure: String(row['Inventory UoM'] ?? '').trim() || 'pcs',
      barcode: String(row['Bar Code'] ?? '').trim() || null,
      item_group: String(row['Item Group'] ?? '').trim() || null,
      manufacturer: String(row.Manufacturer ?? '').trim() || null,
      standard_price: parseNumber(row['Last Purchase Price']) || parseNumber(row['Last Eval. Price']),
      last_eval_price: parseNumber(row['Last Eval. Price']),
      last_purchase_price: parseNumber(row['Last Purchase Price']),
      category_name: null,
      qr_code_url: null
    });
  }

  for (const row of readRows(workbook, 'Database Barang')) {
    const code = String(row['No Item'] ?? '').trim();
    if (!code) continue;
    const key = normalize(code);
    const existing = catalog.get(key) || {
      item_code: code,
      name: code,
      unit_of_measure: 'unit',
      barcode: null,
      item_group: null,
      manufacturer: null,
      standard_price: 0,
      last_eval_price: 0,
      last_purchase_price: 0
    };
    const price = parseNumber(row['Harga Satuan']);
    catalog.set(key, {
      ...existing,
      name: cleanItemDescription(row['Item Description'], existing.name),
      unit_of_measure: String(row.Satuan ?? '').trim() || existing.unit_of_measure,
      standard_price: price || existing.standard_price,
      category_name: String(row.Jenis ?? '').trim() || null,
      qr_code_url: String(row['QR Code'] ?? '').trim() || null
    });
  }
  return catalog;
}

function buildStockRows(workbook, warehouseIds, itemIds, existingPairs) {
  const rows = [];
  const seen = new Map();
  const unresolved = [];
  for (const sheetName of warehouseSheets) {
    const warehouseId = warehouseIds.get(normalize(sheetName));
    if (!warehouseId) {
      unresolved.push(`Gudang tidak ditemukan: ${sheetName}`);
      continue;
    }

    for (const row of readRows(workbook, sheetName)) {
      const code = normalize(row['Item No']);
      if (!code) continue;
      const itemId = itemIds.get(code);
      if (!itemId) {
        unresolved.push(`Item stok tidak ditemukan: ${sheetName}/${code}`);
        continue;
      }

      const pair = `${warehouseId}|${itemId}`;
      if (existingPairs.has(pair)) continue;
      const stock = parseNumber(row['Stock Akhir']);
      if (seen.has(pair)) {
        if (seen.get(pair) !== stock) unresolved.push(`Stok duplikat berbeda: ${sheetName}/${code}`);
        continue;
      }
      seen.set(pair, stock);

      rows.push({
        warehouse_id: warehouseId,
        item_id: itemId,
        initial_stock: parseNumber(row['Stock Awal']),
        current_stock: stock,
        physical_stock: stock,
        variance_stock: parseNumber(row.Selisih),
        safety_stock: parseNumber(row['Safety Stock']),
        avg_monthly_usage: parseNumber(row['Rata- Rata Pemakaian Tiap bulan']),
        procurement_request: parseNumber(row['Pengajuan Pengadaan']),
        notes: String(row.Keterangan ?? '').trim() || null
      });
    }
  }
  return { rows, unresolved };
}

function documentNumber(prefix, value, width = 4) {
  const raw = String(value ?? '').trim();
  return raw.startsWith(`${prefix}-`) ? raw : `${prefix}-${raw.padStart(width, '0')}`;
}

function collectTug81Rows(workbook, warehouseIds, unitIds, itemIds, existingDocumentNumbers) {
  const headers = [];
  const itemTotals = new Map();
  const unresolved = [];
  for (const row of readRows(workbook, 'TUG81')) {
    const rawNumber = String(row.NoTUG8 ?? '').trim();
    const itemCode = normalize(row['No Item1']);
    if (!rawNumber || !itemCode) continue;

    const docNumber = documentNumber('TUG81', rawNumber);
    const warehouseId = warehouseIds.get(normalize(row['Dari Gudang']));
    const targetUnitId = unitIds.get(normalize(row['Dikeluarkan Ke']));
    const itemId = itemIds.get(itemCode);
    const quantity = parseNumber(row['Jumlah1']);
    if (!warehouseId || !targetUnitId || !itemId || quantity <= 0) {
      unresolved.push(`TUG81 tidak lengkap: ${docNumber}/${itemCode}`);
      continue;
    }

    if (!existingDocumentNumbers.has(docNumber)) {
      headers.push({
        doc_number: docNumber,
        doc_type: 'TUG81_MUTASI_MASUK',
        transaction_date: excelDateToIso(row['Tanggal Pemakaian']),
        source_warehouse_id: warehouseId,
        target_unit_id: targetUnitId,
        work_name: String(row.Pekerjaan ?? '').trim() || null,
        function_name: String(row.Fungsi ?? '').trim() || null,
        handed_over_by: String(row['Diserahkan oleh'] ?? '').trim() || null,
        recipient_name: String(row.Penerima ?? '').trim() || null,
        inspector_name: String(row['TTD Pemeriksa'] ?? '').trim() || null,
        known_by_name: String(row.Mengetahui ?? '').trim() || null,
        known_by_title: String(row.Jabatan ?? '').trim() || null,
        sig_inspector_url: String(row['TTD Pemeriksa'] ?? '').trim() || null,
        sig_recipient_url: String(row['TTD Penerima'] ?? '').trim() || null,
        sig_verification_url: String(row['TTD Verifikasi'] ?? '').trim() || null,
        sig_approval_url: String(row['TTD Approval'] ?? '').trim() || null,
        photo_item_url: String(row['Foto Barang'] ?? '').trim() || null,
        pdf_tug_doc_url: String(row['Link PDF'] ?? '').trim() || null,
        status: 'COMPLETED'
      });
    }

    const key = `${docNumber}|${itemId}`;
    const current = itemTotals.get(key) || { itemId, quantity: 0, unitPriceTotal: 0, remarks: [] };
    const totalPrice = parseNumber(row['Total Harga1']);
    current.quantity += quantity;
    current.unitPriceTotal += totalPrice > 0 ? totalPrice : 0;
    if (row.Keterangan1) current.remarks.push(String(row.Keterangan1).trim());
    itemTotals.set(key, current);
  }
  return { headers, itemTotals, unresolved };
}

function collectTug34Expected(workbook, itemIds) {
  const expected = new Map();
  const unresolved = [];
  for (const row of readRows(workbook, 'TUG3&4')) {
    const rawNumber = String(row.NoTUG4 ?? '').trim();
    const itemCode = normalize(row['No Item']);
    if (!rawNumber || !itemCode) continue;

    const docNumber = documentNumber('TUG4', rawNumber, 5);
    const itemId = itemIds.get(itemCode);
    const quantity = parseNumber(row.Jumlah);
    if (!itemId || quantity <= 0) {
      unresolved.push(`TUG3/4 tidak lengkap: ${docNumber}/${itemCode}`);
      continue;
    }

    const key = `${docNumber}|${itemId}`;
    const current = expected.get(key) || {
      docNumber,
      itemId,
      quantity: 0,
      priceTotal: 0,
      remarks: []
    };
    const totalPrice = parseNumber(row['Total Harga']);
    const unitPrice = parseNumber(row['Harga Satuan']);
    current.quantity += quantity;
    current.priceTotal += totalPrice > 0
      ? totalPrice
      : quantity * unitPrice;
    if (row.Keterangan) current.remarks.push(String(row.Keterangan).trim());
    expected.set(key, current);
  }
  return { expected, unresolved };
}

function collectTug9Expected(workbook, itemIds) {
  const expected = new Map();
  const unresolved = [];
  for (const row of readRows(workbook, 'TUG9')) {
    const rawNumber = String(row.NoTUG9 ?? '').trim();
    const itemCode = normalize(row['No Item']);
    if (!rawNumber || !itemCode) continue;
    const docNumber = documentNumber('TUG9', rawNumber);
    const itemId = itemIds.get(itemCode);
    const quantity = parseNumber(row.Jumlah, 1) || 1;
    if (!itemId || quantity <= 0) {
      unresolved.push(`TUG9 item tidak ditemukan: ${docNumber}/${itemCode}`);
      continue;
    }

    const key = `${docNumber}|${itemId}`;
    const current = expected.get(key) || {
      docNumber,
      itemId,
      quantity: 0,
      priceTotal: 0,
      remarks: []
    };
    const totalPrice = parseNumber(row['Total Harga']);
    current.quantity += quantity;
    current.priceTotal += totalPrice > 0
      ? totalPrice
      : quantity * parseNumber(row['Harga Satuan']);
    if (row.Keterangan) current.remarks.push(String(row.Keterangan).trim());
    expected.set(key, current);
  }
  return { expected, unresolved };
}

async function main() {
  const workbook = xlsx.readFile(workbookPath, { cellDates: true });
  const [warehouses, units, categories, existingItems, existingInventories, existingTransactions, existingDetails] = await Promise.all([
    loadAll('warehouses', 'id, name, code'),
    loadAll('operational_units', 'id, unit_name, warehouse_id'),
    loadAll('item_categories', 'id, name'),
    loadAll('items', 'id, item_code, standard_price'),
    loadAll('inventories', 'warehouse_id, item_id'),
    loadAll('transactions', 'id, doc_number, doc_type'),
    loadAll('transaction_items', 'transaction_id, item_id, quantity, unit_price, item_index')
  ]);

  const warehouseIds = new Map(warehouses.flatMap(row => [
    [normalize(row.name), row.id],
    [normalize(row.code), row.id]
  ]));
  const unitIds = new Map(units.map(row => [normalize(row.unit_name), row.id]));
  const categoryIds = new Map(categories.map(row => [normalize(row.name), row.id]));
  const catalog = buildItemCatalog(workbook);
  const itemIds = new Map(existingItems.map(row => [normalize(row.item_code), row.id]));
  const missingItems = [...catalog.values()]
    .filter(row => !itemIds.has(normalize(row.item_code)));
  const preflightItemIds = new Map(itemIds);
  for (const row of missingItems) {
    preflightItemIds.set(normalize(row.item_code), `pending:${normalize(row.item_code)}`);
  }

  const missingCategories = [...new Set(missingItems.map(row => row.category_name).filter(Boolean))]
    .filter(name => !categoryIds.has(normalize(name)))
    .map(name => ({ name }));

  const existingPairs = new Set(existingInventories.map(row => `${row.warehouse_id}|${row.item_id}`));
  const stockPreflight = buildStockRows(workbook, warehouseIds, preflightItemIds, existingPairs);

  const existingDocumentNumbers = new Set(existingTransactions.map(row => row.doc_number));
  const transactionDocNumbers = new Map(existingTransactions.map(row => [row.doc_number, row.doc_type]));
  const tug81 = collectTug81Rows(workbook, warehouseIds, unitIds, preflightItemIds, existingDocumentNumbers);
  const tug81Conflicts = tug81.headers.filter(row =>
    transactionDocNumbers.has(row.doc_number) &&
    transactionDocNumbers.get(row.doc_number) !== row.doc_type
  );
  const transactionIds = new Map(existingTransactions.map(row => [row.id, row]));
  const detailTotals = new Map();
  const itemIndexes = new Map();
  for (const detail of existingDetails) {
    const transaction = transactionIds.get(detail.transaction_id);
    if (!transaction) continue;
    const key = `${transaction.doc_number}|${detail.item_id}`;
    const current = detailTotals.get(key) || { quantity: 0, priceTotal: 0 };
    current.quantity += parseNumber(detail.quantity);
    current.priceTotal += parseNumber(detail.quantity) * parseNumber(detail.unit_price);
    detailTotals.set(key, current);
    itemIndexes.set(transaction.id, Math.max(itemIndexes.get(transaction.id) || 0, Number(detail.item_index) || 0));
  }

  const txByDoc = new Map(existingTransactions.map(row => [row.doc_number, row]));
  const tug34Preflight = collectTug34Expected(workbook, preflightItemIds);
  const tug34MissingQty = [];
  const tug34DocConflicts = [];
  for (const expected of tug34Preflight.expected.values()) {
    const transaction = txByDoc.get(expected.docNumber);
    if (!transaction || transaction.doc_type !== 'TUG3_4_PENERIMAAN') {
      tug34DocConflicts.push(`Dokumen penerimaan tidak ditemukan: ${expected.docNumber}`);
      continue;
    }
    const actual = detailTotals.get(`${expected.docNumber}|${expected.itemId}`) || { quantity: 0 };
    const difference = Number((expected.quantity - actual.quantity).toFixed(2));
    if (difference > 0) tug34MissingQty.push({ ...expected, quantity: difference, transactionId: transaction.id });
  }

  const tug9Preflight = collectTug9Expected(workbook, preflightItemIds);
  const tug9MissingQty = [];
  for (const expected of tug9Preflight.expected.values()) {
    const transaction = txByDoc.get(expected.docNumber);
    if (!transaction || transaction.doc_type !== 'TUG9_PEMAKAIAN') continue;
    const actual = detailTotals.get(`${expected.docNumber}|${expected.itemId}`) || { quantity: 0 };
    const difference = Number((expected.quantity - actual.quantity).toFixed(2));
    if (difference > 0) tug9MissingQty.push({ ...expected, quantity: difference, transactionId: transaction.id });
  }

  const preflightProblems = [
    ...stockPreflight.unresolved,
    ...tug81.unresolved,
    ...tug34Preflight.unresolved,
    ...tug34DocConflicts,
    ...tug9Preflight.unresolved,
    ...tug81Conflicts.map(row => `Nomor dokumen sudah dipakai tipe lain: ${row.doc_number}`)
  ];

  const report = {
    mode: applyChanges ? 'APPLY' : 'DRY RUN',
    workbook: path.basename(workbookPath),
    plannedAdds: {
      itemCategories: missingCategories.length,
      items: missingItems.length,
      inventoryRows: stockPreflight.rows.length,
      tug34DetailCorrections: tug34MissingQty.length,
      tug81Headers: tug81.headers.length,
      tug81ItemGroups: tug81.itemTotals.size,
      tug9QuantityCorrections: tug9MissingQty.length
    },
    unresolvedCount: preflightProblems.length,
    unresolvedExamples: preflightProblems.slice(0, 20)
  };
  console.log(JSON.stringify(report, null, 2));

  if (preflightProblems.length) {
    throw new Error('Preflight gagal; tidak ada perubahan ditulis.');
  }
  if (!applyChanges) {
    console.log('Dry run selesai. Jalankan ulang dengan --apply untuk menulis hanya data yang belum ada.');
    return;
  }

  if (missingCategories.length) {
    await writeBatches('item_categories', missingCategories);
  }
  const refreshedCategories = await loadAll('item_categories', 'id, name');
  const refreshedCategoryIds = new Map(refreshedCategories.map(row => [normalize(row.name), row.id]));
  const itemPayload = missingItems.map(row => ({
    item_code: row.item_code,
    name: row.name,
    category_id: row.category_name ? refreshedCategoryIds.get(normalize(row.category_name)) || null : null,
    unit_of_measure: row.unit_of_measure,
    barcode: row.barcode,
    item_group: row.item_group,
    manufacturer: row.manufacturer,
    standard_price: row.standard_price,
    last_eval_price: row.last_eval_price,
    last_purchase_price: row.last_purchase_price,
    qr_code_url: row.qr_code_url
  }));
  if (itemPayload.length) await writeBatches('items', itemPayload);

  const refreshedItems = await loadAll('items', 'id, item_code, standard_price');
  const refreshedItemIds = new Map(refreshedItems.map(row => [normalize(row.item_code), row.id]));
  const refreshedInventories = await loadAll('inventories', 'warehouse_id, item_id');
  const refreshedPairs = new Set(refreshedInventories.map(row => `${row.warehouse_id}|${row.item_id}`));
  const refreshedStock = buildStockRows(workbook, warehouseIds, refreshedItemIds, refreshedPairs);
  if (refreshedStock.unresolved.length) throw new Error(`Stok belum dapat disinkronkan: ${refreshedStock.unresolved[0]}`);
  if (refreshedStock.rows.length) await writeBatches('inventories', refreshedStock.rows);

  const currentTransactions = await loadAll('transactions', 'id, doc_number, doc_type');
  const currentDocNumbers = new Set(currentTransactions.map(row => row.doc_number));
  const currentTxByDoc = new Map(currentTransactions.map(row => [row.doc_number, row]));
  const currentTug81 = collectTug81Rows(workbook, warehouseIds, unitIds, refreshedItemIds, currentDocNumbers);
  if (currentTug81.unresolved.length) throw new Error(`TUG81 belum dapat dimigrasikan: ${currentTug81.unresolved[0]}`);
  if (currentTug81.headers.length) await writeBatches('transactions', currentTug81.headers);

  const insertedTransactions = await loadAll('transactions', 'id, doc_number, doc_type');
  const insertedTxByDoc = new Map(insertedTransactions.map(row => [row.doc_number, row]));
  const currentDetails = await loadAll('transaction_items', 'transaction_id, item_id, quantity, unit_price, item_index');
  const currentTxById = new Map(insertedTransactions.map(row => [row.id, row]));
  const actualTotals = new Map();
  const maxIndexes = new Map();
  for (const detail of currentDetails) {
    const tx = currentTxById.get(detail.transaction_id);
    if (!tx) continue;
    const key = `${tx.doc_number}|${detail.item_id}`;
    const current = actualTotals.get(key) || { quantity: 0, priceTotal: 0 };
    current.quantity += parseNumber(detail.quantity);
    current.priceTotal += parseNumber(detail.quantity) * parseNumber(detail.unit_price);
    actualTotals.set(key, current);
    maxIndexes.set(tx.id, Math.max(maxIndexes.get(tx.id) || 0, Number(detail.item_index) || 0));
  }

  const tug81Items = [];
  const tug34Items = [];
  const unitPriceFallbacks = [];
  const currentTug34 = collectTug34Expected(workbook, refreshedItemIds);
  for (const expected of currentTug34.expected.values()) {
    const tx = insertedTxByDoc.get(expected.docNumber);
    if (!tx || tx.doc_type !== 'TUG3_4_PENERIMAAN') continue;
    const key = `${expected.docNumber}|${expected.itemId}`;
    const actual = actualTotals.get(key) || { quantity: 0 };
    const missingQuantity = Number((expected.quantity - actual.quantity).toFixed(2));
    if (missingQuantity <= 0) continue;
    const item = refreshedItems.find(row => row.id === expected.itemId);
    const sourceUnitPrice = expected.priceTotal > 0 && expected.quantity > 0
      ? expected.priceTotal / expected.quantity
      : parseNumber(item?.standard_price);
    const unitPrice = safeUnitPrice(sourceUnitPrice, item?.standard_price);
    if (unitPrice !== sourceUnitPrice) unitPriceFallbacks.push(expected.docNumber);
    const nextIndex = (maxIndexes.get(tx.id) || 0) + 1;
    maxIndexes.set(tx.id, nextIndex);
    tug34Items.push({
      transaction_id: tx.id,
      item_id: expected.itemId,
      item_index: nextIndex,
      quantity: missingQuantity,
      unit_price: unitPrice,
      condition: 'BAIK',
      remarks: expected.remarks.join('; ').slice(0, 500) || null
    });
  }

  for (const [key, expected] of currentTug81.itemTotals) {
    const [docNumber] = key.split('|');
    const tx = insertedTxByDoc.get(docNumber);
    if (!tx || tx.doc_type !== 'TUG81_MUTASI_MASUK') continue;
    const actual = actualTotals.get(key) || { quantity: 0 };
    const missingQuantity = Number((expected.quantity - actual.quantity).toFixed(2));
    if (missingQuantity <= 0) continue;
    const sourcePrice = expected.quantity > 0 ? expected.unitPriceTotal / expected.quantity : 0;
    const item = refreshedItems.find(row => row.id === expected.itemId);
    const price = safeUnitPrice(sourcePrice, item?.standard_price);
    if (price !== sourcePrice) unitPriceFallbacks.push(docNumber);
    const nextIndex = (maxIndexes.get(tx.id) || 0) + 1;
    maxIndexes.set(tx.id, nextIndex);
    tug81Items.push({
      transaction_id: tx.id,
      item_id: expected.itemId,
      item_index: nextIndex,
      quantity: missingQuantity,
      unit_price: price,
      condition: 'BAIK',
      remarks: expected.remarks.join('; ').slice(0, 500) || null
    });
  }

  const currentTug9 = collectTug9Expected(workbook, refreshedItemIds);
  const tug9Items = [];
  for (const expected of currentTug9.expected.values()) {
    const tx = insertedTxByDoc.get(expected.docNumber);
    if (!tx || tx.doc_type !== 'TUG9_PEMAKAIAN') continue;
    const key = `${expected.docNumber}|${expected.itemId}`;
    const actual = actualTotals.get(key) || { quantity: 0, priceTotal: 0 };
    const missingQuantity = Number((expected.quantity - actual.quantity).toFixed(2));
    if (missingQuantity <= 0) continue;
    const item = refreshedItems.find(row => row.id === expected.itemId);
    const sourceUnitPrice = expected.priceTotal > 0 && expected.quantity > 0
      ? expected.priceTotal / expected.quantity
      : parseNumber(item?.standard_price);
    const unitPrice = safeUnitPrice(sourceUnitPrice, item?.standard_price);
    if (unitPrice !== sourceUnitPrice) unitPriceFallbacks.push(expected.docNumber);
    const nextIndex = (maxIndexes.get(tx.id) || 0) + 1;
    maxIndexes.set(tx.id, nextIndex);
    tug9Items.push({
      transaction_id: tx.id,
      item_id: expected.itemId,
      item_index: nextIndex,
      quantity: missingQuantity,
      unit_price: unitPrice,
      condition: 'BAIK',
      remarks: expected.remarks.join('; ').slice(0, 500) || null
    });
  }

  if (tug34Items.length) {
    for (let offset = 0; offset < tug34Items.length; offset += 100) {
      const { error } = await supabase.from('transaction_items').insert(tug34Items.slice(offset, offset + 100));
      if (error) throw new Error(`Gagal memperbaiki detail TUG3/4: ${error.message}`);
    }
  }
  if (tug81Items.length) {
    for (let offset = 0; offset < tug81Items.length; offset += 100) {
      const { error } = await supabase.from('transaction_items').insert(tug81Items.slice(offset, offset + 100));
      if (error) throw new Error(`Gagal menulis detail TUG81: ${error.message}`);
    }
  }
  if (tug9Items.length) {
    for (let offset = 0; offset < tug9Items.length; offset += 100) {
      const { error } = await supabase.from('transaction_items').insert(tug9Items.slice(offset, offset + 100));
      if (error) throw new Error(`Gagal memperbaiki detail TUG9: ${error.message}`);
    }
  }

  console.log(JSON.stringify({
    completed: true,
    insertedItemCategories: missingCategories.length,
    insertedItems: itemPayload.length,
    insertedInventoryRows: refreshedStock.rows.length,
    insertedTug34DetailCorrections: tug34Items.length,
    insertedTug81Headers: currentTug81.headers.length,
    insertedTug81ItemGroups: tug81Items.length,
    insertedTug9QuantityCorrections: tug9Items.length,
    unitPriceFallbacks: unitPriceFallbacks.length
  }, null, 2));
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
