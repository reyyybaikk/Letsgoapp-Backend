const ExcelJS = require('exceljs');
const path = require('path');
const supabase = require('./Backend_LetsGoApp/config/supabase');

const EXCEL_PATH = path.resolve(__dirname, 'Lets Go (Monitoring) 2026.xlsx');

function cleanVal(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object' && v.text) return String(v.text).trim();
  if (typeof v === 'object' && v.result) return String(v.result).trim();
  return String(v).trim();
}

function parseNum(v) {
  if (v === null || v === undefined) return 0;
  if (typeof v === 'object' && v.result !== undefined) v = v.result;
  let s = String(v).replace(/[^0-9.-]+/g, '');
  let n = parseFloat(s);
  return isNaN(n) ? 0 : n;
}

function excelDateToISO(v) {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString().split('T')[0];
  let n = parseFloat(v);
  if (!isNaN(n) && n > 20000 && n < 80000) {
    let date = new Date(Math.round((n - 25569) * 86400 * 1000));
    return date.toISOString().split('T')[0];
  }
  let str = String(v).trim();
  let parts = str.split(/[-/]/);
  if (parts.length === 3) {
    if (parts[0].length === 4) return `${parts[0]}-${parts[1].padStart(2, '0')}-${parts[2].padStart(2, '0')}`;
    if (parts[2].length === 4) return `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
  }
  return null;
}

async function runMigration() {
  console.log('Loading workbook:', EXCEL_PATH);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(EXCEL_PATH);
  console.log('Workbook loaded successfully!');

  // ==========================================
  // 1. MASTER WAREHOUSES
  // ==========================================
  console.log('--- Migrating Warehouses ---');
  const warehouseList = [
    { code: 'UP_KAL2', name: 'Unit Pelaksana Kalimantan 2', type: 'UNIT_PELAKSANA' },
    { code: 'UL_BJM', name: 'Unit Layanan Banjarmasin', type: 'UNIT_LAYANAN' },
    { code: 'UL_BRB', name: 'Unit Layanan Barabai', type: 'UNIT_LAYANAN' },
    { code: 'UL_KPS', name: 'Unit Layanan Kuala Kapuas', type: 'UNIT_LAYANAN' },
    { code: 'UL_PKY', name: 'Unit Layanan Palangka Raya', type: 'UNIT_LAYANAN' },
    { code: 'UL_PKN', name: 'Unit Layanan Pangkalan Bun', type: 'UNIT_LAYANAN' },
    { code: 'GUDANG_TRANS', name: 'Gudang Transit', type: 'SUB_GUDANG' }
  ];

  const warehouseMap = {}; // name -> id
  for (const wh of warehouseList) {
    const { data, error } = await supabase
      .from('warehouses')
      .upsert(wh, { onConflict: 'code' })
      .select('id, name')
      .single();
    if (error) console.error('Error warehouse:', error.message);
    else {
      warehouseMap[wh.name] = data.id;
      warehouseMap[wh.code] = data.id;
    }
  }

  // ==========================================
  // 2. WAREHOUSE TIKOR / COORDINATES
  // ==========================================
  console.log('--- Migrating Coordinates ---');
  const tikorSheet = workbook.getWorksheet('Database Tikor');
  if (tikorSheet) {
    const tikorRows = [];
    tikorSheet.eachRow((row, rowNumber) => {
      if (rowNumber > 1) {
        const unitName = cleanVal(row.getCell(1).value);
        const coordStr = cleanVal(row.getCell(3).value);
        if (coordStr && coordStr.includes(',')) {
          const [latStr, lngStr] = coordStr.split(',');
          const lat = parseFloat(latStr.trim());
          const lng = parseFloat(lngStr.trim());
          const whId = warehouseMap[unitName];
          if (whId && !isNaN(lat) && !isNaN(lng)) {
            tikorRows.push({
              warehouse_id: whId,
              latitude: lat,
              longitude: lng,
              address_notes: cleanVal(row.getCell(2).value) || unitName
            });
          }
        }
      }
    });
    if (tikorRows.length > 0) {
      await supabase.from('warehouse_locations').delete().neq('id', '00000000-0000-0000-0000-000000000000');
      await supabase.from('warehouse_locations').insert(tikorRows);
      console.log(`Inserted ${tikorRows.length} coordinates.`);
    }
  }

  // ==========================================
  // 3. OPERATIONAL UNITS
  // ==========================================
  console.log('--- Migrating Operational Units ---');
  const unitSheet = workbook.getWorksheet('Database Unit');
  const unitMap = {}; // unit_name -> id
  if (unitSheet) {
    const unitSet = new Set();
    const opUnits = [];
    unitSheet.eachRow((row, rowNumber) => {
      if (rowNumber > 1) {
        const whName = cleanVal(row.getCell(1).value);
        const uName = cleanVal(row.getCell(2).value);
        const job = cleanVal(row.getCell(3).value);
        const func = cleanVal(row.getCell(4).value);
        if (uName && !unitSet.has(uName)) {
          unitSet.add(uName);
          opUnits.push({
            warehouse_id: warehouseMap[whName] || null,
            unit_name: uName,
            job_type: job,
            function_name: func
          });
        }
      }
    });
    if (opUnits.length > 0) {
      const { data } = await supabase.from('operational_units').upsert(opUnits, { onConflict: 'unit_name', ignoreDuplicates: true }).select('id, unit_name');
      if (data) data.forEach(u => unitMap[u.unit_name] = u.id);
      console.log(`Migrated ${opUnits.length} operational units.`);
    }
  }

  // ==========================================
  // 4. ROLES & USERS
  // ==========================================
  console.log('--- Migrating Roles & Users ---');
  const defaultRoles = [
    { role_key: 'admin', name: 'Administrator', permissions: ['all'] },
    { role_key: 'manager', name: 'Manager Unit', permissions: ['dashboard', 'approval', 'monitoring'] },
    { role_key: 'pic_gudang', name: 'PIC Gudang', permissions: ['dashboard', 'penerimaan', 'pengeluaran', 'persediaan', 'opname'] },
    { role_key: 'pemeriksa', name: 'Tim Pemeriksa', permissions: ['pemeriksaan', 'verifikasi'] },
    { role_key: 'lapangan', name: 'Petugas Lapangan', permissions: ['permintaan', 'return'] }
  ];
  const roleMap = {};
  for (const r of defaultRoles) {
    const { data } = await supabase.from('roles').upsert(r, { onConflict: 'role_key' }).select('id, role_key').single();
    if (data) roleMap[data.role_key] = data.id;
  }

  const userSheet = workbook.getWorksheet('User Manager');
  if (userSheet) {
    const users = [];
    userSheet.eachRow((row, rowNumber) => {
      if (rowNumber > 1) {
        const uName = cleanVal(row.getCell(1).value);
        const pwd = cleanVal(row.getCell(2).value);
        const role = cleanVal(row.getCell(3).value).toLowerCase();
        const whName = cleanVal(row.getCell(5).value);
        if (uName) {
          users.push({
            username: uName,
            password_hash: pwd, // Disimpan untuk verifikasi awal
            full_name: uName,
            role_id: roleMap[role] || roleMap['admin'],
            primary_warehouse_id: warehouseMap[whName] || null
          });
        }
      }
    });
    if (users.length > 0) {
      await supabase.from('users').upsert(users, { onConflict: 'username' });
      console.log(`Migrated ${users.length} users.`);
    }
  }

  // ==========================================
  // 5. PIC GUDANG, PEMERIKSA & MANAGERS
  // ==========================================
  console.log('--- Migrating Warehouse Officers ---');
  const officers = [];
  const picSheet = workbook.getWorksheet('Database PIC Gudang');
  if (picSheet) {
    picSheet.eachRow((row, rowNumber) => {
      if (rowNumber > 1) {
        const wh = cleanVal(row.getCell(1).value);
        const hp = cleanVal(row.getCell(2).value);
        const pic = cleanVal(row.getCell(3).value);
        const wag = cleanVal(row.getCell(4).value);
        if (pic && warehouseMap[wh]) {
          officers.push({
            warehouse_id: warehouseMap[wh],
            officer_name: pic,
            role_title: 'PIC Gudang',
            position_type: 'PIC_GUDANG',
            phone_number: hp,
            wag_group: wag
          });
        }
      }
    });
  }

  const pemeriksaSheet = workbook.getWorksheet('Database Pemeriksa');
  if (pemeriksaSheet) {
    pemeriksaSheet.eachRow((row, rowNumber) => {
      if (rowNumber > 1) {
        const wh = cleanVal(row.getCell(1).value);
        const func = cleanVal(row.getCell(2).value);
        const rank = cleanVal(row.getCell(3).value);
        const jab = cleanVal(row.getCell(4).value);
        const pem = cleanVal(row.getCell(5).value);
        const hp = cleanVal(row.getCell(6).value);
        if (pem && warehouseMap[wh]) {
          officers.push({
            warehouse_id: warehouseMap[wh],
            officer_name: pem,
            role_title: jab,
            position_type: 'PEMERIKSA',
            phone_number: hp,
            function_category: func,
            role_rank: rank
          });
        }
      }
    });
  }
  if (officers.length > 0) {
    await supabase.from('warehouse_officers').insert(officers);
    console.log(`Inserted ${officers.length} officers/pemeriksa.`);
  }

  // ==========================================
  // 6. MASTER VENDORS
  // ==========================================
  console.log('--- Migrating Vendors ---');
  const vendorSheet = workbook.getWorksheet('Database Mitra');
  const vendorMap = {};
  if (vendorSheet) {
    const vList = [];
    vendorSheet.eachRow((row, rowNumber) => {
      if (rowNumber > 1) {
        const vName = cleanVal(row.getCell(1).value);
        if (vName && !vList.includes(vName)) vList.push(vName);
      }
    });
    for (const vName of vList) {
      const { data } = await supabase.from('vendors').upsert({ name: vName }, { onConflict: 'name' }).select('id, name').single();
      if (data) vendorMap[data.name] = data.id;
    }
    console.log(`Migrated ${vList.length} vendors.`);
  }

  // ==========================================
  // 7. MASTER BARANG & KATALOG
  // ==========================================
  console.log('--- Migrating Items & Categories ---');
  const barangSheet = workbook.getWorksheet('Database Barang');
  const hargaSheet = workbook.getWorksheet('Daftar Harga Barang');

  const catMap = {};
  const itemMap = {}; // item_code -> id
  const itemsDict = {}; // item_code -> object

  // 7a. Baca sheet Daftar Harga Barang
  if (hargaSheet) {
    hargaSheet.eachRow((row, rowNumber) => {
      if (rowNumber > 1) {
        const code = cleanVal(row.getCell(1).value);
        const desc = cleanVal(row.getCell(2).value);
        const barcode = cleanVal(row.getCell(4).value);
        const group = cleanVal(row.getCell(5).value);
        const mfg = cleanVal(row.getCell(6).value);
        const uom = cleanVal(row.getCell(7).value) || 'pcs';
        const evalPrice = parseNum(row.getCell(8).value);
        const purPrice = parseNum(row.getCell(9).value);

        if (code && code !== '') {
          itemsDict[code] = {
            item_code: code,
            name: desc || code,
            unit_of_measure: uom,
            barcode: barcode || null,
            item_group: group || null,
            manufacturer: mfg || null,
            standard_price: purPrice || evalPrice || 0,
            last_eval_price: evalPrice,
            last_purchase_price: purPrice
          };
        }
      }
    });
  }

  // 7b. Baca sheet Database Barang (timpa/lengkapi detail QR dan link)
  if (barangSheet) {
    barangSheet.eachRow((row, rowNumber) => {
      if (rowNumber > 1) {
        const cat = cleanVal(row.getCell(1).value);
        const code = cleanVal(row.getCell(2).value);
        const desc = cleanVal(row.getCell(3).value);
        const uom = cleanVal(row.getCell(4).value) || 'unit';
        const price = parseNum(row.getCell(5).value);
        const qr = cleanVal(row.getCell(7).value);

        if (code && code !== '') {
          if (!itemsDict[code]) {
            itemsDict[code] = {
              item_code: code,
              name: desc || code,
              unit_of_measure: uom,
              standard_price: price,
              qr_code_url: qr || null,
              category_name: cat
            };
          } else {
            itemsDict[code].name = desc || itemsDict[code].name;
            itemsDict[code].unit_of_measure = uom || itemsDict[code].unit_of_measure;
            if (price > 0) itemsDict[code].standard_price = price;
            if (qr) itemsDict[code].qr_code_url = qr;
            itemsDict[code].category_name = cat;
          }
        }
      }
    });
  }

  // Buat Categories
  const allCategories = [...new Set(Object.values(itemsDict).map(i => i.category_name).filter(Boolean))];
  for (const c of allCategories) {
    const { data } = await supabase.from('item_categories').upsert({ name: c }, { onConflict: 'name' }).select('id, name').single();
    if (data) catMap[data.name] = data.id;
  }

  // Batch insert items (per 500)
  const itemsToInsert = Object.values(itemsDict).map(it => ({
    item_code: it.item_code,
    name: it.name,
    category_id: catMap[it.category_name] || null,
    unit_of_measure: it.unit_of_measure,
    barcode: it.barcode || null,
    item_group: it.item_group || null,
    manufacturer: it.manufacturer || null,
    standard_price: it.standard_price || 0,
    last_eval_price: it.last_eval_price || 0,
    last_purchase_price: it.last_purchase_price || 0,
    qr_code_url: it.qr_code_url || null
  }));

  console.log(`Total unique items found: ${itemsToInsert.length}. Uploading in batches...`);
  const BATCH_SIZE = 500;
  for (let i = 0; i < itemsToInsert.length; i += BATCH_SIZE) {
    const batch = itemsToInsert.slice(i, i + BATCH_SIZE);
    const { data, error } = await supabase.from('items').upsert(batch, { onConflict: 'item_code' }).select('id, item_code');
    if (error) console.error('Batch error items:', error.message);
    else {
      data.forEach(d => itemMap[d.item_code] = d.id);
      process.stdout.write(`Uploaded items: ${Math.min(i + BATCH_SIZE, itemsToInsert.length)} / ${itemsToInsert.length}\r`);
    }
  }
  console.log('\nItems migration completed!');

  // ==========================================
  // 8. MASTER KONTRAK (KR & SPK)
  // ==========================================
  console.log('--- Migrating Contracts (KR & SPK) ---');
  const contractMap = {};
  const krSheet = workbook.getWorksheet('Database KR');
  if (krSheet) {
    const krList = [];
    krSheet.eachRow((row, rowNumber) => {
      if (rowNumber > 1) {
        const noKR = cleanVal(row.getCell(2).value);
        const whName = cleanVal(row.getCell(3).value);
        const vName = cleanVal(row.getCell(4).value);
        const bidang = cleanVal(row.getCell(5).value);
        const tglAcc = excelDateToISO(row.getCell(6).value);
        const status = cleanVal(row.getCell(9).value);
        const total = parseNum(row.getCell(16).value);
        if (noKR) {
          krList.push({
            contract_number: noKR,
            contract_type: 'KR',
            vendor_id: vendorMap[vName] || null,
            warehouse_id: warehouseMap[whName] || null,
            division: bidang,
            vendor_acc_date: tglAcc,
            status: status,
            total_amount: total
          });
        }
      }
    });
    if (krList.length > 0) {
      const { data } = await supabase.from('contracts').upsert(krList, { onConflict: 'contract_number' }).select('id, contract_number');
      if (data) data.forEach(c => contractMap[c.contract_number] = c.id);
      console.log(`Migrated ${krList.length} KR contracts.`);
    }
  }

  const spkSheet = workbook.getWorksheet('Database SPK');
  if (spkSheet) {
    const spkList = [];
    spkSheet.eachRow((row, rowNumber) => {
      if (rowNumber > 1) {
        const noSPK = cleanVal(row.getCell(2).value);
        const whName = cleanVal(row.getCell(3).value);
        const vName = cleanVal(row.getCell(4).value);
        const bidang = cleanVal(row.getCell(5).value);
        const tglSPK = excelDateToISO(row.getCell(7).value);
        const status = cleanVal(row.getCell(10).value);
        const total = parseNum(row.getCell(17).value);
        if (noSPK) {
          spkList.push({
            contract_number: noSPK,
            contract_type: 'SPK',
            vendor_id: vendorMap[vName] || null,
            warehouse_id: warehouseMap[whName] || null,
            division: bidang,
            contract_date: tglSPK,
            status: status,
            total_amount: total
          });
        }
      }
    });
    if (spkList.length > 0) {
      const { data } = await supabase.from('contracts').upsert(spkList, { onConflict: 'contract_number' }).select('id, contract_number');
      if (data) data.forEach(c => contractMap[c.contract_number] = c.id);
      console.log(`Migrated ${spkList.length} SPK contracts.`);
    }
  }

  // ==========================================
  // 9. SNAPSHOT STOK INVENTORIES TIAP UNIT
  // ==========================================
  console.log('--- Migrating Current Inventories per Warehouse ---');
  const unitSheets = [
    { name: 'Unit Pelaksana Kalimantan 2', whKey: 'Unit Pelaksana Kalimantan 2' },
    { name: 'Unit Layanan Banjarmasin', whKey: 'Unit Layanan Banjarmasin' },
    { name: 'Unit Layanan Barabai', whKey: 'Unit Layanan Barabai' },
    { name: 'Unit Layanan Kuala Kapuas', whKey: 'Unit Layanan Kuala Kapuas' },
    { name: 'Unit Layanan Palangka Raya', whKey: 'Unit Layanan Palangka Raya' },
    { name: 'Unit Layanan Pangkalan Bun', whKey: 'Unit Layanan Pangkalan Bun' }
  ];

  for (const us of unitSheets) {
    const ws = workbook.getWorksheet(us.name);
    const whId = warehouseMap[us.whKey];
    if (ws && whId) {
      const invList = [];
      ws.eachRow((row, rowNumber) => {
        if (rowNumber > 1) {
          const itemCode = cleanVal(row.getCell(3).value);
          const initialStock = parseNum(row.getCell(6).value);
          const finalStock = parseNum(row.getCell(10).value);
          const physicalStock = parseNum(row.getCell(11).value);
          const safety = parseNum(row.getCell(14).value);
          const notes = cleanVal(row.getCell(15).value);

          const itId = itemMap[itemCode];
          if (itId) {
            invList.push({
              warehouse_id: whId,
              item_id: itId,
              initial_stock: initialStock,
              current_stock: finalStock,
              physical_stock: physicalStock,
              safety_stock: safety,
              notes: notes || null
            });
          }
        }
      });
      if (invList.length > 0) {
        for (let j = 0; j < invList.length; j += BATCH_SIZE) {
          const b = invList.slice(j, j + BATCH_SIZE);
          await supabase.from('inventories').upsert(b, { onConflict: 'warehouse_id,item_id' });
        }
        console.log(`Inserted ${invList.length} stock items for ${us.name}`);
      }
    }
  }

  // ==========================================
  // 10. TRANSAKSI (TUG 4 / PENERIMAAN)
  // ==========================================
  console.log('--- Migrating Transactions (Penerimaan / TUG4) ---');
  const penSheet = workbook.getWorksheet('Penerimaan');
  if (penSheet) {
    const txMap = {}; // doc_number -> { header, items: [] }
    penSheet.eachRow((row, rowNumber) => {
      if (rowNumber > 1) {
        const noTug = cleanVal(row.getCell(1).value);
        if (!noTug) return;
        const fullDocNo = `TUG4-${noTug.padStart(5, '0')}`;
        const whName = cleanVal(row.getCell(2).value);
        const tgl = excelDateToISO(row.getCell(3).value) || new Date().toISOString().split('T')[0];
        const vName = cleanVal(row.getCell(4).value);
        const itemCode = cleanVal(row.getCell(10).value);
        const qty = parseNum(row.getCell(12).value);
        const price = parseNum(row.getCell(14).value);
        const photo = cleanVal(row.getCell(17).value);
        const sj = cleanVal(row.getCell(18).value);
        const pdfTug4 = cleanVal(row.getCell(20).value);

        if (!txMap[fullDocNo]) {
          txMap[fullDocNo] = {
            doc_number: fullDocNo,
            doc_type: 'TUG3_4_PENERIMAAN',
            transaction_date: tgl,
            target_warehouse_id: warehouseMap[whName] || null,
            vendor_id: vendorMap[vName] || null,
            photo_delivery_order_url: sj || null,
            pdf_tug_doc_url: pdfTug4 || null,
            status: 'COMPLETED',
            items: []
          };
        }
        const itId = itemMap[itemCode];
        if (itId) {
          txMap[fullDocNo].items.push({
            item_id: itId,
            quantity: qty,
            unit_price: price,
            item_photo_url: photo || null
          });
        }
      }
    });

    const txKeys = Object.keys(txMap);
    console.log(`Found ${txKeys.length} Penerimaan transactions.`);
    for (const key of txKeys) {
      const tx = txMap[key];
      const { data, error } = await supabase
        .from('transactions')
        .upsert({
          doc_number: tx.doc_number,
          doc_type: tx.doc_type,
          transaction_date: tx.transaction_date,
          target_warehouse_id: tx.target_warehouse_id,
          vendor_id: tx.vendor_id,
          photo_delivery_order_url: tx.photo_delivery_order_url,
          pdf_tug_doc_url: tx.pdf_tug_doc_url,
          status: tx.status
        }, { onConflict: 'doc_number' })
        .select('id')
        .single();

      if (data && tx.items.length > 0) {
        const itemsToSave = tx.items.map((it, idx) => ({
          transaction_id: data.id,
          item_id: it.item_id,
          item_index: idx + 1,
          quantity: it.quantity,
          unit_price: it.unit_price,
          item_photo_url: it.item_photo_url
        }));
        await supabase.from('transaction_items').delete().eq('transaction_id', data.id);
        await supabase.from('transaction_items').insert(itemsToSave);
      }
    }
    console.log('Penerimaan transactions migrated successfully!');
  }

  // ==========================================
  // 11. TRANSAKSI (TUG 8 / MUTASI & TUG 9 / PEMAKAIAN)
  // ==========================================
  console.log('--- Migrating Transactions (Mutasi & Pemakaian) ---');
  const mutSheet = workbook.getWorksheet('TransferMutasi');
  if (mutSheet) {
    const txMap = {};
    mutSheet.eachRow((row, rowNumber) => {
      if (rowNumber > 1) {
        const noTug = cleanVal(row.getCell(1).value);
        if (!noTug) return;
        const fullDocNo = `TUG8-${noTug.padStart(5, '0')}`;
        const tgl = excelDateToISO(row.getCell(2).value) || new Date().toISOString().split('T')[0];
        const whName = cleanVal(row.getCell(3).value);
        const dasar = cleanVal(row.getCell(4).value);
        const keUnit = cleanVal(row.getCell(5).value);
        const work = cleanVal(row.getCell(6).value);
        const func = cleanVal(row.getCell(7).value);
        const diserahkan = cleanVal(row.getCell(8).value);
        const penerima = cleanVal(row.getCell(9).value);
        const itemCode = cleanVal(row.getCell(11).value);
        const qty = parseNum(row.getCell(13).value);
        const price = parseNum(row.getCell(15).value);
        const pdf = cleanVal(row.getCell(19).value);

        if (!txMap[fullDocNo]) {
          txMap[fullDocNo] = {
            doc_number: fullDocNo,
            doc_type: 'TUG8_MUTASI_KELUAR',
            transaction_date: tgl,
            source_warehouse_id: warehouseMap[whName] || null,
            target_unit_id: unitMap[keUnit] || null,
            request_reference: dasar,
            work_name: work,
            function_name: func,
            handed_over_by: diserahkan,
            recipient_name: penerima,
            pdf_tug_doc_url: pdf || null,
            status: 'COMPLETED',
            items: []
          };
        }
        const itId = itemMap[itemCode];
        if (itId) {
          txMap[fullDocNo].items.push({
            item_id: itId,
            quantity: qty,
            unit_price: price
          });
        }
      }
    });

    const txKeys = Object.keys(txMap);
    console.log(`Found ${txKeys.length} TransferMutasi transactions.`);
    for (const key of txKeys) {
      const tx = txMap[key];
      const { data } = await supabase
        .from('transactions')
        .upsert({
          doc_number: tx.doc_number,
          doc_type: tx.doc_type,
          transaction_date: tx.transaction_date,
          source_warehouse_id: tx.source_warehouse_id,
          target_unit_id: tx.target_unit_id,
          request_reference: tx.request_reference,
          work_name: tx.work_name,
          function_name: tx.function_name,
          handed_over_by: tx.handed_over_by,
          recipient_name: tx.recipient_name,
          pdf_tug_doc_url: tx.pdf_tug_doc_url,
          status: tx.status
        }, { onConflict: 'doc_number' })
        .select('id')
        .single();

      if (data && tx.items.length > 0) {
        const itemsToSave = tx.items.map((it, idx) => ({
          transaction_id: data.id,
          item_id: it.item_id,
          item_index: idx + 1,
          quantity: it.quantity,
          unit_price: it.unit_price
        }));
        await supabase.from('transaction_items').delete().eq('transaction_id', data.id);
        await supabase.from('transaction_items').insert(itemsToSave);
      }
    }
  }

  console.log('\n======================================================');
  console.log('🎉 SEMUA DATA EXCEL BERHASIL DIMIGRASIKAN KE SUPABASE!');
  console.log('======================================================');
}

runMigration().catch(error => {
  console.error('Fatal Migration Error:', error);
  process.exitCode = 1;
});
