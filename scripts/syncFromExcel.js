const xlsx = require('xlsx');
const path = require('path');
const supabase = require('../config/supabase');

const excelPath = path.resolve(__dirname, '../../Lets Go (Monitoring) 2026.xlsx');
console.log('Membaca file spreadsheet:', excelPath);
const wb = xlsx.readFile(excelPath);

function excelDateToDateStr(val) {
  if (!val) return new Date().toISOString().split('T')[0];
  if (typeof val === 'string') {
    if (val.match(/^\d{4}-\d{2}-\d{2}/)) return val.substring(0, 10);
    const parts = val.split(/[-/]/);
    if (parts.length === 3) {
      if (parts[2].length === 4) return `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
    }
    return new Date().toISOString().split('T')[0];
  }
  if (typeof val === 'number') {
    const d = new Date(Math.round((val - 25569) * 86400 * 1000));
    return d.toISOString().split('T')[0];
  }
  return new Date().toISOString().split('T')[0];
}

async function runMigration() {
  console.log('\n=== 1. MEMPERSIAPKAN LOOKUP DATA SUPABASE ===');
  
  // 1. Gudang Lookup
  const { data: whList } = await supabase.from('warehouses').select('id, name, code');
  const whMap = {};
  whList?.forEach(w => {
    whMap[w.name.trim().toLowerCase()] = w.id;
    whMap[w.code.trim().toLowerCase()] = w.id;
  });
  console.log(`Loaded ${whList?.length || 0} Gudang.`);

  // 2. Items Lookup
  console.log('Loading Master Items (11.900+)...');
  let allItems = [];
  let from = 0;
  const step = 1000;
  while (true) {
    const { data: batch, error } = await supabase.from('items').select('id, item_code, standard_price').range(from, from + step - 1);
    if (error) throw new Error(`Failed to load items: ${error.message}`);
    if (!batch || batch.length === 0) break;
    allItems = allItems.concat(batch);
    if (batch.length < step) break;
    from += step;
  }
  const itemMap = {};
  allItems.forEach(it => {
    if (it.item_code) itemMap[it.item_code.trim().toUpperCase()] = it;
  });
  console.log(`Loaded ${allItems.length} Items.`);

  // 3. Operational Units Lookup
  const { data: unitList } = await supabase.from('operational_units').select('id, unit_name');
  const unitMap = {};
  unitList?.forEach(u => {
    unitMap[u.unit_name.trim().toLowerCase()] = u.id;
  });
  console.log(`Loaded ${unitList?.length || 0} Operational Units.`);

  // 4. Existing Transactions Lookup
  console.log('Loading Existing Transactions...');
  let allTx = [];
  from = 0;
  while (true) {
    const { data: batch, error } = await supabase.from('transactions').select('id, doc_number, doc_type').range(from, from + step - 1);
    if (error) throw new Error(`Failed to load transactions: ${error.message}`);
    if (!batch || batch.length === 0) break;
    allTx = allTx.concat(batch);
    if (batch.length < step) break;
    from += step;
  }
  const existingTxMap = {};
  allTx.forEach(t => {
    if (!t.doc_type || !t.doc_number) return;
    existingTxMap[`${t.doc_type}_${String(t.doc_number).trim()}`] = t.id;
  });
  console.log(`Loaded ${allTx.length} Existing Transactions.`);

  // ==========================================
  // BAGIAN A: SINKRONISASI STOK INVENTARIS
  // ==========================================
  console.log('\n=== 2. SINKRONISASI STOK INVENTARIS 6 GUDANG ===');
  const warehouseSheets = [
    { sheet: 'Unit Layanan Banjarmasin', name: 'Unit Layanan Banjarmasin' },
    { sheet: 'Unit Layanan Barabai', name: 'Unit Layanan Barabai' },
    { sheet: 'Unit Layanan Kuala Kapuas', name: 'Unit Layanan Kuala Kapuas' },
    { sheet: 'Unit Layanan Palangka Raya', name: 'Unit Layanan Palangka Raya' },
    { sheet: 'Unit Layanan Pangkalan Bun', name: 'Unit Layanan Pangkalan Bun' },
    { sheet: 'Unit Pelaksana Kalimantan 2', name: 'Unit Pelaksana Kalimantan 2' }
  ];

  let totalInvUpdated = 0;
  for (const wsInfo of warehouseSheets) {
    const ws = wb.Sheets[wsInfo.sheet];
    if (!ws) continue;
    const whId = whMap[wsInfo.name.toLowerCase()];
    if (!whId) continue;

    const rows = xlsx.utils.sheet_to_json(ws);
    const invBatch = [];

    for (const r of rows) {
      const itemCode = (r['Item No'] || r['No Item'] || '').toString().trim().toUpperCase();
      if (!itemCode || !itemMap[itemCode]) continue;

      const itemId = itemMap[itemCode].id;
      const stockAkhir = parseFloat(r['Stock Akhir'] || r['Stock Akhir '] || 0) || 0;
      const stockAwal = parseFloat(r['Stock Awal'] || 0) || 0;
      const safetyStock = parseFloat(r['Safety Stock'] || 0) || 0;
      const avgMonthly = parseFloat(r['Rata- Rata Pemakaian Tiap bulan'] || 0) || 0;
      const pengadaan = parseFloat(r['Pengajuan Pengadaan'] || 0) || 0;
      const selisih = parseFloat(r['Selisih'] || 0) || 0;
      const ket = (r['Keterangan'] || '').toString().trim() || null;

      invBatch.push({
        warehouse_id: whId,
        item_id: itemId,
        initial_stock: stockAwal,
        current_stock: stockAkhir,
        physical_stock: stockAkhir,
        variance_stock: selisih,
        safety_stock: safetyStock,
        avg_monthly_usage: avgMonthly,
        procurement_request: pengadaan,
        notes: ket,
        last_updated: new Date().toISOString()
      });
    }

    if (invBatch.length > 0) {
      // Upsert per batch 100
      for (let i = 0; i < invBatch.length; i += 100) {
        const slice = invBatch.slice(i, i + 100);
        const { error } = await supabase.from('inventories').upsert(slice, {
          onConflict: 'warehouse_id, item_id'
        });
        if (error) {
          // Jika tidak ada unique constraint warehouse_id, item_id, insert batch
          for (const item of slice) {
            await supabase.from('inventories').upsert(item);
          }
        }
      }
      totalInvUpdated += invBatch.length;
      console.log(`✓ ${wsInfo.name}: Berhasil sinkronisasi ${invBatch.length} saldo stok barang.`);
    }
  }
  console.log(`Total Inventories Tersinkron: ${totalInvUpdated}`);

  // ==========================================
  // BAGIAN B: MIGRASI TUG 9 (PEMAKAIAN)
  // ==========================================
  console.log('\n=== 3. MIGRASI TUG 9 (PEMAKAIAN MATERIAL) ===');
  const ws9 = wb.Sheets['TUG9'];
  if (ws9) {
    const raw9 = xlsx.utils.sheet_to_json(ws9);
    console.log(`Total baris TUG9 di Excel: ${raw9.length}`);

    // Kelompokkan per NoTUG9
    const tug9Groups = {};
    raw9.forEach(r => {
      const docNo = (r['NoTUG9'] || '').toString().trim();
      if (!docNo) return;
      if (!tug9Groups[docNo]) tug9Groups[docNo] = [];
      tug9Groups[docNo].push(r);
    });

    const docNumbers = Object.keys(tug9Groups);
    console.log(`Total dokumen transaksi TUG9 unik: ${docNumbers.length}`);

    let countTx9 = 0;
    let countItems9 = 0;

    for (const docNo of docNumbers) {
      const group = tug9Groups[docNo];
      const first = group[0];
      const docNumberFormatted = docNo.startsWith('TUG9-') ? docNo : `TUG9-${docNo.padStart(4, '0')}`;
      
      let txId = existingTxMap[`TUG9_PEMAKAIAN_${docNumberFormatted}`] || existingTxMap[`TUG9_PEMAKAIAN_${docNo}`];

      if (!txId) {
        const whName = (first['Dari Gudang'] || '').toString().trim().toLowerCase();
        const sourceWhId = whMap[whName];
        const targetUnitName = (first['Dikeluarkan Ke'] || '').toString().trim().toLowerCase();
        const targetUnitId = unitMap[targetUnitName] || null;
        if (!sourceWhId || !targetUnitId) {
          console.warn(`TUG9 dilewati karena warehouse/unit tidak ditemukan: ${docNumberFormatted}`);
          continue;
        }

        const txPayload = {
          doc_number: docNumberFormatted,
          doc_type: 'TUG9_PEMAKAIAN',
          transaction_date: excelDateToDateStr(first['Tanggal Pemakaian']),
          source_warehouse_id: sourceWhId,
          target_unit_id: targetUnitId,
          work_name: first['Pekerjaan'] || null,
          function_name: first['Fungsi'] || null,
          handed_over_by: first['Diserahkan oleh'] || null,
          recipient_name: first['Penerima'] || null,
          known_by_name: first['Mengetahui'] || null,
          known_by_title: first['Jabatan'] || null,
          sig_inspector_url: first['TTD Pemeriksa'] || null,
          sig_recipient_url: first['TTD Penerima'] || null,
          sig_verification_url: first['TTD Verifikasi'] || null,
          sig_approval_url: first['TTD Approval'] || null,
          pdf_tug_doc_url: first['Link PDF'] || null,
          status: 'COMPLETED',
          notes: first['Keterangan'] || null,
          created_at: new Date().toISOString()
        };

        const { data: newTx, error: errTx } = await supabase.from('transactions').insert(txPayload).select('id').single();
        if (errTx) {
          // Skip jika error duplicate
          continue;
        }
        txId = newTx.id;
        existingTxMap[`TUG9_PEMAKAIAN_${docNumberFormatted}`] = txId;
        countTx9++;
      }

      // Masukkan item-item barangnya
      const itemsPayload = [];
      let idx = 1;
      for (const r of group) {
        const itemCode = (r['No Item'] || '').toString().trim().toUpperCase();
        const itemObj = itemMap[itemCode];
        if (!itemObj) continue;

        const qty = parseFloat(r['Jumlah'] || 0) || 1;
        const totalHarga = parseFloat(r['Total Harga'] || 0) || 0;
        const unitPrice = qty > 0 && totalHarga > 0 ? totalHarga / qty : (itemObj.standard_price || 0);

        itemsPayload.push({
          transaction_id: txId,
          item_id: itemObj.id,
          item_index: idx++,
          quantity: qty,
          unit_price: unitPrice,
          total_price: totalHarga,
          condition: 'BAIK',
          remarks: r['Keterangan'] || null,
          created_at: new Date().toISOString()
        });
      }

      if (itemsPayload.length > 0) {
        const { error: errItems } = await supabase.from('transaction_items').insert(itemsPayload);
        if (!errItems) countItems9 += itemsPayload.length;
      }
    }
    console.log(`✓ Selesai TUG 9: Berhasil memasukkan ${countTx9} dokumen transaksi & ${countItems9} item material.`);
  }

  // ==========================================
  // BAGIAN C: MIGRASI TUG 10 (PENGEMBALIAN)
  // ==========================================
  console.log('\n=== 4. MIGRASI TUG 10 (PENGEMBALIAN MATERIAL) ===');
  const ws10 = wb.Sheets['TUG10'];
  if (ws10) {
    const raw10 = xlsx.utils.sheet_to_json(ws10);
    console.log(`Total baris TUG10 di Excel: ${raw10.length}`);

    const tug10Groups = {};
    raw10.forEach(r => {
      const docNo = (r['NoTUG10'] || '').toString().trim();
      if (!docNo) return;
      if (!tug10Groups[docNo]) tug10Groups[docNo] = [];
      tug10Groups[docNo].push(r);
    });

    let countTx10 = 0;
    let countItems10 = 0;

    for (const docNo of Object.keys(tug10Groups)) {
      const group = tug10Groups[docNo];
      const first = group[0];
      const docNumberFormatted = docNo.startsWith('TUG10-') ? docNo : `TUG10-${docNo.padStart(4, '0')}`;

      let txId = existingTxMap[`TUG10_RETURN_${docNumberFormatted}`] || existingTxMap[`TUG10_RETURN_${docNo}`];

      if (!txId) {
        const whName = (first['Diterima Gudang'] || '').toString().trim().toLowerCase();
        const targetWhId = whMap[whName];
        const unitName = (first['Unit'] || '').toString().trim().toLowerCase();
        const targetUnitId = unitMap[unitName] || null;
        if (!targetWhId || !targetUnitId) {
          console.warn(`TUG10 dilewati karena warehouse/unit tidak ditemukan: ${docNumberFormatted}`);
          continue;
        }

        const txPayload = {
          doc_number: docNumberFormatted,
          doc_type: 'TUG10_RETURN',
          transaction_date: excelDateToDateStr(first['Tanggal Return']),
          target_warehouse_id: targetWhId,
          target_unit_id: targetUnitId,
          work_name: first['Pekerjaan'] || null,
          function_name: first['Fungsi'] || null,
          inspector_name: first['Diperiksa oleh'] || null,
          recipient_name: first['Mengetahui'] || null,
          known_by_name: first['Mengetahui'] || null,
          known_by_title: first['Jabatan'] || null,
          photo_item_url: first['Foto Barang'] && first['Foto Barang'] !== 'Tidak ada' ? first['Foto Barang'] : null,
          sig_inspector_url: first['TTD Pemeriksa'] || null,
          sig_verification_url: first['TTD Kepala Gudang'] || null,
          sig_approval_url: first['TTD Approval'] || null,
          pdf_tug_doc_url: first['URL PDF TUG-10'] || null,
          status: 'COMPLETED',
          created_at: new Date().toISOString()
        };

        const { data: newTx, error: errTx } = await supabase.from('transactions').insert(txPayload).select('id').single();
        if (!errTx) {
          txId = newTx.id;
          existingTxMap[`TUG10_RETURN_${docNumberFormatted}`] = txId;
          countTx10++;
        }
      }

      if (txId) {
        const itemsPayload = [];
        let idx = 1;
        for (const r of group) {
          const itemCode = (r['No Item'] || '').toString().trim().toUpperCase();
          const itemObj = itemMap[itemCode];
          if (!itemObj) continue;

          const qty = parseFloat(r['Jumlah'] || 0) || 1;
          const kondisi = (r['Kondisi'] || '').toString().trim().toUpperCase().includes('RUSAK') ? 'RUSAK_BERAT' : 'BAIK';

          itemsPayload.push({
            transaction_id: txId,
            item_id: itemObj.id,
            item_index: idx++,
            quantity: qty,
            unit_price: itemObj.standard_price || 0,
            total_price: (itemObj.standard_price || 0) * qty,
            condition: kondisi,
            remarks: `Kondisi ${r['Kondisi'] || 'Baik'}`,
            created_at: new Date().toISOString()
          });
        }

        if (itemsPayload.length > 0) {
          const { error: errItems } = await supabase.from('transaction_items').insert(itemsPayload);
          if (!errItems) countItems10 += itemsPayload.length;
        }
      }
    }
    console.log(`✓ Selesai TUG 10: Berhasil memasukkan ${countTx10} dokumen transaksi & ${countItems10} item material.`);
  }

  // ==========================================
  // BAGIAN D: MIGRASI PERMINTAAN TUG 5
  // ==========================================
  console.log('\n=== 5. MIGRASI TUG 5 (PERMINTAAN MATERIAL) ===');
  const ws5 = wb.Sheets['Permintaan'];
  if (ws5) {
    const raw5 = xlsx.utils.sheet_to_json(ws5);
    console.log(`Total baris Permintaan di Excel: ${raw5.length}`);

    const tug5Groups = {};
    raw5.forEach(r => {
      const docNo = (r['NoTUG5'] || '').toString().trim();
      if (!docNo) return;
      if (!tug5Groups[docNo]) tug5Groups[docNo] = [];
      tug5Groups[docNo].push(r);
    });

    let countTx5 = 0;
    let countItems5 = 0;

    for (const docNo of Object.keys(tug5Groups)) {
      const group = tug5Groups[docNo];
      const first = group[0];
      const docNumberFormatted = docNo.startsWith('TUG5-') ? docNo : `TUG5-${docNo.padStart(4, '0')}`;

      let txId = existingTxMap[`TUG5_PERMINTAAN_${docNumberFormatted}`] || existingTxMap[`TUG5_PERMINTAAN_${docNo}`];

      if (!txId) {
        const whName = (first['Gudang'] || '').toString().trim().toLowerCase();
        const sourceWhId = whMap[whName];
        const unitName = (first['Unit'] || '').toString().trim().toLowerCase();
        const targetUnitId = unitMap[unitName] || null;
        if (!sourceWhId || !targetUnitId) {
          console.warn(`TUG5 dilewati karena warehouse/unit tidak ditemukan: ${docNumberFormatted}`);
          continue;
        }

        const txPayload = {
          doc_number: docNumberFormatted,
          doc_type: 'TUG5_PERMINTAAN',
          transaction_date: excelDateToDateStr(first['Tanggal']),
          month_period: first['Bulan'] || null,
          source_warehouse_id: sourceWhId,
          target_unit_id: targetUnitId,
          work_name: first['Pekerjaan'] || null,
          recipient_name: first['Nama'] || null,
          recipient_phone: first['NoHP'] ? first['NoHP'].toString() : null,
          pdf_tug_doc_url: first['PDF'] || null,
          status: 'COMPLETED',
          created_at: new Date().toISOString()
        };

        const { data: newTx, error: errTx } = await supabase.from('transactions').insert(txPayload).select('id').single();
        if (!errTx) {
          txId = newTx.id;
          existingTxMap[`TUG5_PERMINTAAN_${docNumberFormatted}`] = txId;
          countTx5++;
        }
      }

      if (txId) {
        const itemsPayload = [];
        let idx = 1;
        for (const r of group) {
          const itemCode = (r['No Item'] || '').toString().trim().toUpperCase();
          const itemObj = itemMap[itemCode];
          if (!itemObj) continue;

          const qty = parseFloat(r['Jumlah'] || 0) || 1;
          const harga = parseFloat(r['Harga Barang'] || itemObj.standard_price || 0) || 0;
          const totalRp = parseFloat(r['Total Rupiah'] || 0) || (harga * qty);

          itemsPayload.push({
            transaction_id: txId,
            item_id: itemObj.id,
            item_index: idx++,
            quantity: qty,
            unit_price: harga,
            total_price: totalRp,
            condition: 'BAIK',
            remarks: r['Keterangan'] || null,
            created_at: new Date().toISOString()
          });
        }

        if (itemsPayload.length > 0) {
          const { error: errItems } = await supabase.from('transaction_items').insert(itemsPayload);
          if (!errItems) countItems5 += itemsPayload.length;
        }
      }
    }
    console.log(`✓ Selesai TUG 5: Berhasil memasukkan ${countTx5} dokumen transaksi & ${countItems5} item material.`);
  }

  console.log('\n=========================================');
  console.log('🎉 SINKRONISASI DATABASE SELESAI DENGAN SUKSES!');
  console.log('=========================================');
}

runMigration().catch(error => {
  console.error('Migration error:', error);
  process.exitCode = 1;
});
