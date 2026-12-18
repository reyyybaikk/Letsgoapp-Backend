/**************************************
 * KONFIGURASI GLOBAL TUG4
 **************************************/
const DEST_FOLDER_PDF_TUG3_4 = '1Ue0JsRPsY5u7_s0FmDpmznFTbpX1GKDX'; // Folder hasil PDF
const INPUT_SHEET_TUG3_4 = 'TUG3&4'; // Sheet database utama (TUG3&4 gabung disini)
const TEMPLATE_TUG3_ID = '1yPNdfmVxRSFonUBD8NskogMBwkyOiB0bq8pdWz9Pplg';
const TEMPLATE_TUG4_ID = '1HEmlJK2EDAHxbpS8DAZO2-gWJ-THXGOX9oCmRD0DWMg';
const TAB_TUG3_NAME = 'TUG-3'; 
const TAB_TUG4_NAME = 'TUG-4';

/************************************************
 * FUNGSI INDUK
 ************************************************/
function jalankanProsesTUG4() {
  Logger.log("Memulai Sinkronisasi Link Approval...");
  
  try {
    // 1. Jalankan fungsi update link Approval
    updateApprovalLink();
    Logger.log("Update Link Approval selesai. Menunggu 3 detik agar data stabil...");

    // 2. Jeda (Sleep) selama 3 detik
    Utilities.sleep(3000);

    // 3. Jalankan proses utama generate PDF TUG4 & TUG3
    Logger.log("Memulai proses generate PDF TUG4 & TUG3...");
    processMergerTUG3_4();
    
    // --- TAMBAHAN PROSES DI BAWAHNYA ---
    
    Logger.log("Menunggu 2 detik sebelum Sinkronisasi TUG 5...");
    Utilities.sleep(2000);

    Logger.log("Memulai Sinkronisasi TUG 5 ke Rumus Permintaan...");
    syncTUG5toRumusPermintaan();
    
    Logger.log("Seluruh rangkaian proses selesai (TUG3, TUG4, & TUG5).");
    
  } catch (e) {
    Logger.log("Terjadi kesalahan pada rangkaian proses: " + e.message);
  }
}

/**************************************
 * PROSES UTAMA MERGER
 **************************************/
function processMergerTUG3_4() {
  const lock = LockService.getScriptLock();
  try {
    // Tunggu maksimal 20 detik jika ada proses lain yang sedang berjalan
    lock.waitLock(20000); 
  } catch (e) {
    Logger.log(">>> [SKIP] Proses dihentikan karena ada trigger lain yang sedang membuat PDF.");
    return; // Keluar dari script, jangan dipaksa jalan agar tidak double
  }

  // --- PROSES UTAMA KODE ANDA ---
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(INPUT_SHEET_TUG3_4);
  const sheetMgr = ss.getSheetByName("Database Manager");
  const sheetPem = ss.getSheetByName("Database Pemeriksa");

  // PENTING: Flush dulu agar script membaca data paling update yang sudah ditulis oleh trigger sebelumnya
  SpreadsheetApp.flush(); 

  const data = sheet.getDataRange().getValues();
  const headers = data[0].map(h => h.toString().trim());

  // Index kolom utama
  const colNoTug = headers.indexOf("NoTUG4");
  const colUrlTUG3 = headers.indexOf("URL PDF TUG3");
  const colUrlTUG4 = headers.indexOf("URL PDF TUG4");
  const colStatusWa = headers.indexOf("Status Wa"); 
  const colStatusProses = headers.indexOf("Status Proses"); 

  // Index kolom TTD
  const ttdColumns = [
    headers.indexOf("Anggota1"),
    headers.indexOf("Anggota2"),
    headers.indexOf("Anggota3"),
    headers.indexOf("Anggota4"),
    headers.indexOf("Anggota5"),
    headers.indexOf("Approval")
  ];

  const sudahDiproses = new Set();

  for (let i = 1; i < data.length; i++) {
    const noTugAktif = data[i][colNoTug];

    if (!noTugAktif || sudahDiproses.has(noTugAktif.toString())) continue;

    // 1. GROUPING
    const barisSama = data.filter(r => r[colNoTug].toString() === noTugAktif.toString());

    // 2. CEK KELENGKAPAN TTD
    let ttdLengkap = barisSama.every(row => {
      return ttdColumns.every(idx => {
        let val = row[idx] ? row[idx].toString().trim() : "";
        return val.includes("http");
      });
    });

    // 3. CEK PDF APAKAH BENAR-BENAR MASIH KOSONG
    const pdfBelumAda = !barisSama[0][colUrlTUG3] || !barisSama[0][colUrlTUG4];

    if (ttdLengkap && pdfBelumAda) {
      try {
        Logger.log(">>> [LOG] TTD Lengkap! Memulai Merger PDF NoTUG: " + noTugAktif);

        const rowData = {};
        headers.forEach((h, j) => rowData[h] = data[i][j]);

        const tglTerima = new Date(rowData["Tanggal Terima"]);
        const tahun = tglTerima.getFullYear();
        const namaHari = getNamaHariIndo(tglTerima);
        const tglIndo = formatTglIndo(tglTerima);

        let infoMgr = lookupManager(sheetMgr, rowData["Diterima Gudang"], rowData["Pekerjaan"]);
        let listPemeriksa = lookupPemeriksa(sheetPem, rowData["Diterima Gudang"], rowData["Fungsi"]);
        // === TARUH INI TEPAT DI ATAS info3 ===
        const tglKontrakRaw = rowData["Tanggal Kontrak"] ? new Date(rowData["Tanggal Kontrak"]) : null;
        const tglKontrakIndo = (tglKontrakRaw && !isNaN(tglKontrakRaw)) ? formatTglIndo(tglKontrakRaw) : "-";

        // Siapkan data untuk Template TUG 3
        const info3 = {
          noTugFull: `Nomor : ${noTugAktif.toString().padStart(3, '0')}/TUG-3/UPKAL2/PLNND/${tahun}`,
          gudang: rowData["Diterima Gudang"],
          fungsi: rowData["Fungsi"],
          pekerjaan: rowData["Pekerjaan"],
          tanggal: tglIndo,
          mitra: rowData["Mitra"],
          // 👇 DI SINI SUDAH BERUBAH JADI FORMAT INDONESIA
          kontrak: `${rowData["Dasar Kontrak"]} Tgl. ${tglKontrakIndo}`, 
          pemeriksa: rowData["Diperiksa oleh"],
          anggota2: listPemeriksa.find(p => p.role === "Anggota2") ? listPemeriksa.find(p => p.role === "Anggota2").nama : "-",
          mengetahui: infoMgr.mengetahui,
          jabatanMgr: infoMgr.jabatan,
          ttdPemeriksa: rowData["TTD Pemeriksa"], 
          ttdAnggota4: rowData["Anggota4"],
          ttdAnggota5: rowData["Anggota5"]
        };

        // Siapkan data untuk Template TUG 4
        const info4 = {
          noTugFull: `Nomor : ${noTugAktif.toString().padStart(3, '0')}/TUG-4/UPKAL2/PLNND/${tahun}`,
          gudang: rowData["Diterima Gudang"],
          teksHari: `Pada hari ini ${namaHari} tanggal ${tglIndo}, pemeriksa terdiri dari :`,
          // 👇 DI SINI JUGA SUDAH OTOMATIS TERFORMAT RAPI
          teksGabungan: `Telah mengadakan pemeriksaan atas barang-barang/spare parts milik PT.PLN Nusa Daya yang diterima dari : ${rowData["Mitra"]}, Tgl. ${tglIndo}. Menurut Surat Pesanan/B.P. Nomor : ${rowData["Dasar Kontrak"]} tanggal : ${tglKontrakIndo} yang diterima di Gudang PT PLN Nusa Daya ${rowData["Diterima Gudang"]}, dan menyatakan sebagai berikut :`,
          listPemeriksa: listPemeriksa,
          ttd: {
            anggota1: rowData["Anggota1"],
            anggota2: rowData["Anggota2"],
            anggota3: rowData["Anggota3"],
            anggota4: rowData["Anggota4"],
            anggota5: rowData["Anggota5"],
            approval: rowData["Approval"]
          }
        };

        // GENERATE PDF 
        const urlTUG3 = generateTUG3(info3, barisSama, headers);
        const urlTUG4 = generateTUG4(info4, barisSama, headers);

        // UPDATE SEMUA BARIS YANG NOTUG-NYA SAMA
        for (let k = 1; k < data.length; k++) {
          if (data[k][colNoTug].toString() === noTugAktif.toString()) {
            sheet.getRange(k + 1, colUrlTUG3 + 1).setValue(urlTUG3);
            sheet.getRange(k + 1, colUrlTUG4 + 1).setValue(urlTUG4);
            sheet.getRange(k + 1, colStatusWa + 1).setValue("PDF Berhasil Dibuat");
            sheet.getRange(k + 1, colStatusProses + 1).setValue("Done/Selesai");
          }
        }
        
        // ⚠️ KRITIKAL: Paksa Google Sheets menyimpan link detik ini juga sebelum loop lanjut
        SpreadsheetApp.flush();

        // Kirim Notifikasi WA
        sendWhatsAppPenerimaan(info3, urlTUG4, urlTUG3, rowData);

        sudahDiproses.add(noTugAktif.toString());
        Logger.log("Selesai Memproses Grup NoTUG: " + noTugAktif);
        
      } catch (e) {
        Logger.log("Gagal memproses PDF pada NoTUG " + noTugAktif + ": " + e.message);
      }
    } else if (!ttdLengkap && pdfBelumAda) {
      Logger.log(">>> [SKIP] NoTUG " + noTugAktif + " dilewati karena TTD belum lengkap.");
    }
  }
  lock.releaseLock();
}

/**************************************
 * FUNGSI GENERATE PDF TUG-3
 **************************************/
function generateTUG3(info, items, headers) {
  const tempFile = DriveApp.getFileById(TEMPLATE_TUG3_ID).makeCopy("TUG3_" + info.noTugFull);
  const tempSS = SpreadsheetApp.openById(tempFile.getId());
  const tempSheet = tempSS.getSheetByName(TAB_TUG3_NAME);

  // Isi Header
  tempSheet.getRange('A5').setValue(info.noTugFull);
  tempSheet.getRange('C7').setValue(info.gudang);
  tempSheet.getRange('C8').setValue(info.fungsi);
  tempSheet.getRange('I115').setValue(info.fungsi);
  tempSheet.getRange('C9').setValue(info.pekerjaan);
  tempSheet.getRange('H7').setValue(info.tanggal);
  tempSheet.getRange('H8').setValue(info.mitra);
  tempSheet.getRange('H9').setValue(info.kontrak);
  tempSheet.getRange('G124').setValue(info.anggota2);
  tempSheet.getRange('A124').setValue(info.mengetahui);
  tempSheet.getRange('A118').setValue(info.jabatanMgr);

  // OPTIMASI BATCH: Isi data tabel di dalam RAM
  const rangeTabel = tempSheet.getRange("A13:I113");
  const valuesTabel = rangeTabel.getValues();
  
  let totalHargaAll = 0;
  const idxNama = headers.indexOf("Nama Barang");
  const idxNoItem = headers.indexOf("No Item");
  const idxSatuan = headers.indexOf("Satuan");
  const idxJumlah = headers.indexOf("Jumlah");
  const idxHarga = headers.indexOf("Harga Satuan");
  const idxKet = headers.indexOf("Keterangan");

  let jumlahItemAktif = 0;

  items.forEach((item, idx) => {
    if (idx < 101) {
      const jumlah = parseFloat(item[idxJumlah]) || 0;
      const harga = parseFloat(item[idxHarga]) || 0;
      const total = jumlah * harga;
      totalHargaAll += total;

      valuesTabel[idx][0] = idx + 1;         
      valuesTabel[idx][1] = item[idxNama];   
      valuesTabel[idx][3] = item[idxNoItem]; 
      valuesTabel[idx][4] = item[idxSatuan]; 
      valuesTabel[idx][5] = jumlah;           
      valuesTabel[idx][6] = harga;            
      valuesTabel[idx][7] = total;            
      valuesTabel[idx][8] = item[idxKet];    

      if (item[idxNama]) {
        jumlahItemAktif++;
      }
    }
  });

  // Siram data sekaligus (Hanya 1 API Call)
  rangeTabel.setValues(valuesTabel);
  tempSheet.getRange('H114').setValue(totalHargaAll);

  // 1. JALANKAN HIDEROWS TERLEBIH DAHULU (Sesuai masukan Boss)
  let startHideRow = null;
  let rowCountToHide = 0;
  for (let i = 0; i < valuesTabel.length; i++) {
    if (!valuesTabel[i][1]) {
      if (startHideRow === null) startHideRow = 13 + i;
      rowCountToHide++;
    } else {
      if (startHideRow !== null) {
        tempSheet.hideRows(startHideRow, rowCountToHide);
        startHideRow = null;
        rowCountToHide = 0;
      }
    }
  }
  if (startHideRow !== null) tempSheet.hideRows(startHideRow, rowCountToHide);

  // ⚠️ KRITIKAL: Flush perubahan hiderows agar posisi baris yang baru ter-update di sistem Google Sheets
  SpreadsheetApp.flush();

  // 2. TANDA TANGAN (Tetap ditembak ke cell asli di template karena struktur object-nya ikut bergeser secara internal)
  insertImageToCellTug4(tempSheet, info.ttdPemeriksa, 'G119:I119', 100);
  insertImageToCellTug4(tempSheet, info.ttdAnggota4, 'D119:F119', 100);
  insertImageToCellTug4(tempSheet, info.ttdAnggota5, 'A119:C119', 100);

  // 3. LOGIKA PAGE BREAK DINAMIS SETELAH HIDE ROWS
  let barisPotongHalaman = null;
  
  // Jika barang yang tercetak banyak (di atas 25 item), setelah di-hide baris TTD pasti rawan terpotong kertas
  if (jumlahItemAktif > 25) {
    // Karena baris kosong sudah dihide, kita langsung potong tepat pada baris Akun Pembebanan / TTD (Baris 115 asli template)
    barisPotongHalaman = 115; 
    Logger.log(">>> [Page Break] Item aktif > 25 setelah HideRows. Page break dieksekusi di baris 115.");
  }

  // Masukkan variabel barisPotongHalaman ke parameter ke-4 fungsi exportToPdf
  const url = exportToPdf(tempSS, tempSheet, false, barisPotongHalaman);
  
  tempFile.setTrashed(true);
  return url;
}

/**************************************
 * FUNGSI GENERATE PDF TUG-4
 **************************************/
function generateTUG4(info, items, headers) {
  const tempFile = DriveApp.getFileById(TEMPLATE_TUG4_ID).makeCopy("TUG4_" + info.noTugFull);
  const tempSS = SpreadsheetApp.openById(tempFile.getId());
  const tempSheet = tempSS.getSheetByName(TAB_TUG4_NAME);

  tempSheet.getRange('A7').setValue(info.noTugFull);
  tempSheet.getRange('H4').setValue(info.gudang);
  tempSheet.getRange('A9').setValue(info.teksHari);
  tempSheet.getRange('A18').setValue(info.teksGabungan);

  // Pemeriksa Mapping
  info.listPemeriksa.forEach(p => {
    if (p.role === "Anggota5") { tempSheet.getRange('B12').setValue(p.nama); tempSheet.getRange('D12').setValue(p.jabatan); }
    if (p.role === "Anggota4") { tempSheet.getRange('B13').setValue(p.nama); tempSheet.getRange('D13').setValue(p.jabatan); }
    if (p.role === "Anggota3") { tempSheet.getRange('B14').setValue(p.nama); tempSheet.getRange('D14').setValue(p.jabatan); }
    if (p.role === "Anggota2") { tempSheet.getRange('B15').setValue(p.nama); tempSheet.getRange('D15').setValue(p.jabatan); }
    if (p.role === "Anggota1") { tempSheet.getRange('B16').setValue(p.nama); tempSheet.getRange('D16').setValue(p.jabatan); }
  });

  // OPTIMASI BATCH: Isi data tabel TUG4 di memori RAM
  const rangeTabel = tempSheet.getRange("A24:H124");
  const valuesTabel = rangeTabel.getValues();
  
  const idxNama = headers.indexOf("Nama Barang");
  const idxNoItem = headers.indexOf("No Item");
  const idxJumlah = headers.indexOf("Jumlah");
  const idxKet = headers.indexOf("Keterangan");

  items.forEach((item, idx) => {
    if (idx < 101) {
      valuesTabel[idx][0] = idx + 1;         
      valuesTabel[idx][1] = item[idxNama];   
      valuesTabel[idx][4] = item[idxNoItem]; 
      valuesTabel[idx][5] = item[idxJumlah]; 
      valuesTabel[idx][7] = item[idxKet];    
    }
  });

  rangeTabel.setValues(valuesTabel);

  // OPTIMASI BATCH HIDE ROWS: Sembunyikan baris kosong sekaligus
  let startHideRow = null;
  let rowCountToHide = 0;
  for (let i = 0; i < valuesTabel.length; i++) {
    if (!valuesTabel[i][1]) {
      if (startHideRow === null) startHideRow = 24 + i;
      rowCountToHide++;
    } else {
      if (startHideRow !== null) {
        tempSheet.hideRows(startHideRow, rowCountToHide);
        startHideRow = null;
        rowCountToHide = 0;
      }
    }
  }
  if (startHideRow !== null) tempSheet.hideRows(startHideRow, rowCountToHide);

  // Tanda Tangan
  insertImageToCellTug4(tempSheet, info.ttd.anggota1, 'G16:H16', 60);
  insertImageToCellTug4(tempSheet, info.ttd.anggota2, 'I15:J15', 60);
  insertImageToCellTug4(tempSheet, info.ttd.anggota3, 'G14:H14', 60);
  insertImageToCellTug4(tempSheet, info.ttd.anggota4, 'I13:J13', 60);
  insertImageToCellTug4(tempSheet, info.ttd.anggota5, 'G12:H12', 60);
  insertImageToCellTug4(tempSheet, info.ttd.approval, 'E128:J128', 100);

  const url = exportToPdf(tempSS, tempSheet, true);
  tempFile.setTrashed(true);
  return url;
}

/**************************************
 * HELPER FUNCTIONS (Wajib Ada)
 **************************************/
function lookupManager(sheet, gudang, pekerjaan) {
  const data = sheet.getDataRange().getValues();
  const headers = data[0].map(h => h.toString().trim());

  // --- KONSEP DEEP CLEANING ---
  const sGudang = String(gudang || "").trim().toLowerCase();
  const sPekerjaan = String(pekerjaan || "").trim().toLowerCase();

  for (let i = 1; i < data.length; i++) {
    let dbGudang = String(data[i][headers.indexOf("Gudang")] || "").trim().toLowerCase();
    let dbPekerjaan = String(data[i][headers.indexOf("Pekerjaan")] || "").trim().toLowerCase();

    if (dbGudang === sGudang && dbPekerjaan === sPekerjaan) {
      return { 
        mengetahui: data[i][headers.indexOf("Mengetahui")], 
        jabatan: data[i][headers.indexOf("Jabatan")] 
      };
    }
  }
  return { mengetahui: "-", jabatan: "-" };
}

function lookupPemeriksa(sheet, gudang, fungsiTug) {
  const data = sheet.getDataRange().getValues();
  const headers = data[0].map(h => h.toString().trim());
  
  // --- KONSEP DEEP CLEANING & MAPPING FUNGSI ---
  const sGudang = String(gudang || "").trim().toLowerCase();
  let sFungsi = String(fungsiTug || "").trim().toLowerCase();

  // Logika Pemetaan: Mengarahkan input TUG ke kategori Database
  const grupDistribusi = ["distribusi", "transmisi", "pelayanan pelanggan", "beyond kwh"];
  
  if (grupDistribusi.indexOf(sFungsi) !== -1) {
    sFungsi = "operasi distribusi"; 
  } else if (sFungsi === "pembangkit") {
    sFungsi = "operasi pembangkit";
  }
  // Jika tidak masuk kategori di atas, dia akan mencari sesuai teks aslinya (default)

  let results = [];
  for (let i = 1; i < data.length; i++) {
    // Indexing kolom dari database
    let idxGudang = headers.indexOf("Gudang");
    let idxFungsi = headers.indexOf("Fungsi");
    let idxRole = headers.indexOf("Role");
    let idxJabatan = headers.indexOf("Jabatan");
    let idxNama = headers.indexOf("Pemeriksa"); // Ganti 'Nama' jika di DB kolomnya bernama 'Nama'

    let dbGudang = String(data[i][idxGudang] || "").trim().toLowerCase();
    let dbFungsi = String(data[i][idxFungsi] || "").trim().toLowerCase();

    if (dbGudang === sGudang && dbFungsi === sFungsi) {
      results.push({ 
        role: data[i][idxRole], 
        jabatan: data[i][idxJabatan], 
        nama: data[i][idxNama] 
      });
    }
  }

  // Log untuk debugging jika data tidak ketemu
  if (results.length === 0) {
    Logger.log(">>> Pemeriksa TIDAK KETEMU: Gudang [" + sGudang + "] & Fungsi Cari [" + sFungsi + "]");
  }

  return results;
}

function exportToPdf(ss, sheet, isPortrait, customPageBreakRow) {
  const token = ScriptApp.getOAuthToken();
  let url = `https://docs.google.com/spreadsheets/d/${ss.getId()}/export?` + 
              `format=pdf&size=A4` +
              `&portrait=${isPortrait}` + 
              `&fitw=true&gridlines=false` + 
              `&gid=${sheet.getSheetId()}` +
              `&top_margin=0.40&bottom_margin=0.40&left_margin=0.3&right_margin=0.3` +
              `&keepwithnext=true`; // 🌟 MEMAKSA BARIS TTD TIDAK TERPOTONG DI TENGAH

  // Setting Page Break otomatis jika dipicu syarat tertentu
  if (customPageBreakRow) {
    const pageBreakConfig = JSON.stringify([{ "row_index": customPageBreakRow - 1, "action": 1 }]);
    url += `&horizontal_pagebreaks=${encodeURIComponent(pageBreakConfig)}`;
    Logger.log(">>> [Page Break Script] Mengaktifkan potongan halaman di baris: " + customPageBreakRow);
  }
              
  const res = UrlFetchApp.fetch(url, { headers: { 'Authorization': 'Bearer ' + token } });
  const pdf = DriveApp.getFolderById(DEST_FOLDER_PDF_TUG3_4).createFile(res.getBlob().setName(ss.getName() + ".pdf"));
  return pdf.getUrl();
}

function insertImageToCellTug4(sheet, url, cellAddress, maxHeight) {
  // Validasi awal: jika cell TTD kosong atau diisi strip (-), langsung lewati
  if (!url || url.length < 10 || url.trim() === "-") return;

  try {
    let imgBlob = null;
    const urlStr = url.toString().trim();

    // 🧠 LOGIKA PINTAR DETEKSI SUMBER LINK
    if (urlStr.includes("supabase.co") || (urlStr.includes("http") && !urlStr.includes("drive.google.com"))) {
      
      // === JALUR 1: SUPABASE / URL WEB ===
      Logger.log(">>> [DETEKSI] TTD via Supabase untuk cell " + cellAddress);
      const response = UrlFetchApp.fetch(urlStr, { muteHttpExceptions: true });
      
      if (response.getResponseCode() === 200) {
        imgBlob = response.getBlob();
      } else {
        Logger.log("⚠️ Gagal download TTD Supabase. HTTP Status: " + response.getResponseCode());
        return; // Keluar dari fungsi jika download gagal agar tidak error
      }

    } else {
      
      // === JALUR 2: GOOGLE DRIVE LAMA ===
      Logger.log(">>> [DETEKSI] TTD via Google Drive untuk cell " + cellAddress);
      const fileId = extractFileId(urlStr);
      if (!fileId) {
        Logger.log("⚠️ Link Google Drive tidak valid / ID tidak ketemu.");
        return;
      }
      imgBlob = DriveApp.getFileById(fileId).getBlob();
    }

    // Jika blob gambar berhasil didapatkan, gasss masukkan ke Sheet
    if (imgBlob) {
      const range = sheet.getRange(cellAddress);
      const startRow = range.getRow();
      const startCol = range.getColumn();
      
      // Eksekusi penempelan gambar ke cell target
      const image = sheet.insertImage(imgBlob, startCol, startRow);
      
      // 1. Atur Ukuran Proposional (Menjaga Rasio Gambar)
      const originalWidth = image.getWidth();
      const originalHeight = image.getHeight();
      const ratio = originalWidth / originalHeight;
      
      const newHeight = maxHeight;
      const newWidth = maxHeight * ratio;
      
      image.setHeight(newHeight);
      image.setWidth(newWidth);
      
      // 2. Logika Center Horizontal (Rata Tengah Kiri-Kanan)
      let totalWidth = 0;
      for (let i = 0; i < range.getNumColumns(); i++) {
        totalWidth += sheet.getColumnWidth(startCol + i);
      }
      if (totalWidth > newWidth) {
        const xOffset = (totalWidth - newWidth) / 2;
        image.setAnchorCellXOffset(xOffset);
      }

      // 3. Logika Center Vertikal (Rata Tengah Atas-Bawah)
      // Catatan: Jika gambar terlalu naik, ubah nilai yOffset ini ke angka positif (misal: 5 atau 10)
      const yOffset = 5; 
      image.setAnchorCellYOffset(yOffset);
    }

  } catch (e) {
    // try...catch di sini mengunci agar kalau gambar bermasalah, tabel barang Anda di PDF TETAP MUNCUL!
    Logger.log("❌ Error pada fungsi insertImage di cell " + cellAddress + ": " + e.message);
  }
}

function extractFileId(url) {
  const match = url.match(/[-\w]{25,}/);
  return match ? match[0] : null;
}

function getNamaHariIndo(date) {
  const hari = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];
  return hari[date.getDay()];
}

function formatTglIndo(date) {
  const bulan = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];
  return `${date.getDate()} ${bulan[date.getMonth()]} ${date.getFullYear()}`;
}

/**************************************
 * FUNGSI KIRIM WA PENERIMAAN
 **************************************/
function sendWhatsAppPenerimaan(info3, pdfUrlTUG4, pdfUrlTUG3, rowData) {
  const fotoBarang = rowData["Foto Barang"] || "-";
  const fotoSuratJalan = rowData["Foto Surat Jalan"] || "-";

  const baseMessage = `*NOTIFIKASI PENERIMAAN BARANG (TUG 4 & TUG3)*

Halo Tim, terlampir dokumen penerimaan barang:
- *No TUG:* ${info3.noTugFull}
- *Mitra:* ${info3.mitra}
- *Gudang:* ${info3.gudang}
- *Tanggal:* ${info3.tanggal}

*🔗 LINK DOKUMEN:*
- PDF TUG 4: ${pdfUrlTUG4}
- PDF TUG 3: ${pdfUrlTUG3}

*📸 FOTO DOKUMENTASI:*
- Foto Barang: ${fotoBarang}
- Foto Surat Jalan: ${fotoSuratJalan}

Mohon dicek kembali. Terima Kasih.`;

  const payload = {
    device_id: "b4fe5446106e27f64816488fa45a6b08",
    group: "Monitoring Material/Alat Kerja/APD", 
    message: baseMessage
  };

  try {
    UrlFetchApp.fetch("https://app.whacenter.com/api/sendGroup", {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify(payload),
      muteHttpExceptions: true
    });
    Logger.log("WA Terkirim untuk TUG: " + info3.noTugFull);
  } catch (e) {
    Logger.log("Gagal kirim WA: " + e.message);
  }
}


function updateApprovalLink() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(INPUT_SHEET_TUG3_4);

  if (!sheet) {
    throw new Error("Sheet TUG3&4 tidak ditemukan.");
  }

  const data = sheet.getDataRange().getValues();

  if (data.length < 2) return;

  const headers = data[0].map(h => String(h).trim());

  // Cari posisi kolom berdasarkan nama header
  const requiredHeaders = [
    "NoTUG4",
    "Foto Barang",
    "Foto Surat Jalan",
    "TTD Pemeriksa",
    "Anggota1",
    "Anggota2",
    "Anggota3",
    "Anggota4",
    "Anggota5",
    "Approval"
  ];

  const col = {};

  requiredHeaders.forEach(name => {
    col[name] = headers.indexOf(name);

    if (col[name] === -1) {
      throw new Error("Header tidak ditemukan: " + name);
    }
  });

  const linkFolder =
    "https://drive.google.com/file/d/1Gx3Qe8m0a2m_ndzkX1bJEn0XRxC1w7xO/view";

  // Validasi bahwa isi kolom benar-benar berupa URL
  const isValidLink = value => {
    const val = String(value ?? "").trim().toLowerCase();

    return val.startsWith("http://") ||
           val.startsWith("https://");
  };

  // 1. Kelompokkan seluruh baris berdasarkan NoTUG4
  const grouped = new Map();

  for (let i = 1; i < data.length; i++) {
    const noTug = String(data[i][col["NoTUG4"]] ?? "").trim();

    if (!noTug) continue;

    if (!grouped.has(noTug)) {
      grouped.set(noTug, []);
    }

    grouped.get(noTug).push({
      rowIndex: i + 1,
      values: data[i]
    });
  }

  // 2. Periksa seluruh baris pada setiap NoTUG4
  for (const [noTug, rows] of grouped.entries()) {

    const syaratLengkap = rows.every(item => {
      return [
        "Foto Barang",
        "Foto Surat Jalan",
        "TTD Pemeriksa",
        "Anggota1",
        "Anggota2",
        "Anggota3",
        "Anggota4",
        "Anggota5"
      ].every(header => {
        return isValidLink(item.values[col[header]]);
      });
    });

    // Jika satu saja syarat belum terpenuhi, jangan isi Approval
    if (!syaratLengkap) {
      Logger.log(
        "NoTUG " + noTug +
        " dilewati. Foto atau tanda tangan belum lengkap."
      );
      continue;
    }

    // 3. Jika seluruh syarat lengkap, isi link Approval
    rows.forEach(item => {
      const nilaiApproval = String(
        item.values[col["Approval"]] ?? ""
      ).trim();

      if (!nilaiApproval) {
        sheet.getRange(
          item.rowIndex,
          col["Approval"] + 1
        ).setValue(linkFolder);

        Logger.log(
          "Approval otomatis diberikan untuk NoTUG " + noTug +
          " pada baris " + item.rowIndex
        );
      }
    });
  }

  SpreadsheetApp.flush();

  Logger.log("Pemeriksaan otomatis Approval selesai.");
}


/**
 * JALANKAN INI DENGAN TRIGGER TIME-DRIVEN (EVERY 1 MINUTE)
 * (REVISED: Otak Monitoring - Update Status Tiap Menit + Handle Jeda WA 5 Jam)
 */
function autoScanAndSendTUG4() {
  const lock = LockService.getScriptLock();
  try {
    if (!lock.tryLock(30000)) return; 

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName("TUG3&4");
    const data = sheet.getDataRange().getValues();
    const headers = data[0];
    
    const idxNoTug = headers.indexOf("NoTUG4");
    const idxStatus = headers.indexOf("Status Proses");
    const idxLastSent = headers.indexOf("Last Sent");
    
    if (idxNoTug === -1 || idxStatus === -1 || idxLastSent === -1) return;

    const now = new Date().getTime();
    const limaJam = 5 * 60 * 60 * 1000; 
    const processedTugs = new Set();

    for (let i = 1; i < data.length; i++) {
      let noTug = data[i][idxNoTug] ? data[i][idxNoTug].toString().trim() : "";
      if (!noTug || processedTugs.has(noTug)) continue;

      let barisSama = data.filter(r => {
        let rNoTug = r[idxNoTug] ? r[idxNoTug].toString().trim() : "";
        return rNoTug === noTug;
      });

      let statusSekarang = data[i][idxStatus] ? data[i][idxStatus].toString().trim() : "";
      
      let lastSentVal = data[i][idxLastSent];
      let lastSentTime = 0;
      if (lastSentVal) {
        let dateObj = new Date(lastSentVal);
        lastSentTime = isNaN(dateObj.getTime()) ? 0 : dateObj.getTime();
      }

      const idxFotoBarang = headers.indexOf("Foto Barang"); 
      const idxFotoSJ = headers.indexOf("Foto Surat Jalan");
      let urlFotoBarang = "";
      let urlFotoSJ = "";
      
      for (let r of barisSama) {
        let fB = r[idxFotoBarang] ? r[idxFotoBarang].toString().trim() : "";
        let fS = r[idxFotoSJ] ? r[idxFotoSJ].toString().trim() : "";
        if (!urlFotoBarang && fB.includes("http")) urlFotoBarang = fB;
        if (!urlFotoSJ && fS.includes("http")) urlFotoSJ = fS;
        if (urlFotoBarang && urlFotoSJ) break;
      }

      let statusRiilTerbaru = statusSekarang;

      if (!urlFotoBarang || !urlFotoSJ) {
        statusRiilTerbaru = "Foto Belum Lengkap";
      } else {
        if (statusSekarang === "Foto Belum Lengkap" || statusSekarang === "Updated") {
          statusRiilTerbaru = "Foto Lengkap";
        } else {
          let daftarBelumTtd = hitungDaftarBelumTtd(barisSama, headers);
          if (daftarBelumTtd.length > 0) {
            statusRiilTerbaru = "Menunggu E-sign: " + daftarBelumTtd.join(", ");
          } else {
            statusRiilTerbaru = "Done/Selesai";
          }
        }
      }

      if (statusSekarang !== statusRiilTerbaru) {
        updateStatusMassal(noTug, statusRiilTerbaru);
        statusSekarang = statusRiilTerbaru;
      }

      if (statusSekarang === "Done/Selesai" || statusSekarang === "Foto Belum Lengkap") {
        processedTugs.add(noTug);
        continue;
      }

      let gasKirimWA = false;

      if (statusSekarang === "Foto Lengkap") {
        gasKirimWA = true; 
      } else if (statusSekarang.includes("Menunggu E-sign") || statusSekarang === "⏳ Sedang Proses WA...") {
        if (now - lastSentTime > limaJam) {
          gasKirimWA = true; 
        }
      }

      if (gasKirimWA) {
        processedTugs.add(noTug); 
        prosesKirimTUG4(noTug); 
        Utilities.sleep(2000); 
      }
    }
  } catch (e) {
    console.log("Error Utama AutoScan: " + e.message);
  } finally {
    lock.releaseLock();
  }
}

/**
 * FUNGSI UTAMA PEMICU PESAN TUG4
 * (REVISED: Murni Hanya Mengurus Pengiriman WA Sesuai Kolom yang Masih Kosong)
 */
function prosesKirimTUG4(noTugTarget) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName("TUG3&4");
  let targetStr = noTugTarget.toString().trim();

  try {
    const data = sheet.getDataRange().getValues();
    const headers = data[0];
    const idxNoTug = headers.indexOf("NoTUG4");
    const idxFotoBarang = headers.indexOf("Foto Barang"); 
    const idxFotoSJ = headers.indexOf("Foto Surat Jalan");

    let barisSama = [];
    let firstRowIndex = -1;

    for (let i = 0; i < data.length; i++) {
      let currentNoTug = data[i][idxNoTug] ? data[i][idxNoTug].toString().trim() : "";
      if (currentNoTug === targetStr) {
        if (firstRowIndex === -1) firstRowIndex = i + 1; 
        barisSama.push(data[i]);
      }
    }

    if (barisSama.length === 0) return "NoTUG Tidak Ditemukan";

    // Ambil Link Foto Scan dari Cluster
    let urlFotoBarang = "";
    let urlFotoSJ = "";
    for (let r of barisSama) {
      let fB = r[idxFotoBarang] ? r[idxFotoBarang].toString().trim() : "";
      let fS = r[idxFotoSJ] ? r[idxFotoSJ].toString().trim() : "";
      if (!urlFotoBarang && fB.includes("http")) urlFotoBarang = fB;
      if (!urlFotoSJ && fS.includes("http")) urlFotoSJ = fS;
      if (urlFotoBarang && urlFotoSJ) break;
    }

    // Jika foto belum lengkap, jangan kirim WA dulu, set status ke Foto Belum Lengkap
    if (!urlFotoBarang || !urlFotoSJ) {
      updateStatusMassal(targetStr, "Foto Belum Lengkap");
      return "Gagal: Foto Belum Lengkap";
    }

    // Hitung siapa saja yang belum TTD saat ini
    let daftarBelumTtd = hitungDaftarBelumTtd(barisSama, headers);

    if (daftarBelumTtd.length === 0) {
      updateStatusMassal(targetStr, "Done/Selesai");
      return "Done/Selesai";
    }

    // Set Status Sementara ke Sedang Proses WA agar user tahu sistem sedang bekerja mengirim pesan
    updateStatusMassal(targetStr, "⏳ Sedang Proses WA...");

    let jumlahPesanTerkirim = 0;
    const daftarRole = ["Anggota1", "Anggota2", "Anggota3", "Anggota4", "Anggota5"];

    // Kirim WhatsApp HANYA kepada anggota yang terdeteksi belum TTD
    daftarRole.forEach(roleName => {
      if (daftarBelumTtd.indexOf(roleName) !== -1) {
        let noHP = cariNoHPDinamis(
          barisSama[0][headers.indexOf("Diterima Gudang")], 
          barisSama[0][headers.indexOf("Fungsi")], 
          roleName
        );
        if (noHP) {
          kirimNotifikasi(firstRowIndex, targetStr, noHP, roleName, roleName.toLowerCase().replace(/\s+/g, ''), "TUG4", urlFotoBarang, urlFotoSJ);
          jumlahPesanTerkirim++;
        }
      }
    });

    // Kirim WhatsApp ke Approval jika belum TTD
    if (daftarBelumTtd.indexOf("Approval") !== -1) {
      let noHPApproval = cariNoHPDinamis(
        barisSama[0][headers.indexOf("Diterima Gudang")], 
        barisSama[0][headers.indexOf("Fungsi")], 
        "Approval"
      );
      if (noHPApproval) {
        kirimNotifikasi(firstRowIndex, targetStr, noHPApproval, "Approval", "approval", "TUG4", urlFotoBarang, urlFotoSJ);
        jumlahPesanTerkirim++;
      }
    }

    // Kembalikan label status riil dan catat waktu pengiriman terakhir (Last Sent)
    const labelFinal = "Menunggu E-sign: " + daftarBelumTtd.join(", ");
    updateStatusMassal(targetStr, labelFinal); 
    return "OK: " + labelFinal;

  } catch (e) {
    console.error("Crash Sistem saat Proses Kirim WA: " + e.message);
    updateStatusMassal(targetStr, "Menunggu E-sign");
    return "Error: " + e.message;
  }
}

/**
 * FUNGSI SEPARASI: Khusus Menghitung Siapa Saja yang Belum TTD Secara Riil
 */
function hitungDaftarBelumTtd(barisSama, headers) {
  let daftarBelumTtd = [];
  const daftarRole = ["Anggota1", "Anggota2", "Anggota3", "Anggota4", "Anggota5"];

  // 1. Cek Anggota 1-5
  daftarRole.forEach(roleName => {
    let colIdx = headers.indexOf(roleName); 
    if (colIdx !== -1) {
      let sudahTtd = barisSama.some(r => {
        let isi = r[colIdx] ? r[colIdx].toString().trim() : "";
        return (isi !== "" && isi !== "-");
      });
      if (!sudahTtd) {
        daftarBelumTtd.push(roleName);
      }
    }
  });

  // 2. Cek Approval
  const idxApproval = headers.indexOf("Approval");
  if (idxApproval !== -1) {
    let approvalSudahTtd = barisSama.some(r => {
      let isi = r[idxApproval] ? r[idxApproval].toString().trim() : "";
      return (isi !== "" && isi !== "-");
    });
    if (!approvalSudahTtd) {
      daftarBelumTtd.push("Approval");
    }
  }

  return daftarBelumTtd;
}

/**
 * Fungsi Pembantu: Update Status di SEMUA baris yang NoTUG-nya sama
 */
function updateStatusMassal(noTugTarget, labelStatus) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName("TUG3&4");
  const data = sheet.getDataRange().getValues();
  const headers = data[0];
  const idxNoTug = headers.indexOf("NoTUG4");
  const idxStatus = headers.indexOf("Status Proses");
  const idxLastSent = headers.indexOf("Last Sent");
  const waktu = new Date();

  let targetStr = noTugTarget.toString().trim();

  for (let i = 1; i < data.length; i++) {
    let currentNoTug = data[i][idxNoTug] ? data[i][idxNoTug].toString().trim() : "";
    if (currentNoTug === targetStr) {
      sheet.getRange(i + 1, idxStatus + 1).setValue(labelStatus);
      if (idxLastSent !== -1) {
        // Kolom Last Sent hanya ter-update jika teksnya memuat 'Menunggu E-sign' atau 'Foto Belum Lengkap' saat WA terkirim
        if (labelStatus.includes("Menunggu E-sign") || labelStatus.includes("Foto Belum Lengkap")) {
          sheet.getRange(i + 1, idxLastSent + 1).setValue(waktu);
        }
      }
    }
  }
  SpreadsheetApp.flush(); 
}

/**
 * FUNGSI TOMBOL APLIKASI (DI-FIX AGAR MATCH DENGAN CALLING SCRIPT)
 */
function triggerPesanTUG4(noTugTarget) {
  if (!noTugTarget) return "Error: Parameter NoTUG Kosong";
  return prosesKirimTUG4(String(noTugTarget).trim());
}

// Tambahkan parameter namaPemeriksa di akhir fungsi
function cariNoHPDinamis(gudang, fungsiTug, roleTarget) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const db = ss.getSheetByName("Database Pemeriksa");
  if (!db) {
    Logger.log("!!! ERROR: Sheet 'Database Pemeriksa' tidak ditemukan!");
    return null;
  }
  
  const data = db.getDataRange().getValues();
  const header = data[0];

  let idxNoHP = -1;
  for (let h = 0; h < header.length; h++) {
    let textHeader = header[h].toString().toLowerCase().trim().replace(/\s+/g, '');
    if (textHeader.includes("nohp") || textHeader.includes("nomorhp")) {
      idxNoHP = h;
      break;
    }
  }
  if (idxNoHP === -1) idxNoHP = 5; // Kolom F jika tidak ketemu otomatis

  // =========================================================================
  // LOGIKA NORMALISASI FUNGSIsecara otomatis (Anti-Meleset)
  // =========================================================================
  let fungsiCari = ""; 
  let fungsiTugClean = fungsiTug ? fungsiTug.toString().trim().toLowerCase() : "";
  
  const grupDistribusi = ["distribusi", "transmisi", "pelayanan pelanggan", "beyond kwh", "pelayanan teknik"];
  
  if (grupDistribusi.indexOf(fungsiTugClean) !== -1) {
    // 1. Jika grup Distribusi, ubah jadi "Operasi Distribusi"
    fungsiCari = "Operasi Distribusi"; 
  } 
  else if (fungsiTugClean.includes("pembangkit") || fungsiTugClean.includes("pembangkit")) {
    // 2. BARU: Jika mengandung kata pembangkit/pembangkut, ubah jadi "Operasi Pembangkit"
    fungsiCari = "Operasi Pembangkit";
  } 
  else {
    // 3. Jika tidak masuk kategori di atas, gunakan teks asli dari sheet
    fungsiCari = fungsiTug;
  }

  let gudangClean = gudang ? gudang.toString().trim().toLowerCase() : "";
  let fungsiClean = fungsiCari.trim().toLowerCase();
  let roleClean = roleTarget ? roleTarget.toString().trim().toLowerCase() : "";

  // Loop mencari nomor HP di Database Pemeriksa
  for (let i = 1; i < data.length; i++) {
    let dbGudang = data[i][0] ? data[i][0].toString().trim().toLowerCase() : "";
    let dbFungsi = data[i][1] ? data[i][1].toString().trim().toLowerCase() : "";
    let dbRole = data[i][2] ? data[i][2].toString().trim().toLowerCase() : "";

    if (dbGudang === gudangClean && dbFungsi === fungsiClean && dbRole === roleClean) {
      let no = data[i][idxNoHP].toString().replace(/\D/g, '');
      if (no.startsWith('0')) no = '62' + no.slice(1);
      return no;
    }
  }
  return null;
}

function kirimNotifikasi(rowId, noTug, noHP, labelRole, roleParam, tipeTug, urlFotoBarang, urlFotoSJ) {
  try {
    const scriptUrl = getScriptUrl(); 
    const link = `${scriptUrl}?action=externalTTD&id=${rowId}&role=${roleParam}&type=${tipeTug}`;
    
    // 1. Ambil Tahun Sekarang secara otomatis
    const tahunSekarang = new Date().getFullYear();
    
    // 2. Format No TUG (Contoh: 002/TUG4/UPKAL2/PLNND/2026)
    // Pastikan noTug sudah di-padding (misal: 002) sebelum masuk ke sini
    const noTugPadded = noTug.toString().padStart(3, '0');
    const formatNoTug = `${noTugPadded}/${tipeTug}/UPKAL2/PLNND/${tahunSekarang}`;
    
    const pesan = `*NOTIFIKASI TTD ${tipeTug}*\n\n` +
                  `Halo ${labelRole},\n` +
                  `Mohon TTD dokumen berikut:\n\n` +
                  `*No TUG:* ${formatNoTug}\n` + // Menggunakan format baru
                  `*Foto Barang:* ${urlFotoBarang}\n` +
                  `*Foto Surat Jalan:* ${urlFotoSJ}\n\n` +
                  `*Link TTD:* ${link}\n\n` +
                  `_Harap segera diproses, terima kasih._`;
    
    Logger.log("[Kirim WA] Target: " + labelRole + " (" + noHP + ") NoTUG: " + formatNoTug);
    kirimWATUG4(noHP, pesan);
    
  } catch (err) {
    Logger.log("!!! ERROR di kirimNotifikasi: " + err.message);
  }
}

function kirimWATUG4(nomor, pesan) {
  const url = "https://app.whacenter.com/api/send";
  const payload = {
    device_id: "b4fe5446106e27f64816488fa45a6b08",
    number: nomor,
    message: pesan
  };

  const options = {
    method: "post",
    contentType: "application/json",
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  };

  try {
    const response = UrlFetchApp.fetch(url, options);
    const resText = response.getContentText();
    Logger.log("    [API Respons] " + resText);
  } catch (e) {
    Logger.log("    [API Fatal Error] " + e.message);
  }
}