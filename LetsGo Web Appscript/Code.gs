const SS = SpreadsheetApp.getActiveSpreadsheet();
const FOLDER_TTD_TUG9 = "1tcQ4Q2DrTo39r5lkh1Fd7kiZAPsZsXuO";
const FOLDER_TTD_TUG3_4 = "1-S4ZZePa7gsfFG34hKN0Sb8CmfBTQQ8z";
const FOLDER_TTD_TUG8 ="1f27Phpx0n7WCfKarv3gHKrWgNX3AZi2j";
const FOLDER_TTD_TUG10 ="1nC8xDLu-rdET59QLqWwqQIjKiMa4c6rt";
const SUPABASE_URL = "https://hljsswbnzppzuzzwhsfm.supabase.co"; 
const SUPABASE_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImhsanNzd2JuenBwenV6endoc2ZtIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODA3NTA2NDIsImV4cCI6MjA5NjMyNjY0Mn0.mlgs6bdbEGhCbs4ApT2yr4i6IcZsfaFj1HTlxCdtS9k";

// ==========================================
// CORE ROUTING & ENGINE
// ==========================================

function doGet(e) {
  // Paksa jadi Integer supaya getRange tidak bingung
  const rowId = parseInt(e.parameter.id || e.parameter.rowId); 
  const role = e.parameter.role || "penerima";
  
  // Normalisasi type: Mendukung TUG3&4, TUG9, TUG8, dan TUG10
  let rawType = (e.parameter.type || "TUG9").toUpperCase().trim();
  let type = "TUG9";
  if (rawType.includes("4") || rawType === "TUG3&4") {
    type = "TUG3&4";
  } else if (rawType.includes("8") || rawType === "TUG8") {
    type = "TUG8";
  } else if (rawType.includes("10") || rawType === "TUG10") {
    type = "TUG10";
  }

  if (!isNaN(rowId)) {
    // 1. Cek status berdasarkan ROLE masing-masing
    const sudahTTD = cekStatusTtdDinamis(rowId, role, type); 
    if (sudahTTD) {
      // SUSUN HTML TEKS PERINGATAN KADALUARSA
      const teksKadaluarsa = "<div style='text-align:center; font-family:sans-serif; margin-top:50px; padding:20px;'>" +
                             "  <h2 style='color:red;'>⚠️ Link Sudah Kadaluarsa!</h2>" +
                             "  <p style='color:black; font-size:16px;'>Tanda tangan <b>" + role.toUpperCase() + "</b> sudah ada/terisi sebelumnya.</p>" +
                             "</div>";
      
      return HtmlService.createHtmlOutput(teksKadaluarsa)
        .setTitle('Link Kadaluarsa - PLN Nusa Daya')
        .addMetaTag('viewport', 'width=device-width, initial-scale=1')
        .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
    }

    const detailData = getDetailTUG(rowId, type);
    const tmp = HtmlService.createTemplateFromFile('ExternalTTD');
    
    tmp.rowId = rowId;
    tmp.rowIndices = JSON.stringify(detailData.rowIndices);
    tmp.role = role; // Lempar role ke HTML agar bisa ditangkap Script Client
    tmp.type = type;
    tmp.info = detailData.header;
    tmp.items = detailData.items;  

    // Atur Judul Halaman sesuai Tipe Real Sheet
    let labelJudul = "Pemakaian";
    if (type === "TUG3&4") labelJudul = "Penerimaan";
    else if (type === "TUG8") labelJudul = "Transfer/Mutasi";
    else if (type === "TUG10") labelJudul = "Pengembalian";

    let judul = labelJudul + " - " + role;

    return tmp.evaluate()
      .setTitle(judul + ' - PLN Nusa Daya')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1')
      .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  }

  // Jika tidak ada ID, buka Dashboard utama
  return HtmlService.createTemplateFromFile('Index')
    .evaluate()
    .setTitle('Lets Go')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function getDetailTUG(rowId, type) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  // Validasi tipe sheet
  let sheetName = type;
  const sheet = ss.getSheetByName(sheetName);
  
  if (!sheet) return { header: {}, items: [], rowIndices: [] };

  // 1. Ambil BARIS HEADER saja (Hanya baris 1) agar proses indexOf sangat cepat
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(h => h.toString().trim());
  
  // Jalur khusus NoTUG4 untuk sheet TUG3&4 agar tidak error
  let colNameTug = "No" + type;
  if (type === "TUG3&4" && headers.indexOf(colNameTug) === -1) {
    colNameTug = "NoTUG4";
  }
  const colNoTug = headers.indexOf(colNameTug);
  if (colNoTug === -1) return { header: {}, items: [], rowIndices: [] };

  // 2. Langsung tembak BARIS AKTIF (rowId) untuk ambil Nomor TUG-nya (Instan!)
  const targetRow = sheet.getRange(rowId, 1, 1, sheet.getLastColumn()).getValues()[0];
  const targetNoTug = targetRow[colNoTug];
  if (!targetNoTug) return { header: {}, items: [], rowIndices: [] };

  // 3. Batasi jangkauan data hanya pada area yang ada isinya saja (Membuang kolom/baris kosong)
  const lastRow = sheet.getLastRow();
  const data = sheet.getRange(1, 1, lastRow, sheet.getLastColumn()).getValues();

  let header = {};
  let items = [];
  let rowIndices = [];

  // Loop cari semua baris dengan No TUG yang sama
  for (let i = 1; i < data.length; i++) {
    if (data[i][colNoTug] === targetNoTug) {
      rowIndices.push(i + 1); // Simpan index barisnya

      // Ambil Header dari baris pertama yang ditemukan
      if (items.length === 0) {
        
        // --- PROSES STRIP & PADDING NOMOR TUG DENGAN TAHUN OTOMATIS ---
        let noTugAsli = data[i][colNoTug] ? data[i][colNoTug].toString() : "0";
        let angkaTug = noTugAsli.replace(/\D/g, "");
        let noTugPadded = angkaTug ? angkaTug.padStart(3, '0') : noTugAsli;
        
        let tglColName = "Tanggal Pemakaian";
        if (type === "TUG3&4") tglColName = "Tanggal Terima";
        else if (type === "TUG8") tglColName = "Tanggal Transfer";
        else if (type === "TUG10") tglColName = "Tanggal Return";

        let tglData = data[i][headers.indexOf(tglColName)];
        let tahunDinamis = new Date().getFullYear();
        if (tglData instanceof Date) {
          tahunDinamis = tglData.getFullYear();
        }
        
        let labelTugFile = (type === "TUG3&4") ? "TUG4" : type;
        const formatNoTug = `${noTugPadded}/${labelTugFile}/UPKAL2/PLNND/${tahunDinamis}`;
        // -------------------------------------------------------------

        if (type === "TUG3&4") {
          header = {
            noTug: formatNoTug,
            tanggal: data[i][headers.indexOf("Tanggal Terima")] instanceof Date ? Utilities.formatDate(data[i][headers.indexOf("Tanggal Terima")], "GMT+8", "dd/MM/yyyy") : data[i][headers.indexOf("Tanggal Terima")],
            gudang: data[i][headers.indexOf("Diterima Gudang")],
            pekerjaan: data[i][headers.indexOf("Pekerjaan")],
            penerima: data[i][headers.indexOf("Diperiksa oleh")],
            fungsi: data[i][headers.indexOf("Fungsi")],
            mitra: data[i][headers.indexOf("Mitra")],
            kontrak: data[i][headers.indexOf("Dasar Kontrak")]
          };
        } else if (type === "TUG8") {
          header = {
            noTug: formatNoTug,
            tanggal: data[i][headers.indexOf("Tanggal Transfer")] instanceof Date ? Utilities.formatDate(data[i][headers.indexOf("Tanggal Transfer")], "GMT+8", "dd/MM/yyyy") : data[i][headers.indexOf("Tanggal Transfer")],
            gudang: data[i][headers.indexOf("Dari Gudang")],
            pekerjaan: data[i][headers.indexOf("Pekerjaan")],
            penerima: data[i][headers.indexOf("Penerima")],
            fungsi: data[i][headers.indexOf("Fungsi")],
            mitra: data[i][headers.indexOf("Dikeluarkan Ke")],
            kontrak: data[i][headers.indexOf("Dasar Permintaan")]
          };
        } else if (type === "TUG10") {
          header = {
            noTug: formatNoTug,
            tanggal: data[i][headers.indexOf("Tanggal Return")] instanceof Date ? Utilities.formatDate(data[i][headers.indexOf("Tanggal Return")], "GMT+8", "dd/MM/yyyy") : data[i][headers.indexOf("Tanggal Return")],
            gudang: data[i][headers.indexOf("Diterima Gudang")],
            pekerjaan: data[i][headers.indexOf("Pekerjaan")],
            penerima: data[i][headers.indexOf("Diperiksa oleh")],
            fungsi: data[i][headers.indexOf("Fungsi")],
            mitra: data[i][headers.indexOf("Unit")],
            kontrak: "-" // TUG10 tidak ada kontrak spesifik di kolom utama Anda
          };
        } else {
          header = {
            noTug: formatNoTug,
            tanggal: data[i][headers.indexOf("Tanggal Pemakaian")] instanceof Date ? Utilities.formatDate(data[i][headers.indexOf("Tanggal Pemakaian")], "GMT+8", "dd/MM/yyyy") : data[i][headers.indexOf("Tanggal Pemakaian")],
            gudang: data[i][headers.indexOf("Dari Gudang")],
            pekerjaan: data[i][headers.indexOf("Pekerjaan")],
            penerima: data[i][headers.indexOf("Penerima")],
            fungsi: data[i][headers.indexOf("Fungsi")],
            mitra: data[i][headers.indexOf("Dikeluarkan Ke")],
            kontrak: data[i][headers.indexOf("Dasar Permintaan")]
          };
        }
      }

      items.push({ 
        nama: data[i][headers.indexOf("Nama Barang")], 
        qty: data[i][headers.indexOf("Jumlah")], 
        satuan: data[i][headers.indexOf("Satuan")] 
      });
    }
  }

  return { header: header, items: items, rowIndices: rowIndices };
}

function cekStatusTtdDinamis(rowId, role, type) { 
  try {
    const sheetName = type;
    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(sheetName);
    const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(h => h.toString().trim());
    
    let colName = "";
    const cleanRole = role.toLowerCase().trim();
    
    if (cleanRole.includes("anggota")) {
      colName = role.replace(/anggota/i, "Anggota"); 
    } 
    else if (cleanRole === "verifikasi" || cleanRole === "kepalagudang" || cleanRole.includes("kepala")) {
      // Disamakan: Kepala Gudang di TUG10 membaca kolom "TTD Kepala Gudang", Verifikasi di TUG8 membaca "TTD Verifikasi"
      colName = (sheetName === "TUG10") ? "TTD Kepala Gudang" : "TTD Verifikasi";
    } 
    else if (cleanRole === "approval") {
      colName = "TTD Approval";
    } 
    else {
      colName = "TTD Penerima";
    }

    const colIdx = headers.indexOf(colName) + 1;
    if (colIdx === 0) return false; // Jika kolom tidak ada, abaikan proteksi kadaluarsa

    const isiTtd = sheet.getRange(rowId, colIdx).getValue();
    return (isiTtd && isiTtd.toString().trim().length > 10);
    
  } catch (e) { 
    Logger.log("Error cekStatus: " + e.message);
    return false; 
  }
}

function simpanTtdEksternal(rowIndicesJson, base64Data, role, type) {
  try {
    const rowIndices = JSON.parse(rowIndicesJson);
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    
    // 1. Penentuan Bucket Supabase
    let bucketName = "e_sign_pemakaian_tug9"; 
    const cleanType = type ? type.toUpperCase().trim() : "TUG9";
    
    if (cleanType === "TUG3&4" || cleanType.includes("3") || cleanType.includes("4")) {
      bucketName = "e_sign_penerimaan_tug3_tug4";
    } else if (cleanType === "TUG8") {
      bucketName = "e_sign_transfer_mutasi_tug8";
    } else if (cleanType === "TUG10") {
      bucketName = "e_sign_pengembalian_tug10";
    }

    // 2. Penentuan Folder Supabase (Kepala Gudang disamakan dengan Verifikasi)
    let folderName = "ttd_penerima"; 
    const cleanRole = role.toLowerCase().trim();
    
    if (cleanRole.includes("anggota")) {
      folderName = "ttd_anggota";
    } else if (cleanRole === "verifikasi" || cleanRole === "kepalagudang" || cleanRole.includes("kepala")) {
      folderName = "ttd_verifikasi"; // Sesuai instruksi: kepalagudang masuk ttd_verifikasi
    } else if (cleanRole === "approval") {
      folderName = "ttd_approval";
    }

    // --- PROSES AMBIL NO TUG UNTUK NAMA FILE ---
    let noTugClean = "TANPA_NOMOR";
    try {
      const detailData = getDetailTUG(rowIndices[0], type);
      if (detailData && detailData.header && detailData.header.noTug) {
        noTugClean = detailData.header.noTug.toString().replace(/\//g, "_");
      }
    } catch (err) {
      Logger.log("Gagal mengambil noTug untuk nama file: " + err.message);
    }
    // -------------------------------------------

    const fileName = `TTD_${role.toUpperCase()}_${noTugClean}_${new Date().getTime()}.png`;
    const byteData = Utilities.base64Decode(base64Data.split(",")[1]);
    const blobImage = Utilities.newBlob(byteData, "image/png", fileName);
    
    const uploadUrl = "https://hljsswbnzppzuzzwhsfm.supabase.co/storage/v1/object/" + bucketName + "/" + folderName + "/" + fileName;
    
    const options = {
      method: 'post',
      headers: {
        'apikey': SUPABASE_KEY,
        'Authorization': 'Bearer ' + SUPABASE_KEY
      },
      payload: blobImage,
      muteHttpExceptions: true
    };

    const response = UrlFetchApp.fetch(uploadUrl, options);
    const responseCode = response.getResponseCode();
    
    if (responseCode !== 200) {
      throw new Error(`Supabase Error (${responseCode}): ${response.getContentText()}`);
    }

    const publicUrl = "https://hljsswbnzppzuzzwhsfm.supabase.co/storage/v1/object/public/" + bucketName + "/" + folderName + "/" + fileName;

    // 3. Tulis URL TTD ke Google Sheet tujuan
    const sheet = ss.getSheetByName(type);
    if (!sheet) throw new Error(`Sheet ${type} tidak ditemukan.`);
    
    const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(h => h.toString().trim());
    
    let colName = "TTD Penerima";
    
    if (cleanRole.includes("anggota")) {
      colName = role.replace(/anggota/i, "Anggota");
    } 
    else if (cleanRole === "verifikasi" || cleanRole === "kepalagudang" || cleanRole.includes("kepala")) {
      if (cleanType === "TUG10") {
        colName = "TTD Kepala Gudang"; 
      } else {
        colName = "TTD Verifikasi";
      }
    } 
    else if (cleanRole === "approval") {
      colName = "TTD Approval";
    }

    const colIdx = headers.indexOf(colName);
    if (colIdx === -1) throw new Error(`Kolom "${colName}" tidak ditemukan di sheet ${type}.`);

    rowIndices.forEach(idx => {
      sheet.getRange(idx, colIdx + 1).setValue(publicUrl);
    });
    
    return true; 
  } catch (e) {
    throw new Error("Gagal Simpan: " + e.message);
  }
}

function getScriptUrl() {
  return "https://logistikupkal.github.io/letsgo-app/";
}

function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

// Global Header Mapper: Mencari index kolom berdasarkan nama header
function getCol(sheetName, headerName) {
  const sheet = SS.getSheetByName(sheetName);
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  return headers.indexOf(headerName);
}

// ==========================================
// AUTHENTICATION & SESSION
// ==========================================

function checkLogin(user, pass) {
  const sheet = SS.getSheetByName("User Manager");
  const data = sheet.getDataRange().getValues();
  const headers = data[0];
  
  const iUser = headers.indexOf("User");
  const iPass = headers.indexOf("Password");
  const iRole = headers.indexOf("Role");
  const iAkses = headers.indexOf("Akses");
  const iGudang = headers.indexOf("Gudang");

  for (let i = 1; i < data.length; i++) {
    if (data[i][iUser].toString() === user && data[i][iPass].toString() === pass) {
      return {
        success: true,
        data: {
          user: data[i][iUser],
          role: data[i][iRole],
          akses: data[i][iAkses],
          gudang: data[i][iGudang]
        }
      };
    }
  }
  return { success: false, msg: "User atau Password Salah!" };
}


// ==========================================
// 9. STOK OPNAME (SERVER)
// ==========================================
function simpanStokOpnameServer(dataRows, gudang, tanggal) {
  Logger.log("=== MULAI SIMPAN STOK OPNAME SERVER ===");
  Logger.log("Gudang Target: " + gudang + " | Tanggal: " + tanggal);
  Logger.log("Jumlah Data Excel Diterima: " + (dataRows ? dataRows.length : 0));

  if (dataRows && dataRows.length > 0) {
    Logger.log("[SERVER DEBUG] Sample Data Item 0: " + JSON.stringify(dataRows[0]));
    Logger.log("[SERVER DEBUG] Key Header Item 0: " + Object.keys(dataRows[0]).join(" | "));
  } else {
    Logger.log("[SERVER ERROR] dataRows Kosong atau undefined!");
  }

  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    
    // --- 1. SIMPAN KE SHEET "Stock Opname" ---
    const mainSheet = ss.getSheetByName("Stok Opname");
    if (!mainSheet) {
      Logger.log("[SERVER ERROR] Sheet 'Stok Opname' tidak ditemukan!");
      return { success: false, msg: "Sheet 'Stok Opname' tidak ditemukan" };
    }
    
    const mainData = mainSheet.getDataRange().getValues();
    const mainHeaders = mainData[0];
    const colItemNo = 1; // Index B (No Item)
    
    const newCol = mainSheet.getLastColumn() + 1;
    const headerBaru = gudang + " - " + tanggal;
    mainSheet.getRange(1, newCol).setValue(headerBaru);
    Logger.log("Membuat Kolom Baru di Sheet 'Stok Opname', Kolom Ke: " + newCol + " dengan Header: " + headerBaru);
    
    // --- 2. SIMPAN KE SHEET UNIT (Menimpa Kolom K) ---
    const unitSheet = ss.getSheetByName(gudang);
    if (!unitSheet) {
      Logger.log("[SERVER ERROR] Sheet Gudang '" + gudang + "' tidak ditemukan!");
      return { success: false, msg: "Sheet Gudang '" + gudang + "' tidak ditemukan" };
    }
    
    const unitData = unitSheet.getDataRange().getValues();
    const unitHeaders = unitData[0];
    const colUnitItemNo = 2; // Index C (Item No)
    const colStockFisik = 10; // Index K (Stock Fisik)
    
    let errorItems = [];
    let matchMainCount = 0;
    let matchUnitCount = 0;

    dataRows.forEach((row, idx) => {
      const itemNoExcel = row['No Item'];
      const qtyFisik = row['Jumlah Fisik'] !== undefined ? row['Jumlah Fisik'] : row['Stok Fisik'];
      
      let found = false;

      // Log 5 baris pertama untuk pemeriksaan
      if (idx < 5) {
        Logger.log(`[LOOP ${idx}] No Item Excel: "${itemNoExcel}" | Jumlah Fisik Excel: "${qtyFisik}"`);
      }

      // Update di Sheet Stock Opname (Main)
      for (let i = 1; i < mainData.length; i++) {
        if (mainData[i][colItemNo] == itemNoExcel) {
          mainSheet.getRange(i + 1, newCol).setValue(qtyFisik);
          found = true;
          matchMainCount++;
          break;
        }
      }

      // Update di Sheet Unit (Gudang)
      for (let j = 1; j < unitData.length; j++) {
        if (unitData[j][colUnitItemNo] == itemNoExcel) {
          unitSheet.getRange(j + 1, colStockFisik + 1).setValue(qtyFisik);
          found = true;
          matchUnitCount++;
          break;
        }
      }

      if (!found) {
        errorItems.push(itemNoExcel + " (" + (row['Item Description'] || 'N/A') + ")");
      }
    });

    Logger.log(`[MATCH RESULT] Terupdate 'Stok Opname': ${matchMainCount} | Terupdate Sheet Unit: ${matchUnitCount} | Tidak Ditemukan: ${errorItems.length}`);

    // --- 3. PROSES KOREKSI KOLOM F (STOK AWAL) ---
    SpreadsheetApp.flush(); 
    Utilities.sleep(5000); 
    
    Logger.log("Menjalankan hitungUlangStokAwal untuk sheet: " + gudang);
    hitungUlangStokAwal(unitSheet);

    return { success: true, errors: errorItems };

  } catch (e) {
    Logger.log("[SERVER CRITICAL ERROR] " + e.toString() + "\nStack: " + e.stack);
    return { success: false, msg: e.toString() };
  }
}

function hitungUlangStokAwal(sheet) {
  try {
    const lastRow = sheet.getLastRow();
    Logger.log("[hitungUlangStokAwal] Total Baris Sheet: " + lastRow);
    if (lastRow < 2) return;

    const range = sheet.getRange(2, 6, lastRow - 1, 6);
    const data = range.getValues();
    
    const rangeAwal = sheet.getRange(2, 6, lastRow - 1, 1);
    const dataAwal = rangeAwal.getValues(); 

    let adaPerubahan = false;

    data.forEach((row, index) => {
      const stockAwalLama = Number(row[0]) || 0; // F
      const penerimaan    = Number(row[1]) || 0; // G
      const pemakaian     = Number(row[2]) || 0; // H
      const keUnitLain    = Number(row[3]) || 0; // I
      const stockAkhir    = Number(row[4]) || 0; // J
      const stockFisik    = Number(row[5]);      // K

      if (row[5] !== "" && row[5] !== null) {
        if (Math.round(stockAkhir * 100) !== Math.round(stockFisik * 100)) {
          const stockAwalBaru = stockFisik + keUnitLain + pemakaian - penerimaan;
          dataAwal[index][0] = stockAwalBaru;
          adaPerubahan = true;
          
          console.log(`Baris ${index + 2}: Koreksi Stok Awal ${stockAwalLama} -> ${stockAwalBaru} (Fisik: ${stockFisik}, Akhir: ${stockAkhir})`);
          Logger.log(`Baris ${index + 2}: Koreksi Stok Awal ${stockAwalLama} -> ${stockAwalBaru}`);
        }
      }
    });

    if (adaPerubahan) {
      rangeAwal.setValues(dataAwal);
      Logger.log("[hitungUlangStokAwal] Semua stok awal berhasil diperbarui ke kolom F.");
    } else {
      Logger.log("[hitungUlangStokAwal] Tidak ada perubahan stok awal.");
    }

  } catch (err) {
    console.log("Error di hitungUlangStokAwal: " + err.toString());
    Logger.log("[hitungUlangStokAwal ERROR] " + err.toString());
  }
}

function generateCleanTemplateSO() {
  try {
    const templateId = "1-CeXC6sLJ-vX-VAKC9ff4jey7Rr8NAboTWPWmNYqJAA";
    const ssTemplate = SpreadsheetApp.openById(templateId);
    const sheet = ssTemplate.getSheets()[0]; 
    
    const range = sheet.getDataRange();
    const values = range.getValues();
    
    const tempSS = SpreadsheetApp.create("Template_SO_Bersih");
    const tempSheet = tempSS.getSheets()[0];
    const fileId = tempSS.getId();
    
    tempSheet.getRange(1, 1, values.length, values[0].length).setValues(values);
    tempSheet.getRange(1, 1, 1, values[0].length).setFontWeight("bold").setBackground("#f3f3f3");
    
    SpreadsheetApp.flush();
    
    const file = DriveApp.getFileById(fileId);
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    
    const url = "https://docs.google.com/spreadsheets/d/" + fileId + "/export?format=xlsx";
    
    return { success: true, url: url };
    
  } catch (e) {
    Logger.log("[generateCleanTemplateSO ERROR] " + e.toString());
    return { success: false, msg: e.toString() };
  }
}

// ==========================================
// 10. MASTER DATA
// ==========================================
function getMasterData(sheetName, cols) {
  const sh = SS.getSheetByName(sheetName);
  const data = sh.getDataRange().getValues();
  const headers = data[0];
  const colIndices = cols.map(c => headers.indexOf(c));
  
  return data.slice(1).map(row => colIndices.map(i => row[i]));
}

function getUniqueValues(sheetName, colIdx) {
  const sh = SS.getSheetByName(sheetName);
  const data = sh.getDataRange().getValues().slice(1);
  const vals = data.map(r => r[colIdx]).filter((v, i, a) => v && a.indexOf(v) === i);
  return vals.length ? vals : ["-"];
}

function saveMasterData(sheetName, rowData, rowNum) {
  const sh = SS.getSheetByName(sheetName);
  if (rowNum) {
    // Mencocokkan index kolom berdasarkan header agar tidak salah tulis
    const headers = sh.getDataRange().getValues()[0];
    // Ini asuransi jika urutan kolom di sheet berbeda dengan config
    sh.getRange(rowNum, 1, 1, rowData.length).setValues([rowData]);
  } else {
    sh.appendRow(rowData);
  }
  return true;
}

function deleteRowGeneric(sheetName, key) {
  const sh = SS.getSheetByName(sheetName);
  const data = sh.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    if (data[i][0] == key) {
      sh.deleteRow(i + 1);
      break;
    }
  }
  return true;
}

// ==========================================
// 11. GANTI PASSWORD
// ==========================================
function updatePasswordDirect(data) {
  try {
    const sh = SS.getSheetByName('User Manager'); //
    const values = sh.getDataRange().getValues();
    const headers = values[0];
    
    const idxUser = headers.indexOf("User");
    const idxPass = headers.indexOf("Password");
    const idxGudang = headers.indexOf("Gudang");

    let found = false;
    for (let i = 1; i < values.length; i++) {
      // Cari kecocokan berdasarkan User dan Gudang
      if (values[i][idxUser] == data.user && values[i][idxGudang] == data.gudang) {
        // Timpa password di kolom yang sesuai
        sh.getRange(i + 1, idxPass + 1).setValue(data.password);
        found = true;
        break;
      }
    }

    if (found) {
      return { success: true };
    } else {
      return { success: false, message: "Data User tidak ditemukan di sheet!" };
    }
  } catch (e) {
    return { success: false, message: e.toString() };
  }
}