// ==========================================
// 1. DASHBOARD
// ==========================================
function getTikorData() {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName("Database Tikor");
    if (!sheet) return [];

    const data = sheet.getDataRange().getValues();
    const results = [];
    
    for(let i = 1; i < data.length; i++) {
      const unitName = data[i][0];   
      const unitType = data[i][1];   
      const coordString = data[i][2]; 
      
      if(unitName && coordString) {
        // Pastikan jadi string dulu sebelum di split
        const coords = String(coordString).split(',').map(v => parseFloat(v.trim()));
        
        if (coords.length === 2 && !isNaN(coords[0]) && !isNaN(coords[1])) {
          results.push({
            name: unitName,
            coord: coords,
            type: (unitType && String(unitType).toLowerCase().includes('gudang')) ? 'Gudang' : 'ULP'
          });
        }
      }
    }
    return results;
  } catch(e) {
    return {error: e.toString()};
  }
}

function getLaporanStokSummary() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName('Laporan Stok KAL2'); 
  
  if (!sheet) {
    Logger.log("Sheet 'PLN Nusa Daya UP Kalimantan 2' tidak ditemukan.");
    return { error: "Sheet Gudang Utama tidak ditemukan." };
  }
  
  let totalData = {
    stockAwal: 0,
    penerimaan: 0,
    pemakaian: 0,
    stockAkhir: 0,
    rpStokAwal: 0,
    rpPenerimaan: 0,
    rpPemakaian: 0,
    rpStokAkhir: 0
  };
  
  try {
    const lastRow = sheet.getLastRow();
    // Kita tetap memerlukan kolom data hingga AF (Index 35) untuk Rupiah
    const lastCol = 35; 
    
    if (lastRow > 1) {
        // Ambil data item, dimulai dari baris ke-2
        const values = sheet.getRange(2, 1, lastRow - 1, lastCol).getValues(); 
        
        // FUNGSI HELPER BARU LOKAL: Membersihkan string Rupiah dari 'Rp', '.', dan mengganti ',' menjadi '.'
        // Ini adalah cara untuk melewati fungsi _toNumber(v) Anda yang sederhana.
        const _cleanRupiah = (val) => {
            if (typeof val === 'number') return val;
            return String(val)
                .replace(/[Rrp\s]/g, '')  // Hapus 'Rp', spasi
                .replace(/\./g, '')        // Hapus titik ribuan
                .replace(/,/g, '.')        // Ganti koma desimal ke titik
                .trim();
        };
        
        values.forEach(r => {
          if (r[1]) { 
              const hargaSatuan = _toNumber(r[16]); 

              const qtyAwal = _toNumber(r[5]);
              const qtyMasuk = _toNumber(r[6]);
              const qtyKeluar = _toNumber(r[7]);
              const qtyAkhir = _toNumber(r[9]);

              totalData.stockAwal += qtyAwal; 
              totalData.penerimaan += qtyMasuk; 
              totalData.pemakaian += qtyKeluar; 
              totalData.stockAkhir += qtyAkhir; 
              
              totalData.rpStokAwal += (qtyAwal * hargaSatuan); 
              totalData.rpPenerimaan += (qtyMasuk * hargaSatuan);
              totalData.rpPemakaian += (qtyKeluar * hargaSatuan);
              totalData.rpStokAkhir += (qtyAkhir * hargaSatuan);
          }
        });
    }
    
    return {
        stockAwal: totalData.stockAwal,
        penerimaan: totalData.penerimaan,
        pemakaian: totalData.pemakaian,
        stockAkhir: totalData.stockAkhir,
        rpStockAwal: Math.round(totalData.rpStokAwal),
        rpPenerimaan: Math.round(totalData.rpPenerimaan),
        rpPemakaian: Math.round(totalData.rpPemakaian),
        rpStockAkhir: Math.round(totalData.rpStokAkhir)
    };
  }catch(e) {
    Logger.log("Error in getLaporanStokSummary: " + e.toString());
    return { error: e.toString() };
  }
}

// --- Fungsi 1: Untuk Gudang Utama & Unit Layanan (Stok Akhir) ---
function getLaporanStokSummaryByUnit(unitName) {
    let targetSheetName = ''; 
    if (unitName.includes('Kalimantan 2')) targetSheetName = 'Unit Pelaksana Kalimantan 2';
    else if (unitName.includes('Banjarmasin')) targetSheetName = 'Unit Layanan Banjarmasin';
    else if (unitName.includes('Barabai')) targetSheetName = 'Unit Layanan Barabai';
    else if (unitName.includes('Kuala Kapuas')) targetSheetName = 'Unit Layanan Kuala Kapuas';
    else if (unitName.includes('Palangka Raya')) targetSheetName = 'Unit Layanan Palangka Raya';
    else if (unitName.includes('Pangkalan Bun')) targetSheetName = 'Unit Layanan Pangkalan Bun';
    else return { error: "Sheet tidak ditemukan" };

    const data = getLaporanStokBySheet(targetSheetName); 
    
    let res = {
        awal: 0, terima: 0, keluar: 0, akhir: 0,
        rpAwal: 0, rpTerima: 0, rpKeluar: 0, rpAkhir: 0
    };

    data.forEach(item => {
        res.awal += _toNumber(item.stokAwal);
        res.terima += _toNumber(item.penerimaan);
        res.keluar += _toNumber(item.pemakaian);
        res.akhir += _toNumber(item.stokAkhir);
        res.rpAwal += _toNumber(item.rpStokAwal);
        res.rpTerima += _toNumber(item.rpPenerimaan);
        res.rpKeluar += _toNumber(item.rpPemakaian);
        res.rpAkhir += _toNumber(item.rpStokAkhir);
    });

    return res;
}

function getDataPemakaianPerUnit(unitName, filterBulan, filterKategori) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const shPemakaian = ss.getSheetByName('Pemakaian');
  const shDatabase = ss.getSheetByName('Database Barang'); 
  
  if (!shPemakaian || !shDatabase) return { unit: 0, rupiah: 0 };

  // 1. Ambil Map Kategori dari Database Barang
  // A=Jenis(0), B=No Item(1), C=Item Description(2)
  const dataDb = shDatabase.getDataRange().getValues();
  const kategoriMap = {};
  
  dataDb.slice(1).forEach(row => {
    const noItemDb = String(row[1] || '').trim().toLowerCase();
    const namaBarangDb = String(row[2] || '').trim().toLowerCase();
    const jenisDb = String(row[0] || '').trim();
    
    if (noItemDb) kategoriMap[noItemDb] = jenisDb;
    if (namaBarangDb) kategoriMap[namaBarangDb] = jenisDb;
  });

  const last = shPemakaian.getLastRow();
  if (last < 2) return { unit: 0, rupiah: 0 };
  
  // Ambil data sampai kolom P (Index 15)
  const vals = shPemakaian.getRange(2, 1, last - 1, 16).getValues(); 
  
  let totalUnit = 0;
  let totalRupiah = 0;

  vals.forEach(row => {
    const tgl = new Date(row[1]); // Kolom B (Tanggal)
    const dataUnit = String(row[4] || '').trim().toLowerCase(); // Kolom E (Dikeluarkan Ke)
    
    // SESUAI HEADER BARU BOSS:
    const namaBarangKeluar = String(row[9] || '').trim().toLowerCase(); // Kolom J (Nama Barang)
    const noItemKeluar = String(row[10] || '').trim().toLowerCase();     // Kolom K (No Item)
    
    // Cari Kategori
    let kategoriBarang = kategoriMap[noItemKeluar] || kategoriMap[namaBarangKeluar] || "Lain-lain";
    
    const bulanData = tgl.getMonth() + 1;

    // Logika Filter
    const matchUnit = (dataUnit === String(unitName).trim().toLowerCase());
    const matchBulan = (filterBulan === "all" || filterBulan == bulanData);
    
    let matchKategori = false;
    if (filterKategori === "all") {
      matchKategori = true;
    } else {
      if (kategoriBarang.toLowerCase().includes(filterKategori.toLowerCase())) {
        matchKategori = true;
      }
    }

    if (matchUnit && matchBulan && matchKategori) {
      totalUnit += _toNumber(row[12]); // Kolom M (Jumlah)
      totalRupiah += _toNumber(row[15]); // Kolom P (Total Rupiah)
    }
  });

  return { unit: totalUnit, rupiah: totalRupiah };
}

function getLaporanStokBySheet(sheetName) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(sheetName);
  if (!sheet) return [];
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return [];
  
  const values = sheet.getRange(2, 1, lastRow - 1, 35).getValues();
  
  return values.map(r => {
    // Ambil harga satuan dari kolom Q (Index 16)
    const hargaSatuan = _toNumber(r[16]); 
    const qtyAwal = _toNumber(r[5]);
    const qtyTerima = _toNumber(r[6]);
    const qtyKeluar = _toNumber(r[7]);
    const qtyAkhir = _toNumber(r[9]);

    return {
      stokAwal: qtyAwal,
      penerimaan: qtyTerima,
      pemakaian: qtyKeluar,
      stokAkhir: qtyAkhir,
      // Sekarang kita hitung manual juga di sini agar sinkron dengan Gudang Utama
      rpStokAwal: qtyAwal * hargaSatuan,
      rpPenerimaan: qtyTerima * hargaSatuan,
      rpPemakaian: qtyKeluar * hargaSatuan,
      rpStokAkhir: qtyAkhir * hargaSatuan
    };
  });
}

function _toNumber(val) {
  if (val === null || val === undefined || val === "") return 0;
  if (typeof val === 'number') return val;
  let clean = String(val).replace(/[Rrp\s]/g, '').replace(/\./g, '');
  clean = clean.replace(',', '.');
  
  return parseFloat(clean) || 0;
}