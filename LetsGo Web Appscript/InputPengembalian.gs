const FOLDER_FOTO_RETURN = "17tFMF74XqhFMZpRJEgf7H-ZAamsIJ618";

// ==========================================
// 2.1 INPUT RETURN
// ==========================================
// 1. GET MASTER DATA & MONITORING
function getMasterDataReturn(activeUsername) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    
    const getCleanValues = (sheetName) => {
      const sh = ss.getSheetByName(sheetName);
      if (!sh) return [];
      const lastRow = sh.getLastRow();
      const lastCol = sh.getLastColumn();
      if (lastRow === 0 || lastCol === 0) return [];
      return sh.getRange(1, 1, lastRow, lastCol).getValues();
    };

    const userSheet = ss.getSheetByName("User Manager");
    const userData = userSheet ? userSheet.getDataRange().getValues() : [];
    let userGudang = "", isAdmin = false;
    
    if (activeUsername && userData.length > 0) {
      const searchTarget = activeUsername.toString().toLowerCase().trim();
      for(let i = 1; i < userData.length; i++){
        if(userData[i][0] && userData[i][0].toString().toLowerCase().trim() === searchTarget) { 
          isAdmin = (userData[i][2] && userData[i][2].toString().toLowerCase() === "admin"); 
          userGudang = userData[i][4] || ""; 
          break;
        }
      }
    }

    return {
      user: { gudang: userGudang, isAdmin: isAdmin },
      barang: getCleanValues("Database Barang"),
      unit: getCleanValues("Database Unit"), 
      pic: getCleanValues("Database PIC Gudang")
    };
  } catch (err) {
    return { error: err.message };
  }
}

// 2. AMBIL DETAIL UNTUK EDIT (Struktur Vertikal)
function getDetailTug10(noTug) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName("TUG10");
    const data = sheet.getDataRange().getValues();
    const headers = data[0].map(h => h.toString().trim());
    
    const cleanNo = (val) => val.toString().trim().replace(/^0+/, '');
    const targetNo = cleanNo(noTug);

    // Filter semua baris yang memiliki NoTUG10 yang sama
    const matchingRows = data.filter((row, index) => index !== 0 && cleanNo(row[0]) === targetNo);

    if (matchingRows.length === 0) throw "Nomor TUG " + noTug + " tidak ditemukan.";

    // Ambil data header dari baris pertama yang ditemukan (karena data identitas pasti sama)
    const firstRow = matchingRows[0];
    const getVal = (row, name) => {
      const idx = headers.indexOf(name);
      return idx > -1 ? row[idx] : "";
    };

    const headerData = {
      "no_tug": getVal(firstRow, "NoTUG10"),
      "gudang": getVal(firstRow, "Diterima Gudang"),
      "tanggal_return": getVal(firstRow, "Tanggal Return") instanceof Date 
                        ? Utilities.formatDate(getVal(firstRow, "Tanggal Return"), "GMT+8", "yyyy-MM-dd") 
                        : getVal(firstRow, "Tanggal Return"),
      "unit": getVal(firstRow, "Unit"),
      "fungsi": getVal(firstRow, "Fungsi"),
      "pekerjaan": getVal(firstRow, "Pekerjaan"),
      "pemeriksa": getVal(firstRow, "Diperiksa oleh")
    };

    // Ambil data barang dari setiap baris yang ditemukan
    let items = matchingRows.map(row => {
      return {
        nama: getVal(row, "Nama Barang"),
        noItem: getVal(row, "No Item"),
        satuan: getVal(row, "Satuan"),
        qty: getVal(row, "Jumlah"),
        kondisi: getVal(row, "Kondisi")
      };
    });

    return { header: headerData, details: items };
  } catch (err) {
    return { error: err.toString() };
  }
}

// 3. SAVE / UPDATE DATA TUG10 (Struktur Vertikal + Autofill Manager)
function processSaveReturn(payload, isUpdate, oldTug) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName("TUG10");
    if (!sheet) return { success: false, msg: "❌ Sheet TUG10 tidak ditemukan" };
    
    // Ambil header kolom (Pastikan di GSheet sudah ada kolom "Mengetahui" dan "Jabatan")
    const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(h => h.toString().trim());
    
    let currentNoTug10;

    // Logika Penomoran NoTUG10
    if (isUpdate && oldTug) {
      const data = sheet.getDataRange().getValues();
      const cleanTarget = oldTug.toString().replace(/^0+/, '');
      
      for (let i = data.length - 1; i >= 1; i--) {
        if (data[i][0].toString().replace(/^0+/, '') === cleanTarget) {
          sheet.deleteRow(i + 1);
        }
      }
      currentNoTug10 = oldTug;
    } else {
      let nextNo = 1;
      if (sheet.getLastRow() > 1) {
        const lastValue = sheet.getRange(sheet.getLastRow(), 1).getValue().toString();
        const match = lastValue.match(/(\d+)$/);
        if (match) nextNo = parseInt(match[1]) + 1;
      }
      currentNoTug10 = nextNo.toString().padStart(3, '0');
    }

    // ================== AUTOFILL MANAGER & JABATAN ==================
    let manager = "";
    let jabatannya = "";
    const sheetM = ss.getSheetByName("Database Manager");
    if (sheetM) {
      const dbM = sheetM.getDataRange().getValues();
      // Cari baris berdasarkan Diterima Gudang (Gudang) & Pekerjaan
      const matchRow = dbM.find(r => 
        r[0].toString().toLowerCase().trim() === payload["return-gudang"].toString().toLowerCase().trim() && 
        r[1].toString().toLowerCase().trim() === payload["return-pekerjaan"].toString().toLowerCase().trim()
      );
      if (matchRow) { 
        manager = matchRow[2];   // Kolom C nama Manager
        jabatannya = matchRow[3]; // Kolom D nama Jabatan
      }
    }
    // ================================================================

    // Persiapkan baris-baris data berdasarkan jumlah item
    const rowsToSave = [];
    if (payload.items && payload.items.length > 0) {
      payload.items.forEach(item => {
        const rowValues = headers.map(h => {
          if (h === "NoTUG10") return currentNoTug10;
          if (h === "Tanggal Return") return payload["return-tgl"] ? new Date(payload["return-tgl"]) : "";
          if (h === "Diterima Gudang") return payload["return-gudang"];
          if (h === "Unit") return payload["return-unit"];
          if (h === "Fungsi") return payload["return-fungsi"];
          if (h === "Pekerjaan") return payload["return-pekerjaan"]; 
          if (h === "Diperiksa oleh") return payload["return-pemeriksa"];
          if (h === "Status Proses") return isUpdate ? "Updated" : "Waiting";
          if (h === "Status Wa") return isUpdate ? "Re-Sent Waiting" : "Pending";
          
          if (h === "Nama Barang") return item.nama;
          if (h === "No Item") return item.no;
          if (h === "Satuan") return item.satuan;
          if (h === "Jumlah") return item.qty;
          if (h === "Kondisi") return item.kondisi;

          // Isi otomatis data manager ke kolom baru
          if (h === "Mengetahui") return manager;
          if (h === "Jabatan") return jabatannya;
          
          return "";
        });
        rowsToSave.push(rowValues);
      });
    }

    // Simpan semua baris sekaligus ke posisi paling bawah
    if (rowsToSave.length > 0) {
      const targetRow = sheet.getLastRow() + 1;
      sheet.getRange(targetRow, 1, rowsToSave.length, headers.length).setValues(rowsToSave);
      sheet.getRange(targetRow, 1, rowsToSave.length, 1).setNumberFormat("000");
    }

    return { 
      success: true, 
      msg: "✅ Data Berhasil Disimpan" 
    };
  } catch (e) {
    return { success: false, msg: "❌ Error: " + e.toString() };
  }
}

// 4. GET WAITING LIST (Pemetaan Nama Header)
function getTug10WaitingList() {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName("TUG10");
    if (!sheet) return [];

    const data = sheet.getDataRange().getValues();
    // Mengubah semua header menjadi lowercase dan trim agar pencarian indeks akurat
    const headers = data[0].map(h => h.toString().trim().toLowerCase());
    
    // Pemetaan indeks berdasarkan susunan kolom terbaru (case-insensitive)
    const idx = {
      noTug: headers.indexOf("notug10"),
      gudang: headers.indexOf("diterima gudang"),
      tgl: headers.indexOf("tanggal return"),
      unit: headers.indexOf("unit"),
      fungsi: headers.indexOf("fungsi"),
      kerja: headers.indexOf("pekerjaan"),
      pemeriksa: headers.indexOf("diperiksa oleh"),
      foto: headers.indexOf("foto barang"),
      ttdPemeriksa: headers.indexOf("ttd pemeriksa"),
      ttdVerifikasi: headers.indexOf("ttd kepala gudang"),
      ttdApproval: headers.indexOf("ttd approval"),
      statusWa: headers.indexOf("status wa")
    };

    let resultsMap = {}; // Object untuk grouping data berdasarkan NoTUG10

    for (let i = 1; i < data.length; i++) {
      const noTug = data[i][idx.noTug];
      if (!noTug) continue;

      // Ambil nilai sel berdasarkan indeks kolom yang benar
      const foto = idx.foto > -1 ? (data[i][idx.foto] || "") : "";
      const ttd1 = idx.ttdPemeriksa > -1 ? data[i][idx.ttdPemeriksa] : "";
      const ttd3 = idx.ttdVerifikasi > -1 ? data[i][idx.ttdVerifikasi] : "";
      const ttd4 = idx.ttdApproval > -1 ? data[i][idx.ttdApproval] : "";
      const statusWaVal = idx.statusWa > -1 ? (data[i][idx.statusWa] || "") : "";

      // Logika butuh tindakan: jika foto kosong ATAU salah satu TTD belum lengkap (Pemeriksa, Kepala Gudang, atau Approval)
      const butuhTindakan = (!foto || foto === "" || !ttd1 || !ttd3 || !ttd4);

      if (butuhTindakan) {
        // Grouping berdasarkan NoTUG agar baris dengan nomor TUG yang sama tidak duplikat di tabel monitoring utama
        if (!resultsMap[noTug]) {
          let tglStr = "";
          try {
            if (idx.tgl > -1 && data[i][idx.tgl]) {
              tglStr = Utilities.formatDate(new Date(data[i][idx.tgl]), "GMT+8", "dd/MM/yyyy");
            }
          } catch(e) { 
            tglStr = data[i][idx.tgl] ? data[i][idx.tgl].toString() : ""; 
          }

          // Properti object disesuaikan dengan kebutuhan rendering di JavaScript frontend kamu
          resultsMap[noTug] = {
            rowId: i + 1, 
            noTug: noTug.toString(),
            tanggal: tglStr,
            dariGudang: idx.gudang > -1 ? data[i][idx.gudang].toString() : "", // disinkronkan dengan r.dariGudang di JS
            dikeluarkanKe: idx.unit > -1 ? data[i][idx.unit].toString() : "", // disinkronkan dengan r.dikeluarkanKe di JS
            pekerjaan: idx.kerja > -1 ? data[i][idx.kerja].toString() : "",    // disinkronkan dengan r.pekerjaan di JS
            pemeriksa: idx.pemeriksa > -1 ? data[i][idx.pemeriksa].toString() : "", // disinkronkan dengan r.pemeriksa di JS
            urlFoto: foto.toString(),
            ttdPemeriksa: ttd1,
            ttdVerifikasi: ttd3,
            ttdApproval: ttd4,
            statusWa: statusWaVal.toString()
          };
        }
      }
    }
    
    // Mengembalikan hasil map dalam bentuk array object
    return Object.values(resultsMap);

  } catch (err) {
    Logger.log("Error pada getTug10WaitingList: " + err.toString());
    return [];
  }
}

// --- KODE GS (BACKEND) ---

function saveTTDToDriveAndSheetTug10(rowId, type, base64Data) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName("TUG10");
    if (!sheet) throw new Error("Sheet TUG10 tidak ditemukan!");

    const dataFull = sheet.getDataRange().getValues();
    const headers = dataFull[0].map(h => h.toString().trim());

    if (!dataFull[rowId - 1]) throw new Error("Baris referensi ID tidak valid!");
    const targetNoTug = dataFull[rowId - 1][0].toString().trim();

    let colName = (type.toLowerCase() === "pemeriksa") ? "TTD Pemeriksa" : "TTD Penerima";
    const colIdx = headers.indexOf(colName);
    if (colIdx === -1) throw new Error("Kolom '" + colName + "' tidak ditemukan di sheet TUG10!");

    const bucketName = "e_sign_pengembalian_tug10"; 
    const folderName = (type.toLowerCase() === "pemeriksa") ? "ttd_pemeriksa" : "ttd_penerima";
    
    const noTugClean = targetNoTug.replace(/\//g, "_");
    const fileName = `TTD_${type.toUpperCase()}_${noTugClean}_${new Date().getTime()}.png`;
    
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

    const totalRows = sheet.getLastRow();
    const rangeTTD = sheet.getRange(2, colIdx + 1, totalRows - 1, 1);
    const valuesTTD = rangeTTD.getValues();

    let adaPerubahanTug10 = false;

    for (let i = 1; i < dataFull.length; i++) {
      if (dataFull[i][0].toString().trim() === targetNoTug) {
        valuesTTD[i - 1][0] = publicUrl;
        adaPerubahanTug10 = true;
      }
    }

    if (adaPerubahanTug10) {
      rangeTTD.setValues(valuesTTD);
    }
    
    return publicUrl;
  } catch (e) { 
    throw new Error(e.message || e.toString()); 
  }
}

/** 3. HAPUS TOTAL DATA TUG10 SECARA FISIK (FIXED PENCATATAN FORMAT NOMOR) **/
function hapusTug10TotalGS(noTug) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName("TUG10");
    if (!sheet) throw new Error("Sheet TUG10 tidak ditemukan");

    const dataFull = sheet.getDataRange().getValues();
    const headers = dataFull[0].map(h => h.toString().trim());
    const colNoTugIdx = headers.indexOf("NoTUG10");
    
    if (colNoTugIdx === -1) throw new Error("Kolom NoTUG10 tidak ditemukan");
    
    const idxPemeriksa = headers.indexOf("TTD Pemeriksa");
    const idxVerifikasi = headers.indexOf("TTD Kepala Gudang");
    const idxApproval = headers.indexOf("TTD Approval");
    const idxFotoBarang = headers.indexOf("Foto Barang");

    const targetNoClean = _normalizeKey(noTug); 
    const targetNoNoZero = noTug.toString().trim().replace(/^0+/, ''); 
    const targetNoNum = parseInt(noTug, 10) || 0; 

    const dataBaruSisa = [dataFull[0]]; 
    let countDeletedTug10 = 0;
    const urlsToHapus = [];

    for (let i = 1; i < dataFull.length; i++) {
      const cellValue = dataFull[i][colNoTugIdx];
      if (!cellValue) {
        dataBaruSisa.push(dataFull[i]);
        continue;
      }

      const currentNoStr = cellValue.toString().trim();
      const currentNoClean = _normalizeKey(cellValue);
      const currentNoNoZero = currentNoStr.replace(/^0+/, '');
      const matchNum = currentNoStr.match(/^(\d+)/);
      const currentNoNum = matchNum ? parseInt(matchNum[1], 10) : 0;

      if (
        currentNoClean === targetNoClean || 
        currentNoNoZero === targetNoNoZero || 
        (targetNoNum > 0 && currentNoNum === targetNoNum) ||
        currentNoStr.includes(noTug.toString().trim())
      ) {
        if (idxPemeriksa !== -1 && dataFull[i][idxPemeriksa]) urlsToHapus.push(dataFull[i][idxPemeriksa]);
        if (idxVerifikasi !== -1 && dataFull[i][idxVerifikasi]) urlsToHapus.push(dataFull[i][idxVerifikasi]);
        if (idxApproval !== -1 && dataFull[i][idxApproval]) urlsToHapus.push(dataFull[i][idxApproval]);
        if (idxFotoBarang !== -1 && dataFull[i][idxFotoBarang]) urlsToHapus.push(dataFull[i][idxFotoBarang]);
        
        countDeletedTug10++; 
      } else {
        dataBaruSisa.push(dataFull[i]); 
      }
    }

    if (countDeletedTug10 === 0) {
      throw new Error(`Data nomor TUG ${noTug} tidak ditemukan.`);
    }

    let currentNoUrutTug10 = targetNoNum - 1; 
    let lastOriginalCleanTug10 = "";
    let isFirstNewGroupTug10 = true;

    for (let i = 1; i < dataBaruSisa.length; i++) {
      const cellValue = dataBaruSisa[i][colNoTugIdx];
      if (!cellValue) continue;

      const currentNoStr = cellValue.toString().trim();
      const currentNoClean = _normalizeKey(cellValue);
      const matchNum = currentNoStr.match(/^(\d+)/);
      const currentNoNum = matchNum ? parseInt(matchNum[1], 10) : 0;

      if (currentNoNum > targetNoNum) {
        if (isFirstNewGroupTug10) {
          currentNoUrutTug10++; 
          lastOriginalCleanTug10 = currentNoClean;
          isFirstNewGroupTug10 = false;
        } else if (currentNoClean !== lastOriginalCleanTug10) {
          currentNoUrutTug10++;
          lastOriginalCleanTug10 = currentNoClean;
        }
        
        dataBaruSisa[i][colNoTugIdx] = currentNoUrutTug10.toString().padStart(3, '0');
      }
    }

    sheet.clearContents(); 
    sheet.getRange(1, 1, dataBaruSisa.length, headers.length).setValues(dataBaruSisa);
         
    sheet.getRange(2, colNoTugIdx + 1, dataBaruSisa.length - 1, 1).setNumberFormat("@");
    
    const colTotalHarga = headers.indexOf("Total Harga") + 1;
    if (colTotalHarga > 0) {
      sheet.getRange(2, colTotalHarga, dataBaruSisa.length - 1, 1).setNumberFormat('"Rp"#,##0.00');
    }

    return {
      status: "success",
      msg: `Berhasil menghapus No TUG ${noTug}`,
      urls: urlsToHapus
    };
    
  } catch (e) { 
    console.error(e);
    throw new Error(e.message || e.toString()); 
  } finally {
    lock.releaseLock();
  }
}

/** 7. MENYIMPAN FOTO SERAH TERIMA BARANG **/
function saveFotoTug10GS(rowId, fileBlob) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName("TUG10");
    const data = sheet.getDataRange().getValues();
    const headers = data[0];
    
    const targetNoTug = data[rowId - 1][0]; 
    const colIdx = headers.indexOf("Foto Barang") + 1;
    if (colIdx === 0) throw "Kolom 'Foto Barang' tidak ditemukan!";

    const bucketName = "foto_evidence";
    const folderMenu = "foto_pengembalian_tug10";
    
    const sekarang = new Date();
    const formatWaktu = Utilities.formatDate(sekarang, ss.getSpreadsheetTimeZone(), "dd-MM-yyyy_HH.mm");
    
    const noTugClean = targetNoTug.toString().trim().replace(/\//g, "_");
    const namaFileBaru = "Foto_TUG_" + noTugClean + "_" + formatWaktu + ".jpg";
    
    const byteData = Utilities.base64Decode(fileBlob.data);
    const blob = Utilities.newBlob(byteData, "image/jpeg", namaFileBaru);
    
    const uploadUrl = "https://hljsswbnzppzuzzwhsfm.supabase.co/storage/v1/object/" + bucketName + "/" + folderMenu + "/" + namaFileBaru;
    const options = {
      method: 'post',
      headers: {
        'apikey': SUPABASE_KEY,
        'Authorization': 'Bearer ' + SUPABASE_KEY
      },
      payload: blob,
      muteHttpExceptions: true
    };

    const response = UrlFetchApp.fetch(uploadUrl, options);
    const responseCode = response.getResponseCode();
    if (responseCode !== 200) {
      throw "Supabase Error (" + responseCode + "): " + response.getContentText();
    }

    const url = "https://hljsswbnzppzuzzwhsfm.supabase.co/storage/v1/object/public/" + bucketName + "/" + folderMenu + "/" + namaFileBaru;

    let countUpdated = 0;
    for (let i = 1; i < data.length; i++) {
      if (data[i][0].toString() === targetNoTug.toString()) {
        sheet.getRange(i + 1, colIdx).setValue(url);
        countUpdated++;
      }
    }
    
    return "Sukses update " + countUpdated + " baris.";
  } catch (e) { 
    throw "Gagal Simpan Foto: " + e.toString(); 
  }
}
