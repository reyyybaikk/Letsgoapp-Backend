const xlsx = require('xlsx');
const path = require('path');
const supabase = require('../config/supabase');

const excelPath = path.resolve(__dirname, '../../Lets Go (Monitoring) 2026.xlsx');
console.log('Membaca file spreadsheet:', excelPath);
const wb = xlsx.readFile(excelPath);

function excelDateToDateStr(val) {
  if (!val || val === '-') return null;
  if (typeof val === 'string') {
    if (val.match(/^\d{4}-\d{2}-\d{2}/)) return val.substring(0, 10);
    const parts = val.split(/[-/]/);
    if (parts.length === 3 && parts[2].length === 4) {
      return `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
    }
    return null;
  }
  if (typeof val === 'number') {
    const d = new Date(Math.round((val - 25569) * 86400 * 1000));
    return d.toISOString().split('T')[0];
  }
  return null;
}

function parseRupiah(val) {
  if (!val || val === '-') return 0;
  if (typeof val === 'number') return val;
  const cleaned = val.toString().replace(/[^0-9,-]/g, '').replace(',', '.');
  return parseFloat(cleaned) || 0;
}

async function importRemainingData() {
  console.log('\n=== 1. MEMPERSIAPKAN LOOKUP DATA SUPABASE ===');

  // A. Gudang Lookup
  const { data: whList } = await supabase.from('warehouses').select('id, name, code');
  const whMap = {};
  whList?.forEach(w => {
    whMap[w.name.trim().toLowerCase()] = w.id;
    whMap[w.code.trim().toLowerCase()] = w.id;
  });

  // B. Vendor Lookup
  let { data: vendorList } = await supabase.from('vendors').select('id, name');
  const vendorMap = {};
  vendorList?.forEach(v => {
    vendorMap[v.name.trim().toUpperCase()] = v.id;
  });

  // C. Operational Units Lookup
  let { data: existingUnits } = await supabase.from('operational_units').select('id, unit_name');
  const unitMap = {};
  existingUnits?.forEach(u => {
    unitMap[u.unit_name.trim().toLowerCase()] = u.id;
  });
  console.log(`Loaded ${existingUnits?.length || 0} existing operational units.`);

  // D. Contracts Lookup
  let allContracts = [];
  let from = 0;
  const step = 1000;
  while (true) {
    const { data: batch, error } = await supabase.from('contracts').select('id, contract_number').range(from, from + step - 1);
    if (error) throw new Error(`Failed to load contracts: ${error.message}`);
    if (!batch || batch.length === 0) break;
    allContracts = allContracts.concat(batch);
    if (batch.length < step) break;
    from += step;
  }
  const contractSet = new Set(allContracts.map(c => c.contract_number.trim().toUpperCase()));
  console.log(`Loaded ${allContracts.length} existing contracts.`);

  // ==========================================
  // 1. IMPORT SISA OPERATIONAL UNITS (Database Unit)
  // ==========================================
  console.log('\n=== 2. IMPORT UNIT OPERASIONAL (Database Unit) ===');
  const wsUnit = wb.Sheets['Database Unit'];
  if (wsUnit) {
    const rawUnits = xlsx.utils.sheet_to_json(wsUnit);
    const newUnitsPayload = [];
    for (const r of rawUnits) {
      const uName = (r['Unit'] || '').toString().trim();
      if (!uName || unitMap[uName.toLowerCase()]) continue;

      const gName = (r['Gudang'] || '').toString().trim().toLowerCase();
      const whId = whMap[gName] || whList[0]?.id;

      newUnitsPayload.push({
        warehouse_id: whId,
        unit_name: uName,
        job_type: r['Pekerjaan'] || null,
        function_name: r['Fungsi'] || null,
        is_active: true,
        created_at: new Date().toISOString()
      });
      unitMap[uName.toLowerCase()] = true; // Tandai agar tidak dobel
    }

    if (newUnitsPayload.length > 0) {
      const { data: inserted, error: errU } = await supabase.from('operational_units').insert(newUnitsPayload).select('id, unit_name');
      if (errU) {
        console.error('Error insert units:', errU.message);
      } else {
        console.log(`✓ Berhasil menambahkan ${inserted.length} Unit Operasional baru!`);
        inserted.forEach(u => unitMap[u.unit_name.trim().toLowerCase()] = u.id);
      }
    } else {
      console.log('Semua Unit Operasional sudah ada di database.');
    }
  }

  // ==========================================
  // 2. IMPORT VENDOR BARU DARI DATABASE MITRA & SHEET KONTRAK
  // ==========================================
  console.log('\n=== 3. SINKRONISASI VENDOR DARI SPREADSHEET ===');
  const wsMitra = wb.Sheets['Database Mitra'];
  const newVendors = new Set();
  if (wsMitra) {
    const rawMitra = xlsx.utils.sheet_to_json(wsMitra);
    rawMitra.forEach(m => {
      const name = (m['Mitra'] || '').toString().trim();
      if (name && !vendorMap[name.toUpperCase()]) newVendors.add(name);
    });
  }

  // Tambahkan juga vendor unik dari Database KR & SPK
  ['Database KR', 'Database SPK'].forEach(sName => {
    const ws = wb.Sheets[sName];
    if (!ws) return;
    const rows = xlsx.utils.sheet_to_json(ws);
    rows.forEach(r => {
      const vName = (r['Vendor'] || '').toString().trim();
      if (vName && vName !== '-' && !vendorMap[vName.toUpperCase()]) {
        newVendors.add(vName);
      }
    });
  });

  if (newVendors.size > 0) {
    const vPayload = Array.from(newVendors).map(name => ({
      name: name,
      is_active: true,
      created_at: new Date().toISOString()
    }));
    console.log(`Menambahkan ${vPayload.length} Vendor baru...`);
    for (let i = 0; i < vPayload.length; i += 50) {
      const slice = vPayload.slice(i, i + 50);
      const { data: insertedV, error: errV } = await supabase.from('vendors').insert(slice).select('id, name');
      if (!errV && insertedV) {
        insertedV.forEach(v => vendorMap[v.name.trim().toUpperCase()] = v.id);
      }
    }
    console.log('✓ Vendor berhasil disinkronkan.');
  }

  // ==========================================
  // 3. IMPORT SISA KONTRAK KR (Database KR)
  // ==========================================
  console.log('\n=== 4. IMPORT KONTRAK KR (Database KR) ===');
  const wsKR = wb.Sheets['Database KR'];
  if (wsKR) {
    const rawKR = xlsx.utils.sheet_to_json(wsKR);
    console.log(`Total baris KR di Excel: ${rawKR.length}`);

    // Kelompokkan per Nomor KR unik
    const krGroups = {};
    rawKR.forEach(r => {
      const noKR = (r['Nomor KR'] || '').toString().trim();
      if (!noKR || noKR === '-') return;
      if (!krGroups[noKR]) krGroups[noKR] = [];
      krGroups[noKR].push(r);
    });

    const krPayload = [];
    for (const [noKR, rows] of Object.entries(krGroups)) {
      if (contractSet.has(noKR.toUpperCase())) continue;

      const first = rows[0];
      const vendorName = (first['Vendor'] || '').toString().trim().toUpperCase();
      const vendorId = vendorMap[vendorName] || null;

      // Hitung total nilai kontrak
      let totalAmount = 0;
      rows.forEach(r => {
        totalAmount += parseRupiah(r['Total Harga']);
      });

      krPayload.push({
        contract_number: noKR,
        contract_type: 'KR',
        vendor_id: vendorId,
        division: first['Bidang'] || null,
        contract_category: 'Pengadaan KR Material',
        status: first['Status'] || 'ACTIVE',
        payment_status: first['Status Bayar'] || 'PENDING',
        contract_date: excelDateToDateStr(first['Tgl Acc Vendor']),
        vendor_acc_date: excelDateToDateStr(first['Tgl Acc Vendor']),
        bapp_date: excelDateToDateStr(first['Tgl BAPP']),
        bastp_date: excelDateToDateStr(first['Tgl BASTP']),
        for_requirement: first['Untuk Kebutuhan'] !== '-' ? first['Untuk Kebutuhan'] : null,
        total_amount: Math.min(totalAmount, 999999999999),
        created_at: new Date().toISOString()
      });
      contractSet.add(noKR.toUpperCase());
    }

    console.log(`Mengunggah ${krPayload.length} Kontrak KR baru ke Supabase...`);
    let countKR = 0;
    for (let i = 0; i < krPayload.length; i += 100) {
      const slice = krPayload.slice(i, i + 100);
      const { error: errKR } = await supabase.from('contracts').insert(slice);
      if (errKR) {
        console.error('Error insert batch KR:', errKR.message);
      } else {
        countKR += slice.length;
      }
    }
    console.log(`✓ Berhasil menambahkan ${countKR} Kontrak KR.`);
  }

  // ==========================================
  // 4. IMPORT SISA KONTRAK SPK (Database SPK)
  // ==========================================
  console.log('\n=== 5. IMPORT KONTRAK SPK (Database SPK) ===');
  const wsSPK = wb.Sheets['Database SPK'];
  if (wsSPK) {
    const rawSPK = xlsx.utils.sheet_to_json(wsSPK);
    console.log(`Total baris SPK di Excel: ${rawSPK.length}`);

    const spkGroups = {};
    rawSPK.forEach(r => {
      const noSPK = (r['Nomor SPK'] || '').toString().trim();
      if (!noSPK || noSPK === '-') return;
      if (!spkGroups[noSPK]) spkGroups[noSPK] = [];
      spkGroups[noSPK].push(r);
    });

    const spkPayload = [];
    for (const [noSPK, rows] of Object.entries(spkGroups)) {
      if (contractSet.has(noSPK.toUpperCase())) continue;

      const first = rows[0];
      const vendorName = (first['Vendor'] || '').toString().trim().toUpperCase();
      const vendorId = vendorMap[vendorName] || null;

      let totalAmount = 0;
      rows.forEach(r => {
        totalAmount += parseRupiah(r['Total Harga']);
      });

      spkPayload.push({
        contract_number: noSPK,
        contract_type: 'SPK',
        vendor_id: vendorId,
        division: first['Bidang'] || null,
        contract_category: first['Kategori Kontrak'] !== '-' ? first['Kategori Kontrak'] : 'SPK Jasa/Pekerjaan',
        status: first['Status'] || 'ACTIVE',
        payment_status: first['Status Bayar'] || 'PENDING',
        contract_date: excelDateToDateStr(first['Tgl SPK']),
        bapp_date: excelDateToDateStr(first['Tgl BAPP']),
        bastp_date: excelDateToDateStr(first['Tgl BASTP']),
        for_requirement: first['Untuk Kebutuhan'] !== '-' ? first['Untuk Kebutuhan'] : null,
        total_amount: Math.min(totalAmount, 999999999999),
        created_at: new Date().toISOString()
      });
      contractSet.add(noSPK.toUpperCase());
    }

    console.log(`Mengunggah ${spkPayload.length} Kontrak SPK baru ke Supabase...`);
    let countSPK = 0;
    for (let i = 0; i < spkPayload.length; i += 100) {
      const slice = spkPayload.slice(i, i + 100);
      const { error: errSPK } = await supabase.from('contracts').insert(slice);
      if (errSPK) {
        console.error('Error insert batch SPK:', errSPK.message);
      } else {
        countSPK += slice.length;
      }
    }
    console.log(`✓ Berhasil menambahkan ${countSPK} Kontrak SPK.`);
  }

  console.log('\n=========================================');
  console.log('🎉 SELURUH DATA SISA SPREADSHEET BERHASIL DI-IMPORT!');
  console.log('=========================================');
}

importRemainingData().catch(error => {
  console.error('Import failed:', error);
  process.exitCode = 1;
});
