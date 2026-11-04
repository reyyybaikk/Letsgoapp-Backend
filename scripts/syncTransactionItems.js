const xlsx = require('xlsx');
const path = require('path');
const supabase = require('../config/supabase');

const excelPath = path.resolve(__dirname, '../../Lets Go (Monitoring) 2026.xlsx');
console.log('Membaca file spreadsheet:', excelPath);
const wb = xlsx.readFile(excelPath);

async function syncItems() {
  console.log('\n=== 1. MEMPERSIAPKAN LOOKUP ITEMS & TRANSACTIONS ===');
  // 1. Items Lookup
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
  console.log(`Loaded ${allItems.length} Master Items.`);

  // 2. Transactions Lookup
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
  const txMap = {};
  allTx.forEach(t => {
    txMap[`${t.doc_type}_${t.doc_number.trim()}`] = t.id;
  });
  console.log(`Loaded ${allTx.length} Transactions.`);

  // ==========================================
  // SINKRONISASI ITEMS TUG 9
  // ==========================================
  console.log('\n=== 2. MEMASUKKAN ITEMS TUG 9 (PEMAKAIAN) ===');
  const ws9 = wb.Sheets['TUG9'];
  const raw9 = xlsx.utils.sheet_to_json(ws9);
  
  const tug9ItemsBatch = [];
  const counterMap9 = {};

  for (const r of raw9) {
    const docNo = (r['NoTUG9'] || '').toString().trim();
    if (!docNo) continue;
    const docNumberFormatted = docNo.startsWith('TUG9-') ? docNo : `TUG9-${docNo.padStart(4, '0')}`;
    const txId = txMap[`TUG9_PEMAKAIAN_${docNumberFormatted}`] || txMap[`TUG9_PEMAKAIAN_${docNo}`];
    if (!txId) continue;

    const itemCode = (r['No Item'] || '').toString().trim().toUpperCase();
    const itemObj = itemMap[itemCode];
    if (!itemObj) continue;

    counterMap9[txId] = (counterMap9[txId] || 0) + 1;
    const qty = parseFloat(r['Jumlah'] || 0) || 1;
    const totalHarga = parseFloat(r['Total Harga'] || 0) || 0;
    const unitPrice = qty > 0 && totalHarga > 0 ? totalHarga / qty : (itemObj.standard_price || 0);

    tug9ItemsBatch.push({
      transaction_id: txId,
      item_id: itemObj.id,
      item_index: counterMap9[txId],
      quantity: qty,
      unit_price: unitPrice,
      condition: 'BAIK',
      remarks: r['Keterangan'] || null,
      created_at: new Date().toISOString()
    });
  }

  console.log(`Mengunggah ${tug9ItemsBatch.length} detail item TUG 9...`);
  let success9 = 0;
  for (let i = 0; i < tug9ItemsBatch.length; i += 200) {
    const slice = tug9ItemsBatch.slice(i, i + 200);
    const { error } = await supabase.from('transaction_items').insert(slice);
    if (error) {
      console.error('Error insert batch TUG 9:', error.message);
    } else {
      success9 += slice.length;
    }
  }
  console.log(`✓ Berhasil memasukkan ${success9} items TUG 9.`);

  // ==========================================
  // SINKRONISASI ITEMS TUG 10
  // ==========================================
  console.log('\n=== 3. MEMASUKKAN ITEMS TUG 10 (PENGEMBALIAN) ===');
  const ws10 = wb.Sheets['TUG10'];
  const raw10 = xlsx.utils.sheet_to_json(ws10);
  const tug10ItemsBatch = [];
  const counterMap10 = {};

  for (const r of raw10) {
    const docNo = (r['NoTUG10'] || '').toString().trim();
    if (!docNo) continue;
    const docNumberFormatted = docNo.startsWith('TUG10-') ? docNo : `TUG10-${docNo.padStart(4, '0')}`;
    const txId = txMap[`TUG10_RETURN_${docNumberFormatted}`] || txMap[`TUG10_RETURN_${docNo}`];
    if (!txId) continue;

    const itemCode = (r['No Item'] || '').toString().trim().toUpperCase();
    const itemObj = itemMap[itemCode];
    if (!itemObj) continue;

    counterMap10[txId] = (counterMap10[txId] || 0) + 1;
    const qty = parseFloat(r['Jumlah'] || 0) || 1;
    const kondisi = (r['Kondisi'] || '').toString().trim().toUpperCase().includes('RUSAK') ? 'RUSAK_BERAT' : 'BAIK';

    tug10ItemsBatch.push({
      transaction_id: txId,
      item_id: itemObj.id,
      item_index: counterMap10[txId],
      quantity: qty,
      unit_price: itemObj.standard_price || 0,
      condition: kondisi,
      remarks: `Kondisi ${r['Kondisi'] || 'Baik'}`,
      created_at: new Date().toISOString()
    });
  }

  if (tug10ItemsBatch.length > 0) {
    const { error } = await supabase.from('transaction_items').insert(tug10ItemsBatch);
    if (error) console.error('Error insert TUG 10 items:', error.message);
    else console.log(`✓ Berhasil memasukkan ${tug10ItemsBatch.length} items TUG 10.`);
  }

  // ==========================================
  // SINKRONISASI ITEMS TUG 5
  // ==========================================
  console.log('\n=== 4. MEMASUKKAN ITEMS TUG 5 (PERMINTAAN) ===');
  const ws5 = wb.Sheets['Permintaan'];
  const raw5 = xlsx.utils.sheet_to_json(ws5);
  const tug5ItemsBatch = [];
  const counterMap5 = {};

  for (const r of raw5) {
    const docNo = (r['NoTUG5'] || '').toString().trim();
    if (!docNo) continue;
    const docNumberFormatted = docNo.startsWith('TUG5-') ? docNo : `TUG5-${docNo.padStart(4, '0')}`;
    const txId = txMap[`TUG5_PERMINTAAN_${docNumberFormatted}`] || txMap[`TUG5_PERMINTAAN_${docNo}`];
    if (!txId) continue;

    const itemCode = (r['No Item'] || '').toString().trim().toUpperCase();
    const itemObj = itemMap[itemCode];
    if (!itemObj) continue;

    counterMap5[txId] = (counterMap5[txId] || 0) + 1;
    const qty = parseFloat(r['Jumlah'] || 0) || 1;
    const harga = parseFloat(r['Harga Barang'] || itemObj.standard_price || 0) || 0;

    tug5ItemsBatch.push({
      transaction_id: txId,
      item_id: itemObj.id,
      item_index: counterMap5[txId],
      quantity: qty,
      unit_price: harga,
      condition: 'BAIK',
      remarks: r['Keterangan'] || null,
      created_at: new Date().toISOString()
    });
  }

  console.log(`Mengunggah ${tug5ItemsBatch.length} detail item TUG 5...`);
  let success5 = 0;
  for (let i = 0; i < tug5ItemsBatch.length; i += 200) {
    const slice = tug5ItemsBatch.slice(i, i + 200);
    const { error } = await supabase.from('transaction_items').insert(slice);
    if (error) {
      console.error('Error insert batch TUG 5:', error.message);
    } else {
      success5 += slice.length;
    }
  }
  console.log(`✓ Berhasil memasukkan ${success5} items TUG 5.`);

  console.log('\n=========================================');
  console.log('🎉 SEMUA DETAIL BARANG TRANSAKSI SELESAI DISINKRONKAN!');
  console.log('=========================================');
}

syncItems().catch(error => {
  console.error('Synchronization failed:', error);
  process.exitCode = 1;
});
