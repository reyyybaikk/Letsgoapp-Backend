/**
 * Membuat Menu di Google Sheets
 */
function onOpen() {
  const ui = SpreadsheetApp.getUi();
  ui.createMenu('🚀 SMART SYNC')
    .addItem('🔄 Jalankan SEMUA Sinkronisasi', 'syncAllData')
    .addSeparator()
    .addItem('📥 Sync Permintaan (TUG5 - Eksternal)', 'syncTUG5toRumusPermintaan')
    .addItem('📦 Sync Penerimaan (TUG4)', 'syncTUG4ToPenerimaan')
    .addItem('📤 Sync Pemakaian (TUG9)', 'syncTUG9ToPemakaian')
    .addItem('📥 Sync Return (TUG10)', 'syncTUG10ToReturn')
    .addItem('📤 Sync Mutasi (TUG8)', 'syncTUG8ToMutasi')
    .addItem('📤 Sync Monitoring ALKER & APD', 'syncPemakaianToAlatKerja')    
    .addToUi();
}

/**
 * Menjalankan ke-3 Fungsi Sekaligus
 */
function syncAllData() {
  const ui = SpreadsheetApp.getUi();
  try {
    SpreadsheetApp.getActiveSpreadsheet().toast('Sinkronisasi masal sedang berjalan...', 'Loading', 3);
    
    // 1. Jalankan TUG5 (Dari Spreadsheet Lain)
    const res5 = syncTUG5toRumusPermintaan();
    
    // 2. Jalankan TUG4
    const res4 = syncTUG4ToPenerimaan();
    
    // 3. Jalankan TUG9
    const res9 = syncTUG9ToPemakaian();

    // 4. Jalankan TUG8
    const res8 = syncTUG8ToMutasi();

    // 5. Jalankan TUG10
    const res10 = syncTUG10ToReturn();

    // 6. Jalankan ALKER & APD
    const res1 = syncPemakaianToAlatKerja();

    ui.alert('✅ SEMUA SELESAI\n\n' + 
             '- TUG5 (Permintaan): ' + res5 + '\n' +
             '- TUG4 (Penerimaan): ' + res4 + '\n' +
             '- TUG9 (Pemakaian): ' + res9 + '\n' +
             '- TUG10 (Return): ' + res10 + '\n' +
             '- TUG8 (Mutasi): ' + res8 + '\n' +
             '- Monitoring Alker & APD: ' + res1);
             
  } catch (e) {
    ui.alert('❌ Terjadi Kesalahan: ' + e.message);
  }
}

/**
 * Fungsi khusus untuk dijalankan oleh Trigger Otomatis
 * Menjalankan semua sync tanpa memunculkan UI Alert/Pop-up
 */
function autoSyncAllEveryMinute() {
  try {
    // 1. Sync TUG5 (Permintaan)
    syncTUG5toRumusPermintaan();
    
    // 2. Sync TUG4 (Penerimaan)
    syncTUG4ToPenerimaan();
    
    // 3. Sync TUG9 (Pemakaian)
    syncTUG9ToPemakaian();

    // 4. Sync TUG8 (Mutasi)
    syncTUG8ToMutasi();

    // 5. Sync TUG10 (Return)
    syncTUG10ToReturn();

    // 6. Sync Alat Kerja
    syncPemakaianToAlatKerja();
    
    console.log("Auto Sync Berhasil: " + new Date());
  } catch (err) {
    console.error("Auto Sync Gagal: " + err.message);
  }
}

// =====================
// Helper Properties
// =====================
function getProp(key) {
  return PropertiesService.getScriptProperties().getProperty(key);
}

function setProp(key, value) {
  return PropertiesService.getScriptProperties().setProperty(key, value);
}

// ==================================================================
//                SMART SYNC TUG5 → RUMUS PERMINTAAN
// ==================================================================
function syncTUG5toRumusPermintaan() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheetRumus = ss.getSheetByName("Permintaan");
  const sheetHarga = ss.getSheetByName("Daftar Harga Barang");

  const sumberSS = SpreadsheetApp.openById("1gwvNg2rA-5qiKar0RIjrtVAuRaYyrRSediXD9HwoSao");
  const sheetTUG5 = sumberSS.getSheetByName("TUG5");

  if (!sheetRumus || !sheetHarga || !sheetTUG5)
    throw new Error("Sheet 'Permintaan' / 'Daftar Harga Barang' / 'TUG5' tidak ditemukan.");

  // 1. Build Harga Map
  const hargaData = sheetHarga.getRange(2, 1, sheetHarga.getLastRow() - 1, 8).getValues();
  const hargaMap = new Map();
  hargaData.forEach(r => {
    const kode = (r[0] ?? "").toString();
    let h = r[7];
    if (typeof h === "string") h = Number(h.replace(/\./g, "").replace(",", "."));
    hargaMap.set(kode, isNaN(h) ? 0 : h);
  });

  // 2. Ambil Data TUG5
  const all = sheetTUG5.getDataRange().getValues();
  const header = all.shift(); 
  const pdfIndex = header.indexOf("PDF URL"); 
  const gudangIndex = header.indexOf("Gudang"); 

  const dataMap = new Map();  
  all.forEach(r => { if (r[0]) dataMap.set(r[0].toString(), r); });

  // 3. Cek data existing
  const lastR = sheetRumus.getLastRow();
  const existing = lastR > 1 ? sheetRumus.getRange(2, 1, lastR-1, 1).getValues() : [];
  const existingKeys = new Set(existing.map(r => r[0]?.toString()));

  const bulanList = ["Januari","Februari","Maret","April","Mei","Juni","Juli","Agustus","September","Oktober","November","Desember"];
  const toInsert = [];

  // 4. Loop semua TUG5
  for (let [key, row] of dataMap.entries()) {
    if (existingKeys.has(key)) continue; 

    // Ambil nilai Gudang & PDF untuk Validasi
    const nilaiGudang = gudangIndex !== -1 ? row[gudangIndex] : "";
    const currentPdfURL = pdfIndex !== -1 ? row[pdfIndex] : ""; // Saya ganti nama biar aman
    
    // VALIDASI: Skip jika salah satu kosong
    if (!nilaiGudang || nilaiGudang.toString().trim() === "" || 
        !currentPdfURL || currentPdfURL.toString().trim() === "") {
      console.log("Skip NoTUG5: " + row[0] + " karena Gudang/PDF belum siap.");
      continue; 
    }

    const base = [
      row[0],       // NoTUG5
      nilaiGudang,  // Gudang
      row[1],       // Nama
      row[2],       // Tanggal
      row[3],       // Unit
      row[4],       // NoHP
      row[5]        // Pekerjaan
    ];

    // Barang mulai kolom 9 (index 8)
    for (let i = 1; i <= 20; i++) {
      const start = 8 + (i-1)*5;
      const namaBarang = row[start];

      if (namaBarang && namaBarang.toString().trim() !== "") {
        const item = row[start+1];
        const satuan = row[start+2];
        const jumlah = Number(row[start+3]) || 0;
        const ket    = row[start+4];

        const harga = hargaMap.get((item ?? "").toString()) || 0;
        const total = jumlah * harga;

        let bulan = "";
        const dateObj = row[2] instanceof Date ? row[2] : new Date(row[2]);
        if (dateObj && !isNaN(dateObj.getTime())) {
          bulan = bulanList[dateObj.getMonth()];
        }

        toInsert.push([
          ...base,
          namaBarang,
          item,
          satuan,
          jumlah,
          ket,
          harga,
          total,
          bulan,
          currentPdfURL // Menggunakan variabel yang sudah divalidasi di atas
        ]);
      }
    }
  }

  // 5. Paste ke Rumus Permintaan
  if (toInsert.length > 0) {
    sheetRumus.getRange(lastR + 1, 1, toInsert.length, toInsert[0].length).setValues(toInsert);
    return "Berhasil tambah " + toInsert.length + " baris baru.";
  } else {
    return "Tidak ada data baru (Semua sudah identik atau menunggu Gudang/PDF).";
  }
}


// ===== Sync Penerimaan (TUG -> Rumus Penerimaan) =====
function syncTUG4ToPenerimaan() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sumber = ss.getSheetByName("TUG3&4"); // Nama sheet baru
  const target = ss.getSheetByName("Penerimaan");

  if (!sumber || !target) {
    throw new Error("Pastikan sheet 'TUG3&4' dan 'Penerimaan' tersedia.");
  }

  // 1. Ambil Data Sumber TUG3&4
  const allSumb = sumber.getDataRange().getValues();
  const headers = allSumb[0]; // Ambil baris pertama sebagai referensi header
  if (allSumb.length < 2) return "Sheet sumber kosong.";
  allSumb.shift(); // Buang header

  // Cari posisi kolom berdasarkan nama header baru di sheet TUG3&4
  const idxNoTug = headers.indexOf("NoTUG4");
  const idxGudang = headers.indexOf("Diterima Gudang");
  const idxTanggal = headers.indexOf("Tanggal Terima");
  const idxMitra = headers.indexOf("Mitra");
  const idxNoSJ = headers.indexOf("Dasar Kontrak");
  const idxTglKontrak = headers.indexOf("Tanggal Kontrak");
  const idxPekerjaan = headers.indexOf("Pekerjaan");
  const idxFungsi = headers.indexOf("Fungsi");
  const idxNamaItem = headers.indexOf("Nama Barang"); 
  const idxNoItem = headers.indexOf("No Item"); 
  const idxSatuan = headers.indexOf("Satuan");
  const idxJumlah = headers.indexOf("Jumlah");
  const idxHargaSatuan = headers.indexOf("Harga Satuan");
  const idxTotalHarga = headers.indexOf("Total Harga");
  const idxKet = headers.indexOf("Keterangan");
  const idxFotoBarang = headers.indexOf("Foto Barang");
  const idxFotoSJ = headers.indexOf("Foto Surat Jalan");
  const idxPdfTug3 = headers.indexOf("URL PDF TUG3");
  const idxPdfTug4 = headers.indexOf("URL PDF TUG4");

  const output = [];
  const bulanList = ["Januari","Februari","Maret","April","Mei","Juni","Juli","Agustus","September","Oktober","November","Desember"];

  for (let r = 0; r < allSumb.length; r++) {
    const row = allSumb[r];
    
    // AMBIL NILAI FOTO
    const fBarang = row[idxFotoBarang] ? row[idxFotoBarang].toString().trim() : "";
    const fSJ = row[idxFotoSJ] ? row[idxFotoSJ].toString().trim() : "";

    // SYARAT: Hanya copy jika kedua foto ada (mengandung http)
    if (fBarang.includes("http") && fSJ.includes("http")) {
      
      const noItem = row[idxNoItem] ? row[idxNoItem].toString().trim() : "";
      const jumlah = Number(row[idxJumlah]) || 0;
      const hargaSatuan = Number(row[idxHargaSatuan]) || 0;
      const totalRp = Number(row[idxTotalHarga]) || (jumlah * hargaSatuan);

      // Logika Bulan
      const dateObj = row[idxTanggal] instanceof Date ? row[idxTanggal] : new Date(row[idxTanggal]);
      const bulan = (dateObj && !isNaN(dateObj.getTime())) ? bulanList[dateObj.getMonth()] : "";

      // SUSUN 20 KOLOM (A-T) SESUAI HEADER BARU SHEET PENERIMAAN
      output.push([
        row[idxNoTug],       // A: NoTUG4
        row[idxGudang],      // B: Diterima Gudang
        row[idxTanggal],     // C: Tanggal Terima
        row[idxMitra],       // D: Mitra
        row[idxNoSJ],        // E: Dasar Kontrak
        row[idxTglKontrak],  // F: Tanggal Kontrak
        row[idxPekerjaan],   // G: Pekerjaan
        row[idxFungsi],      // H: Fungsi
        row[idxNamaItem],    // I: Nama Barang
        noItem,              // J: No Item
        row[idxSatuan],      // K: Satuan
        jumlah,              // L: Jumlah
        row[idxKet],         // M: Keterangan
        hargaSatuan,         // N: Harga Satuan
        totalRp,             // O: Total Rupiah
        bulan,               // P: Bulan
        fBarang,             // Q: Foto Barang
        fSJ,                 // R: Foto Surat Jalan
        row[idxPdfTug3],     // S: URL PDF TUG3
        row[idxPdfTug4]      // T: URL PDF TUG4
      ]);
    }
  }

  // 3. Update Sheet Tujuan (Penerimaan - 20 Kolom)
  try {
    if (output.length > 0) {
      if (target.getFilter()) target.getFilter().remove();
      
      const lastRowExist = target.getLastRow();
      const totalKolom = 20; // Kolom A sampai T
      
      if (lastRowExist > 1) {
        // Bersihkan data lama di range A-T (20 Kolom)
        target.getRange(2, 1, lastRowExist - 1, totalKolom).clearContent();
        
        // Ciutkan baris jika tabel lama terlalu panjang kebawah
        if (lastRowExist > 2) {
          target.deleteRows(3, lastRowExist - 2);
        }
      }

      // Tempel data baru ke sheet Penerimaan
      target.getRange(2, 1, output.length, totalKolom).setValues(output);
      
      // Format Rupiah di kolom N (14) dan O (15)
      target.getRange(2, 14, output.length, 2).setNumberFormat('"Rp"#,##0.00');
      
      SpreadsheetApp.flush(); 
    }
  } catch (err) {
    console.error("Gagal Sinkron Data: " + err.message);
  } finally {
    // Tetap panggil QR Code setelah jeda
    Utilities.sleep(10000); 
    if (typeof generateQRCodePenerimaan === 'function') {
      generateQRCodePenerimaan(); 
    }
  }

  return "Berhasil sinkronisasi " + output.length + " baris data Penerimaan.";
}


// ===== Sync Pemakaian (TUG -> Rumus Pemakaian) =====
function syncTUG9ToPemakaian() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sumber = ss.getSheetByName("TUG9");
  const target = ss.getSheetByName("Pemakaian");
  const hargaSheet = ss.getSheetByName("Database Barang");

  if (!sumber || !target || !hargaSheet) {
    throw new Error("Pastikan sheet 'TUG9', 'Pemakaian', dan 'Database Barang' tersedia.");
  }

  // 1. Ambil Data Harga dari Database Barang
  const hargaDataRaw = hargaSheet.getDataRange().getValues();
  let hargaMap = new Map();
  if (hargaDataRaw.length > 1) {
    hargaDataRaw.shift();
    hargaDataRaw.forEach(r => {
      const kode = r[1] ? r[1].toString().trim() : ""; // Kolom B (Index 1) adalah Kode/No Item
      const hargaVal = Number(r[4]) || 0;              // Kolom E (Index 4) adalah Harga
      hargaMap.set(kode, hargaVal);
    });
  }

  // 2. Ambil Data dari TUG9
  const allSumb = sumber.getDataRange().getValues();
  if (allSumb.length < 2) return "Sumber kosong.";
  const headerSumb = allSumb.shift().map(h => h.toString().trim());

  // Mapping Index berdasarkan Header baru
  const idx = {
    noTug: headerSumb.indexOf("NoTUG9"),
    tanggal: headerSumb.indexOf("Tanggal Pemakaian"),
    dariGudang: headerSumb.indexOf("Dari Gudang"),
    dasar: headerSumb.indexOf("Dasar Permintaan"),
    ke: headerSumb.indexOf("Dikeluarkan Ke"),
    pekerjaan: headerSumb.indexOf("Pekerjaan"),
    fungsi: headerSumb.indexOf("Fungsi"),
    diserahkan: headerSumb.indexOf("Diserahkan oleh"),
    penerima: headerSumb.indexOf("Penerima"),
    namaBarang: headerSumb.indexOf("Nama Barang"),
    noItem: headerSumb.indexOf("No Item"),
    satuan: headerSumb.indexOf("Satuan"),
    jumlah: headerSumb.indexOf("Jumlah"),
    keterangan: headerSumb.indexOf("Keterangan"),
    foto: headerSumb.indexOf("Foto Barang"),
    pdf: headerSumb.indexOf("Link PDF")
  };

  const output = [];
  const bulanList = ["Januari","Februari","Maret","April","Mei","Juni","Juli","Agustus","September","Oktober","November","Desember"];

  // 3. Proses Data secara Vertikal (Per Baris)
  for (let r = 0; r < allSumb.length; r++) {
    const row = allSumb[r];
    
    // Cek apakah kolom No Item dan Link PDF sudah terisi (sebagai filter data valid/selesai)
    if (!row[idx.noItem] || !row[idx.pdf]) continue;

    const noItem = row[idx.noItem].toString().trim();
    const namaBarang = row[idx.namaBarang];
    const satuan = row[idx.satuan];
    const jumlah = Number(row[idx.jumlah]) || 0;
    const ket = row[idx.keterangan];
    const fotoUrl = row[idx.foto];
    const pdfUrl = row[idx.pdf];

    // Hitung Harga
    const hargaSatuan = hargaMap.get(noItem) || 0;
    const totalRp = jumlah * hargaSatuan;

    // Olah Tanggal & Bulan
    const dateObj = row[idx.tanggal] instanceof Date ? row[idx.tanggal] : new Date(row[idx.tanggal]);
    const bulan = (dateObj && !isNaN(dateObj.getTime())) ? bulanList[dateObj.getMonth()] : "";

    // Susun Output (A-S / 19 Kolom)
    output.push([
      row[idx.noTug],     // A
      row[idx.tanggal],   // B
      row[idx.dariGudang],// C
      row[idx.dasar],     // D
      row[idx.ke],        // E
      row[idx.pekerjaan], // F
      row[idx.fungsi],    // G
      row[idx.diserahkan],// H
      row[idx.penerima],  // I
      namaBarang,         // J
      noItem,             // K
      satuan,             // L
      jumlah,             // M
      ket,                // N
      hargaSatuan,        // O
      totalRp,            // P
      bulan,              // Q
      fotoUrl,            // R
      pdfUrl              // S
    ]);
  }

  // 4. Update ke Sheet Pemakaian Berformat OBJEK TABEL (PERBAIKAN DI SINI)
  if (output.length > 0) {
    if (target.getFilter()) target.getFilter().remove();
    
    const lastRowExist = target.getLastRow();
    
    // JIKA ADA DATA LAMA DI DALAM TABEL:
    if (lastRowExist > 1) {
      // 1. Bersihkan dulu seluruh isinya dari baris 2 sampai bawah
      target.getRange(2, 1, lastRowExist - 1, 19).clearContent();
      
      // 2. Jika baris tabelnya terlanjur melar banyak ke bawah, potong sisanya 
      //    tapi sisakan baris ke-2 sebagai wadah utama objek tabel agar tidak rusak
      if (lastRowExist > 2) {
        target.deleteRows(3, lastRowExist - 2);
      }
    }

    // Masukkan data baru (Otomatis format tabelnya akan melar sendiri mengikuti jumlah data)
    target.getRange(2, 1, output.length, 19).setValues(output);
    target.getRange(2, 15, output.length, 2).setNumberFormat('"Rp"#,##0.00');
    
    SpreadsheetApp.flush();
    
    // 5. Jalankan Generate QR Code Pemakaian
    try {
      Utilities.sleep(5000); 
      if (typeof generateQRCodePemakaian === 'function') {
        generateQRCodePemakaian();
      }
      if (typeof hitungRataRataPemakaian === 'function') {
        hitungRataRataPemakaian();
      } else {
        console.warn("Peringatan: Fungsi 'hitungRataRataPemakaian' tidak ditemukan!");
      }
      
    } catch (e) {
      console.error("Gagal di Proses Lanjutan: " + e.message);
    }

    return "Berhasil Sinkron " + output.length + " baris.";
  }

  return "Tidak ada data baru untuk disinkronkan.";
}


// ===== Sync Pemakaian (TUG -> Rumus Pemakaian) =====
function syncTUG8ToMutasi() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sumber = ss.getSheetByName("TUG8");
  const target = ss.getSheetByName("Transfer/Mutasi");
  const hargaSheet = ss.getSheetByName("Database Barang");

  if (!sumber || !target || !hargaSheet) {
    throw new Error("Pastikan sheet 'TUG9', 'Pemakaian', dan 'Database Barang' tersedia.");
  }

  // 1. Ambil Data Harga dari Database Barang
  const hargaDataRaw = hargaSheet.getDataRange().getValues();
  let hargaMap = new Map();
  if (hargaDataRaw.length > 1) {
    hargaDataRaw.shift();
    hargaDataRaw.forEach(r => {
      const kode = r[1] ? r[1].toString().trim() : ""; // Kolom B (Index 1) adalah Kode/No Item
      const hargaVal = Number(r[4]) || 0;             // Kolom E (Index 4) adalah Harga
      hargaMap.set(kode, hargaVal);
    });
  }

  // 2. Ambil Data dari TUG9
  const allSumb = sumber.getDataRange().getValues();
  if (allSumb.length < 2) return "Sumber kosong.";
  const headerSumb = allSumb.shift().map(h => h.toString().trim());

  // Mapping Index berdasarkan Header baru
  const idx = {
    noTug: headerSumb.indexOf("NoTUG8"),
    tanggal: headerSumb.indexOf("Tanggal Transfer"),
    dariGudang: headerSumb.indexOf("Dari Gudang"),
    dasar: headerSumb.indexOf("Dasar Permintaan"),
    ke: headerSumb.indexOf("Dikeluarkan Ke"),
    pekerjaan: headerSumb.indexOf("Pekerjaan"),
    fungsi: headerSumb.indexOf("Fungsi"),
    diserahkan: headerSumb.indexOf("Diserahkan oleh"),
    penerima: headerSumb.indexOf("Penerima"),
    namaBarang: headerSumb.indexOf("Nama Barang"),
    noItem: headerSumb.indexOf("No Item"),
    satuan: headerSumb.indexOf("Satuan"),
    jumlah: headerSumb.indexOf("Jumlah"),
    keterangan: headerSumb.indexOf("Keterangan"),
    foto: headerSumb.indexOf("Foto Barang"),
    pdf: headerSumb.indexOf("Link PDF")
  };

  const output = [];
  const bulanList = ["Januari","Februari","Maret","April","Mei","Juni","Juli","Agustus","September","Oktober","November","Desember"];

  // 3. Proses Data secara Vertikal (Per Baris)
  for (let r = 0; r < allSumb.length; r++) {
    const row = allSumb[r];
    
    // Cek apakah kolom No Item dan Link PDF sudah terisi (sebagai filter data valid/selesai)
    if (!row[idx.noItem] || !row[idx.pdf]) continue;

    const noItem = row[idx.noItem].toString().trim();
    const namaBarang = row[idx.namaBarang];
    const satuan = row[idx.satuan];
    const jumlah = Number(row[idx.jumlah]) || 0;
    const ket = row[idx.keterangan];
    const fotoUrl = row[idx.foto];
    const pdfUrl = row[idx.pdf];

    // Hitung Harga
    const hargaSatuan = hargaMap.get(noItem) || 0;
    const totalRp = jumlah * hargaSatuan;

    // Olah Tanggal & Bulan
    const dateObj = row[idx.tanggal] instanceof Date ? row[idx.tanggal] : new Date(row[idx.tanggal]);
    const bulan = (dateObj && !isNaN(dateObj.getTime())) ? bulanList[dateObj.getMonth()] : "";

    // Susun Output (A-S / 19 Kolom)
    output.push([
      row[idx.noTug],     // A
      row[idx.tanggal],  // B
      row[idx.dariGudang],// C
      row[idx.dasar],     // D
      row[idx.ke],        // E
      row[idx.pekerjaan], // F
      row[idx.fungsi],    // G
      row[idx.diserahkan],// H
      row[idx.penerima],  // I
      namaBarang,         // J
      noItem,             // K
      satuan,             // L
      jumlah,             // M
      ket,                // N
      hargaSatuan,        // O
      totalRp,            // P
      bulan,              // Q
      fotoUrl,            // R
      pdfUrl              // S
    ]);
  }

  // 4. Update ke Sheet Pemakaian
  if (output.length > 0) {
    if (target.getFilter()) target.getFilter().remove();
    
    const lastRowExist = target.getLastRow();
    if (lastRowExist > 1) {
      target.getRange(2, 1, lastRowExist - 1, 19).clearContent();
    }

    target.getRange(2, 1, output.length, 19).setValues(output);
    target.getRange(2, 15, output.length, 2).setNumberFormat('"Rp"#,##0.00');
    
    return "Berhasil Sinkron " + output.length + " baris.";
  }

  return "Tidak ada data baru untuk disinkronkan.";
}

/**
 * Fungsi untuk menyinkronkan data dari sheet "Pemakaian" ke sheet "Alat Kerja & APD"
 * Aman dipanggil berulang kali atau via Time-Driven Trigger.
 */
function syncPemakaianToAlatKerja() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  
  const sheetPemakaian = ss.getSheetByName("Pemakaian");
  const sheetKontrak = ss.getSheetByName("Kontrak Distribusi");
  const sheetAlatKerja = ss.getSheetByName("Alat Kerja & APD");
  
  if (!sheetPemakaian || !sheetKontrak || !sheetAlatKerja) {
    Logger.log("Salah satu sheet tidak ditemukan!");
    return;
  }

  // 1. AMBIL KRITERIA DARI KONTRAK DISTRIBUSI
  const dataKontrak = sheetKontrak.getDataRange().getValues();
  if (dataKontrak.length < 2) return;
  
  const headersKontrak = dataKontrak[0].map(h => String(h).trim());
  const idxKtkUnit = headersKontrak.indexOf("Unit");
  const idxKtkTim = headersKontrak.indexOf("Tim-Armada");
  
  // Simpan set unik kriteria valid: "UNIT|TIM"
  const validPairs = new Set();
  for (let i = 1; i < dataKontrak.length; i++) {
    const u = String(dataKontrak[i][idxKtkUnit] || "").trim().toLowerCase();
    const t = String(dataKontrak[i][idxKtkTim] || "").trim().toLowerCase();
    if (u && t) {
      validPairs.add(`${u}|${t}`);
    }
  }

  // 2. PETAKAN DATA YANG SUDAH ADA DI ALAT KERJA & APD
  const dataAlatKerja = sheetAlatKerja.getDataRange().getValues();
  const headersAlatKerja = dataAlatKerja[0].map(h => String(h).trim());
  
  const idxAkTgl = headersAlatKerja.indexOf("Tanggal Penyerahan");
  const idxAkUnit = headersAlatKerja.indexOf("Unit");
  const idxAkTim = headersAlatKerja.indexOf("Tim/Armada");
  const idxAkNoItem = headersAlatKerja.indexOf("No Item");
  const idxAkNamaBarang = headersAlatKerja.indexOf("Nama Barang");
  const idxAkJumlah = headersAlatKerja.indexOf("Jumlah");
  const idxAkPenerima = headersAlatKerja.indexOf("Penerima");
  
  // Buat Set penampung Unik Key data lama
  const existingRecords = new Set();
  for (let i = 1; i < dataAlatKerja.length; i++) {
    const row = dataAlatKerja[i];
    const tgl = row[idxAkTgl] instanceof Date ? row[idxAkTgl].toISOString().split('T')[0] : String(row[idxAkTgl] || "").trim();
    const unit = String(row[idxAkUnit] || "").trim().toLowerCase();
    const tim = String(row[idxAkTim] || "").trim().toLowerCase();
    const noItem = String(row[idxAkNoItem] || "").trim();
    const nama = String(row[idxAkNamaBarang] || "").trim().toLowerCase();
    const qty = String(row[idxAkJumlah] || "").trim();
    const penerima = String(row[idxAkPenerima] || "").trim().toLowerCase();
    
    // Key identifikasi transaksi
    const uniqueKey = `${tgl}|${unit}|${tim}|${noItem}|${nama}|${qty}|${penerima}`;
    existingRecords.add(uniqueKey);
  }
  
  // 3. READ SHEET PEMAKAIAN & SIKRONKAN
  const dataPemakaian = sheetPemakaian.getDataRange().getValues();
  if (dataPemakaian.length < 2) return;
  
  const headersPemakaian = dataPemakaian[0].map(h => String(h).trim());
  
  const idxPemTgl = headersPemakaian.indexOf("Tanggal Pemakaian");
  const idxPemDikKe = headersPemakaian.indexOf("Dikeluarkan Ke");
  const idxPemKet = headersPemakaian.indexOf("Keterangan");
  const idxPemNoItem = headersPemakaian.indexOf("No Item");
  const idxPemNama = headersPemakaian.indexOf("Nama Barang");
  const idxPemSatuan = headersPemakaian.indexOf("Satuan");
  const idxPemJumlah = headersPemakaian.indexOf("Jumlah");
  const idxPemPenerima = headersPemakaian.indexOf("Penerima");
  const idxPemFoto = headersPemakaian.indexOf("Foto Barang");
  const idxPemPdf = headersPemakaian.indexOf("PDF");
  
  const rowsToInsert = [];
  
  for (let i = 1; i < dataPemakaian.length; i++) {
    const row = dataPemakaian[i];
    
    const unitPem = String(row[idxPemDikKe] || "").trim();
    const timPem = String(row[idxPemKet] || "").trim();
    
    // Cek Kriteria 1: Apakah Dikeluarkan Ke & Keterangan cocok dengan Kontrak Distribusi?
    const pairKey = `${unitPem.toLowerCase()}|${timPem.toLowerCase()}`;
    if (!validPairs.has(pairKey)) {
      continue; // Lewati jika tidak cocok
    }
    
    const tglPem = row[idxPemTgl];
    const tglPemStr = tglPem instanceof Date ? tglPem.toISOString().split('T')[0] : String(tglPem || "").trim();
    const noItemPem = String(row[idxPemNoItem] || "").trim();
    const namaPem = String(row[idxPemNama] || "").trim();
    const jumlahPem = row[idxPemJumlah];
    const penerimaPem = String(row[idxPemPenerima] || "").trim();
    
    // Cek Kriteria 2: Apakah transaksi ini sudah pernah disalin sebelumnya?
    const recordKey = `${tglPemStr}|${unitPem.toLowerCase()}|${timPem.toLowerCase()}|${noItemPem}|${namaPem.toLowerCase()}|${String(jumlahPem).trim()}|${penerimaPem.toLowerCase()}`;
    
    if (existingRecords.has(recordKey)) {
      continue; // Lewati karena data ini sudah ada
    }
    
    // Jika lolos kedua kriteria, susun baris sesuai urutan header "Alat Kerja & APD"
    // Tanggal Penyerahan, Unit, Tim/Armada, No Item, Nama Barang, Satuan, Jumlah, Keterangan, Penerima, Foto Barang, PDF
    rowsToInsert.push([
      tglPem,            // Tanggal Penyerahan
      unitPem,           // Unit
      timPem,            // Tim/Armada
      noItemPem,         // No Item
      namaPem,           // Nama Barang
      row[idxPemSatuan], // Satuan
      jumlahPem,         // Jumlah
      "-",               // Keterangan (sesuai request diisi "-")
      penerimaPem,       // Penerima
      row[idxPemFoto],   // Foto Barang
      row[idxPemPdf]     // PDF
    ]);
    
    // Catat key ke existingRecords agar jika di sheet Pemakaian ada duplikat dalam 1 kali run, tidak ter-copy ganda
    existingRecords.add(recordKey);
  }
  
  // 4. PENULISAN DENGAN BATCH INSERT (SUPER CEPAT)
  if (rowsToInsert.length > 0) {
    const lastRow = sheetAlatKerja.getLastRow();
    sheetAlatKerja.getRange(lastRow + 1, 1, rowsToInsert.length, rowsToInsert[0].length).setValues(rowsToInsert);
    Logger.log(`Berhasil menambahkan ${rowsToInsert.length} data baru ke sheet 'Alat Kerja & APD'.`);
  } else {
    Logger.log("Tidak ada data baru yang memenuhi kriteria untuk disalin.");
  }
}

/**
 * Sinkronisasi TUG10 -> Return
 * Konsep: membaca seluruh detail TUG10 yang sudah memiliki PDF,
 * menyusun ulang sheet Return, dan mempertahankan kolom tambahan
 * yang tidak tersedia di TUG10 untuk baris yang sudah ada.
 */
function syncTUG10ToReturn() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheetTUG10 = ss.getSheetByName("TUG10");
  const sheetReturn = ss.getSheetByName("Return");
  const sheetBarang = ss.getSheetByName("Database Barang");

  if (!sheetTUG10) throw new Error("Sheet 'TUG10' tidak ditemukan.");
  if (!sheetReturn) throw new Error("Sheet 'Return' tidak ditemukan.");
  if (!sheetBarang) throw new Error("Sheet 'Database Barang' tidak ditemukan.");

  const dataTUG10 = sheetTUG10.getDataRange().getValues();
  if (dataTUG10.length < 2) return "Tidak ada data pada sheet TUG10.";

  const headerTUG10 = dataTUG10[0].map(h => String(h).trim());
  const dataReturn = sheetReturn.getDataRange().getValues();
  if (!dataReturn.length || !dataReturn[0].length) {
    throw new Error("Header sheet Return belum tersedia.");
  }
  const headerReturn = dataReturn[0].map(h => String(h).trim());

  const idxTUG10 = {};
  const idxReturn = {};
  const cariIndex = (headers, nama) => headers.findIndex(
    h => String(h).trim().toLowerCase() === nama.toLowerCase()
  );

  const kolomSumberWajib = [
    "NoTUG10", "Diterima Gudang", "Tanggal Return", "Unit", "Pekerjaan", "Fungsi", "Diperiksa oleh",
    "Nama Barang", "No Item", "Satuan", "Jumlah", "Kondisi",
    "Foto Barang", "URL PDF TUG-10"
  ];
  const kolomTargetWajib = [
    "NoTUG10", "Diterima Gudang", "Tanggal Terima", "Unit", "Pekerjaan", "Fungsi", "Diperiksa oleh",
    "Nama Barang", "No Item", "Satuan", "Jumlah", "Kondisi",
    "Harga Satuan", "Total Rupiah", "Bulan", "Foto Barang", "URL PDF TUG10"
  ];

  const sumberTidakAda = kolomSumberWajib.filter(n => cariIndex(headerTUG10, n) < 0);
  const targetTidakAda = kolomTargetWajib.filter(n => cariIndex(headerReturn, n) < 0);
  if (sumberTidakAda.length) {
    throw new Error("Header TUG10 tidak ditemukan: " + sumberTidakAda.join(", "));
  }
  if (targetTidakAda.length) {
    throw new Error("Header Return tidak ditemukan: " + targetTidakAda.join(", "));
  }

  kolomSumberWajib.forEach(n => idxTUG10[n] = cariIndex(headerTUG10, n));
  kolomTargetWajib.forEach(n => idxReturn[n] = cariIndex(headerReturn, n));

  // Build lookup harga berdasarkan No Item di Database Barang.
  const dataBarang = sheetBarang.getDataRange().getValues();
  if (dataBarang.length < 2) {
    throw new Error("Database Barang belum memiliki data harga.");
  }
  const headerBarang = dataBarang[0].map(h => String(h).trim());
  let idxNoItemBarang = cariIndex(headerBarang, "No Item");
  if (idxNoItemBarang < 0) idxNoItemBarang = 1; // kompatibel dengan struktur lama: kolom B

  let idxHargaBarang = cariIndex(headerBarang, "Harga Satuan");
  if (idxHargaBarang < 0) idxHargaBarang = cariIndex(headerBarang, "Harga");
  if (idxHargaBarang < 0) idxHargaBarang = 4; // kompatibel dengan struktur lama: kolom E

  const normalisasi = value => String(value === undefined || value === null ? "" : value)
    .trim().toLowerCase();
  const normalisasiNomor = value => {
    const s = String(value === undefined || value === null ? "" : value).trim();
    return s ? (s.replace(/^0+/, "") || "0") : "";
  };
  const angka = value => {
    if (typeof value === "number") return Number.isFinite(value) ? value : 0;
    const s = String(value === undefined || value === null ? "" : value).trim();
    if (!s) return 0;
    const n = Number(s.replace(/\s/g, "").replace(/\./g, "").replace(",", "."));
    return Number.isFinite(n) ? n : 0;
  };

  const hargaByNoItem = new Map();
  for (let i = 1; i < dataBarang.length; i++) {
    const noItem = dataBarang[i][idxNoItemBarang];
    if (!noItem) continue;
    hargaByNoItem.set(normalisasi(noItem), angka(dataBarang[i][idxHargaBarang]));
  }

  // Simpan kolom tambahan dari Return lama berdasarkan NoTUG10 + No Item.
  // Data ini tidak tersedia di TUG10, jadi jangan ditimpa menjadi kosong.
  const kolomPertahankan = [
    "Mitra", "Dasar Kontrak", "Tanggal Kontrak", "Foto Surat Jalan", "URL PDF TUG3"
  ];
  const oldRowsByKey = new Map();
  for (let i = 1; i < dataReturn.length; i++) {
    const row = dataReturn[i];
    const noTUG10 = normalisasiNomor(row[idxReturn["NoTUG10"]]);
    const noItem = normalisasi(row[idxReturn["No Item"]]);
    if (!noTUG10 || !noItem) continue;
    const key = noTUG10 + "|" + noItem;
    if (!oldRowsByKey.has(key)) oldRowsByKey.set(key, []);
    oldRowsByKey.get(key).push(row);
  }

  const bulanList = [
    "Januari", "Februari", "Maret", "April", "Mei", "Juni",
    "Juli", "Agustus", "September", "Oktober", "November", "Desember"
  ];
  const parseTanggal = value => {
    if (value instanceof Date && !isNaN(value.getTime())) return value;
    const s = String(value === undefined || value === null ? "" : value).trim();
    if (!s) return null;
    const m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
    if (m) {
      const d = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
      return isNaN(d.getTime()) ? null : d;
    }
    const d = new Date(s);
    return isNaN(d.getTime()) ? null : d;
  };

  const output = [];
  let dilewatiTanpaPDF = 0;

  for (let i = 1; i < dataTUG10.length; i++) {
    const row = dataTUG10[i];
    const noTUG10 = row[idxTUG10["NoTUG10"]];
    const noItem = row[idxTUG10["No Item"]];
    const urlPDF = row[idxTUG10["URL PDF TUG-10"]];

    // Ikuti pola sinkronisasi Pemakaian: hanya detail barang yang sudah memiliki PDF.
    if (!noTUG10 || !noItem) continue;
    if (!urlPDF || String(urlPDF).trim() === "") {
      dilewatiTanpaPDF++;
      continue;
    }

    const noItemKey = normalisasi(noItem);
    const hargaSatuan = hargaByNoItem.get(noItemKey) || 0;
    const jumlah = angka(row[idxTUG10["Jumlah"]]);
    const totalRupiah = jumlah * hargaSatuan;
    const tanggalRaw = row[idxTUG10["Tanggal Return"]];
    const tanggalObj = parseTanggal(tanggalRaw);
    const bulan = tanggalObj ? bulanList[tanggalObj.getMonth()] : "";

    const key = normalisasiNomor(noTUG10) + "|" + noItemKey;
    const oldQueue = oldRowsByKey.get(key);
    const oldRow = oldQueue && oldQueue.length ? oldQueue.shift() : null;

    const newRow = new Array(headerReturn.length).fill("");
    const isi = (nama, value) => { newRow[idxReturn[nama]] = value; };

    isi("NoTUG10", String(noTUG10).trim());
    isi("Diterima Gudang", row[idxTUG10["Diterima Gudang"]]);
    isi("Tanggal Terima", tanggalRaw);
    isi("Unit", row[idxTUG10["Unit"]]);
    isi("Pekerjaan", row[idxTUG10["Pekerjaan"]]);
    isi("Fungsi", row[idxTUG10["Fungsi"]]);
    isi("Diperiksa oleh", row[idxTUG10["Diperiksa oleh"]]);
    isi("Nama Barang", row[idxTUG10["Nama Barang"]]);
    isi("No Item", noItem);
    isi("Satuan", row[idxTUG10["Satuan"]]);
    isi("Jumlah", jumlah);
    isi("Kondisi", row[idxTUG10["Kondisi"]]);
    isi("Harga Satuan", hargaSatuan);
    isi("Total Rupiah", totalRupiah);
    isi("Bulan", bulan);
    isi("Foto Barang", row[idxTUG10["Foto Barang"]]);
    isi("URL PDF TUG10", urlPDF);

    if (oldRow) {
      kolomPertahankan.forEach(nama => {
        isi(nama, oldRow[idxReturn[nama]]);
      });
    }

    output.push(newRow);
  }

  // Hindari mengosongkan Return jika saat ini belum ada TUG10 yang PDF-nya siap.
  if (output.length === 0) {
    return "Tidak ada detail TUG10 dengan URL PDF yang siap. Sheet Return tidak diubah. Baris tanpa PDF: " + dilewatiTanpaPDF;
  }

  // Tulis ulang seperti konsep sync TUG4/TUG9: bersihkan data lama lalu isi hasil terbaru.
  if (sheetReturn.getFilter()) sheetReturn.getFilter().remove();
  const lastRow = sheetReturn.getLastRow();
  if (lastRow > 1) {
    sheetReturn.getRange(2, 1, lastRow - 1, headerReturn.length).clearContent();
    if (lastRow > 2) sheetReturn.deleteRows(3, lastRow - 2);
  }

  // Pastikan jumlah baris cukup untuk seluruh hasil sinkronisasi.
  const kebutuhanBaris = output.length + 1;
  if (sheetReturn.getMaxRows() < kebutuhanBaris) {
    sheetReturn.insertRowsAfter(
      sheetReturn.getMaxRows(),
      kebutuhanBaris - sheetReturn.getMaxRows()
    );
  }

  sheetReturn.getRange(2, 1, output.length, headerReturn.length).setValues(output);
  sheetReturn.getRange(2, idxReturn["NoTUG10"] + 1, output.length, 1).setNumberFormat("@");
  sheetReturn.getRange(2, idxReturn["Harga Satuan"] + 1, output.length, 2)
    .setNumberFormat('"Rp"#,##0.00');

  SpreadsheetApp.flush();

  return "Berhasil sinkronisasi " + output.length +
    " detail TUG10 ke Return. Baris tanpa PDF dilewati: " + dilewatiTanpaPDF + ".";
}
