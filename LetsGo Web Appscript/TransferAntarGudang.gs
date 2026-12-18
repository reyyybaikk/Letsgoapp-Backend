const FOLDER_FOTO_TUG8 = "1ZBK5-KKTBfOLuLHicn2-2NknXxx1RsCj";

// ==========================================
// 3. INPUT TUG8 (TUG8)
// ==========================================
function getInitialDataTUG8(activeUsername, tahap) {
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
    let userGudang = "";
    let isAdmin = false;

    if (activeUsername && userData.length > 0) {
      const searchTarget = activeUsername.toString().toLowerCase().trim();
      for (let i = 1; i < userData.length; i++) {
        if (userData[i][0] && userData[i][0].toString().toLowerCase().trim() === searchTarget) {
          isAdmin = (userData[i][2].toString().toLowerCase().trim() === "admin");
          userGudang = userData[i][4] || ""; 
          break;
        }
      }
    }

    let dataTug5 = [];
    try {
      const sTug5 = ss.getSheetByName("Permintaan");
      if (sTug5) {
        const lastRow = sTug5.getLastRow();
        const lastCol = sTug5.getLastColumn();
        if (lastRow > 0 && lastCol > 0) {
          dataTug5 = sTug5.getRange(1, 1, lastRow, lastCol).getDisplayValues(); 
        }
      }
    } catch (err) {
      dataTug5 = [["Error", "Data Permintaan Gagal Dimuat"]]; 
    }

    if (tahap === "tahap1") {
      return {
        "barang": [],
        "gudangtujuan": [], // Ganti dari "unit": []
        "pic": [],
        "permintaan": dataTug5, 
        "user": { "gudang": userGudang, "isAdmin": isAdmin }
      };
    }

    const dataBarang = getCleanValues("Database Barang");
    const dataGudangTujuan = getCleanValues("Database Unit");
    const dataPIC    = getCleanValues("Database PIC Gudang");

    return {
      "barang": dataBarang,
      "gudangtujuan": dataGudangTujuan,
      "pic": dataPIC,
      "permintaan": dataTug5, 
      "user": { "gudang": userGudang, "isAdmin": isAdmin }
    };
  } catch (e) {
    return { "error": e.toString(), "barang": [] };
  }
}

function getDetailTug8(noTug) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName("TUG8");
    const data = sheet.getDataRange().getValues();
    const headers = data[0].map(h => h.toString().trim());

    const getIdx = (name) => headers.indexOf(name);
    const cleanNo = (val) => val.toString().trim().replace(/^0+/, '');
    const targetNo = cleanNo(noTug);

    // Filter semua baris yang NoTUG8-nya sama
    const rows = data.filter((r, i) => i !== 0 && cleanNo(r[getIdx("NoTUG8")]) === targetNo);
    
    if (rows.length === 0) throw "Nomor TUG " + noTug + " tidak ditemukan.";
    
    // Ambil data header dari baris pertama (karena header pasti sama semua dalam 1 nomor TUG)
    const firstRow = rows[0];
    const headerData = {
      "tanggal": firstRow[getIdx("Tanggal TUG8")] instanceof Date ? 
                 Utilities.formatDate(firstRow[getIdx("Tanggal TUG8")], "GMT+8", "yyyy-MM-dd") : 
                 firstRow[getIdx("Tanggal TUG8")],
      "gudang": firstRow[getIdx("Dari Gudang")],
      "dasar": firstRow[getIdx("Dasar Permintaan")],
      "gudangtujuan": firstRow[getIdx("Dikeluarkan Ke")],
      "pekerjaan": firstRow[getIdx("Pekerjaan")],
      "fungsi": firstRow[getIdx("Fungsi")],
      "pic": firstRow[getIdx("Diserahkan oleh")],
      "penerima": firstRow[getIdx("Penerima")]
    };

    // Ambil semua item barang dari hasil filter baris tadi
    const items = rows.map(row => {
      return {
        nama: row[getIdx("Nama Barang")],
        noItem: row[getIdx("No Item")],
        satuan: row[getIdx("Satuan")],
        qty: row[getIdx("Jumlah")],
        harga: row[getIdx("Total Harga")],
        ket: row[getIdx("Keterangan")]
      };
    });

    return { header: headerData, details: items };

  } catch (err) {
    console.error(err);
    return { error: err.toString() };
  }
}

function getStokTersediaTUG8(namaGudang, noItem) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheetGudang = ss.getSheetByName(namaGudang);
  if (!sheetGudang) return 0;
  
  const data = sheetGudang.getDataRange().getValues();
  const header = data[0];

  // Cari index berdasarkan header yang kamu sebutkan tadi
  // Kita pakai Item No sesuai info terbaru kamu Boss
  const idxNoItem = header.indexOf("Item No"); 
  const idxStokAkhir = header.indexOf("Stock Akhir");

  // Jika header tidak ditemukan, kita coba fallback ke "No Item" siapa tahu ada beda ketik
  const finalIdxItem = idxNoItem !== -1 ? idxNoItem : header.indexOf("No Item");

  if (finalIdxItem === -1 || idxStokAkhir === -1) {
    console.error("Header tidak ditemukan di sheet: " + namaGudang);
    return 0;
  }

  // Loop mencari data yang cocok
  for (let i = 1; i < data.length; i++) {
    const itemCell = data[i][finalIdxItem] ? data[i][finalIdxItem].toString().trim() : "";
    const searchKey = noItem ? noItem.toString().trim() : "";
    
    if (itemCell === searchKey) {
      return data[i][idxStokAkhir] || 0;
    }
  }
  return 0;
}

/**
 * FUNGSI SIMPAN DATA TUG8 (FORMAT VERTIKAL)
 * Satu item barang = Satu baris di GSheet
 */
function processSaveTUG8(payload) {
  const lock = LockService.getScriptLock();
  try {
    // 1. Kunci Script selama 15 detik agar nomor urut tidak duplikat
    lock.waitLock(15000);

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName("TUG8");
    if (!sheet) return { success: false, msg: "❌ Sheet TUG8 tidak ditemukan" };

    const dataFull = sheet.getDataRange().getValues();
    const headers = dataFull[0].map(h => h.toString().trim());
    
    // Fungsi pembantu cari index kolom
    const getCol = (name) => headers.indexOf(name);
    const idxNoTug = getCol("NoTUG8");

    // 2. Tentukan Nomor TUG8 (Wajib Angka Murni 3 Digit: 001, 002, dst)
    let noUrutMurni = "";
    let formatPanjangInstansi = "";
    const tahunSekarang = new Date().getFullYear(); // Ambil tahun berjalan otomatis (2026)

    if (payload.isUpdate && payload.noTugTarget) {
      // Jika update, ambil angka depannya saja untuk NoTUG8 murni
      const valTarget = payload.noTugTarget.toString().trim();
      const match = valTarget.match(/^(\d+)/);
      noUrutMurni = match ? match[1].padStart(3, '0') : valTarget.padStart(3, '0');
    } else {
      let maxNum = 0;
      
      // Sisir seluruh kolom NoTUG8 untuk mencari angka urut murni paling besar
      if (dataFull.length > 1) {
        for (let i = 1; i < dataFull.length; i++) {
          const val = dataFull[i][idxNoTug];
          if (val && val.toString().trim() !== "") {
            const match = val.toString().trim().match(/^(\d+)/);
            if (match) {
              const num = parseInt(match[1], 10);
              if (num > maxNum) {
                maxNum = num;
              }
            }
          }
        }
      }
      
      let nextNum = maxNum + 1;
      noUrutMurni = nextNum.toString().padStart(3, '0'); // Hasil: "001", "002", dst
    }

    // Buat format instansi panjang lengkap (NoTUG5) berdasarkan angka urutan terbaru
    if (noUrutMurni !== "") {
      formatPanjangInstansi = `${noUrutMurni}/DPB/UPKAL2/PLNND/${tahunSekarang}`;
    }

    // 3. Cari Data Manager & Jabatan (Autofill)
    let manager = "";
    let jabatan = "";
    const sheetM = ss.getSheetByName("Database Manager");
    if (sheetM) {
      const dbM = sheetM.getDataRange().getValues();
      const matchRow = dbM.find(r => 
        _normalizeKey(r[0]) === _normalizeKey(payload["Gudang"]) && 
        _normalizeKey(r[1]) === _normalizeKey(payload["Pekerjaan"])
      );
      if (matchRow) { 
        manager = matchRow[2]; 
        jabatan = matchRow[3]; 
      }
    }

    // 4. Ambil Database Barang (untuk Harga Satuan)
    const dbB = ss.getSheetByName("Database Barang")?.getDataRange().getValues() || [];

    // 5. Susun Baris-Baris Baru (Looping Item Barang)
    const rowsToInsert = payload.listBarang.map(item => {
      let hargaSatuan = 0;
      const itemRow = dbB.find(r => r[1] && r[1].toString().trim() === item["No Item"].toString().trim());
      if (itemRow) {
        hargaSatuan = parseFloat(itemRow[4]) || 0; // Kolom E (index 4)
      }
      const totalHarga = hargaSatuan * (parseFloat(item["Jumlah"]) || 0);

      // Mapping isi kolom sesuai Header di GSheet TUG8
      return headers.map(h => {
        switch(h) {
          case "NoTUG8": return noUrutMurni; // Kolom NoTUG8 diisi murni angka biasa (001, 002)
          case "Tanggal Transfer": return payload["Tanggal"]; 
          case "Dari Gudang": return payload["Gudang"];
          case "Dasar Permintaan": return formatPanjangInstansi; // Sesuai instruksi: NoTUG5 format panjang ditulis ke sini Boss!
          case "Dikeluarkan Ke": return payload["Gudang Tujuan"];
          case "Pekerjaan": return payload["Pekerjaan"];
          case "Fungsi": return payload["Fungsi"];
          case "Diserahkan oleh": return payload["PIC Penyerah"];
          case "Penerima": return payload["Penerima"];
          case "Nama Barang": return item["Nama Barang"];
          case "No Item": return item["No Item"];
          case "Satuan": return item["Satuan"];
          case "Jumlah": return item["Jumlah"];
          case "Total Harga": return totalHarga;
          case "Keterangan": return item["Keterangan"];
          case "Mengetahui": return manager;
          case "Jabatan": return jabatan;
          case "Status": return "";
          case "Foto Barang": return ""; 
          case "Link PDF": return "";
          case "Status WA": return "";
          default: return "";
        }
      });
    });

    // 6. Proses Simpan / Update
    if (rowsToInsert.length > 0) {
      if (payload.isUpdate) {
        for (let i = dataFull.length - 1; i >= 1; i--) {
          // Cari baris lama berdasarkan NoTUG8 murni
          if (_normalizeKey(dataFull[i][idxNoTug]) === _normalizeKey(noUrutMurni)) {
            sheet.getRange(i + 1, 1, 1, headers.length).clearContent();
          }
        }
      }
      
      // Tempel data baru di baris terbawah
      const startRow = sheet.getLastRow() + 1;
      sheet.getRange(startRow, 1, rowsToInsert.length, headers.length).setValues(rowsToInsert);
      
      // KUNCI: Set format Text agar angka "001" tidak luluh jadi angka "1" murni oleh Google Sheet
      sheet.getRange(startRow, idxNoTug + 1, rowsToInsert.length, 1).setNumberFormat("@");
      
      // Format Rupiah untuk kolom Total Harga
      const colTotalHarga = getCol("Total Harga") + 1;
      if (colTotalHarga > 0) {
        sheet.getRange(startRow, colTotalHarga, rowsToInsert.length, 1).setNumberFormat('"Rp"#,##0.00');
      }
    }

    return { success: true, msg: "✅ Data Berhasil Disimpan" };

  } catch (err) {
    console.error(err);
    return { success: false, msg: "❌ Error: " + err.toString() };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Helper untuk normalisasi teks (Hanya perlu ditulis 1 kali saja Boss)
 */
function _normalizeKey(str) {
  if (!str) return "";
  return str.toString().toLowerCase().replace(/\s+/g, "");
}


/* ================================================
UPDATE TTD & EDIT TUG8
================================================ */
/** 1. AMBIL DAFTAR TUG8 PENDING (TTD KOSONG ATAU FOTO KOSONG) **/
function getTug8WaitingList() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName("TUG8");
  const data = sheet.getDataRange().getValues();
  const headers = data[0];
  
  const idx = {
    noTug: headers.indexOf("NoTUG8"),
    tgl: headers.indexOf("Tanggal TUG8"),
    gudang: headers.indexOf("Dari Gudang"),
    ke: headers.indexOf("Dikeluarkan Ke"),
    kerja: headers.indexOf("Pekerjaan"),
    foto: headers.indexOf("Foto Barang"),
    ttdPemeriksa: headers.indexOf("TTD Pemeriksa"),
    ttdPenerima: headers.indexOf("TTD Penerima"),
    ttdVerifikasi: headers.indexOf("TTD Verifikasi"),
    ttdApproval: headers.indexOf("TTD Approval"),
    statusWa: headers.indexOf("Status WA")
  };

  let resultsMap = {}; // Gunakan object untuk grouping NoTUG

  for (let i = 1; i < data.length; i++) {
    const noTug = data[i][idx.noTug];
    if (!noTug) continue;

    const foto = data[i][idx.foto] || "";
    const ttd1 = data[i][idx.ttdPemeriksa];
    const ttd2 = data[i][idx.ttdPenerima];
    const ttd3 = data[i][idx.ttdVerifikasi];
    const ttd4 = data[i][idx.ttdApproval];

    // Cek apakah baris ini masih butuh tindakan
    const butuhTindakan = (!foto || foto === "" || !ttd1 || !ttd2 || !ttd3 || !ttd4);

    if (butuhTindakan) {
      // Jika NoTUG ini belum masuk ke map, tambahkan
      if (!resultsMap[noTug]) {
        let tglStr = "";
        try {
          if(data[i][idx.tgl]) tglStr = Utilities.formatDate(new Date(data[i][idx.tgl]), "GMT+8", "dd/MM/yyyy");
        } catch(e) { tglStr = data[i][idx.tgl]; }

        resultsMap[noTug] = {
          rowId: i + 1, // Kita simpan salah satu rowId sebagai jangkar
          noTug: noTug,
          tanggal: tglStr,
          dariGudang: data[i][idx.gudang],
          dikeluarkanKe: data[i][idx.ke],
          pekerjaan: data[i][idx.kerja],
          urlFoto: foto,
          ttdPemeriksa: ttd1, 
          ttdPenerima: ttd2,
          ttdVerifikasi: ttd3,
          ttdApproval: ttd4,
          statusWa: idx.statusWa > -1 ? data[i][idx.statusWa].toString() : ""
        };
      }
    }
  }
  // Ubah Map kembali menjadi Array
  return Object.values(resultsMap);
}

/** 2. SIMPAN TTD (DARI MODAL KE DRIVE & SHEET) **/
function saveTTDToDriveAndSheetTUG8(rowId, type, base64Data) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName("TUG8");
    if (!sheet) throw new Error("Sheet TUG8 tidak ditemukan!");

    const dataFull = sheet.getDataRange().getValues();
    const headers = dataFull[0].map(h => h.toString().trim());

    if (!dataFull[rowId - 1]) throw new Error("Baris referensi ID tidak valid!");
    const targetNoTug = dataFull[rowId - 1][0].toString().trim();

    let colName = (type.toLowerCase() === "pemeriksa") ? "TTD Pemeriksa" : "TTD Penerima";
    const colIdx = headers.indexOf(colName);
    if (colIdx === -1) throw new Error("Kolom '" + colName + "' tidak ditemukan di sheet TUG8!");

    const bucketName = "e_sign_transfer_mutasi_tug8"; 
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

    let adaPerubahan = false;

    for (let i = 1; i < dataFull.length; i++) {
      if (dataFull[i][0].toString().trim() === targetNoTug) {
        valuesTTD[i - 1][0] = publicUrl;
        adaPerubahan = true;
      }
    }

    if (adaPerubahan) {
      rangeTTD.setValues(valuesTTD);
    }
    
    return publicUrl;
  } catch (e) { 
    throw new Error(e.message || e.toString()); 
  }
}

/** 3. HAPUS TOTAL 1 BARIS DATA TUG8 **/
function hapusTug8TotalGS(noTug) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName("TUG8");
    if (!sheet) throw new Error("Sheet TUG8 tidak ditemukan");

    const dataFull = sheet.getDataRange().getValues();
    const headers = dataFull[0].map(h => h.toString().trim());
    const colNoTugIdx = headers.indexOf("NoTUG8");
    
    if (colNoTugIdx === -1) throw new Error("Kolom NoTUG8 tidak ditemukan");
    
    const idxPemeriksa = headers.indexOf("TTD Pemeriksa");
    const idxPenerima = headers.indexOf("TTD Penerima");
    const idxFotoBarang = headers.indexOf("Foto Barang");

    const targetNo = noTug.toString().trim();
    const targetNoNum = parseInt(targetNo, 10); 

    let dataValid = [];
    let currentNoUrut = targetNoNum - 1; 
    let lastOriginalNo = "";
    let isFirstNewGroup = true;
    let countDeleted = 0;
    const urlsToHapus = [];

    for (let i = 1; i < dataFull.length; i++) {
      const row = dataFull[i];
      
      const isBlankRow = row.some(cell => cell !== null && cell.toString().trim() !== "");
      if (!isBlankRow) continue;

      const currentNoStr = row[colNoTugIdx].toString().trim();
      
      if (currentNoStr === targetNo) {
        if (idxPemeriksa !== -1 && row[idxPemeriksa]) urlsToHapus.push(row[idxPemeriksa]);
        if (idxPenerima !== -1 && row[idxPenerima]) urlsToHapus.push(row[idxPenerima]);
        if (idxFotoBarang !== -1 && row[idxFotoBarang]) urlsToHapus.push(row[idxFotoBarang]);
        
        countDeleted++;
        continue;
      }

      const currentNoNum = parseInt(currentNoStr, 10) || 0;

      if (currentNoNum > targetNoNum) {
        if (isFirstNewGroup) {
          currentNoUrut++; 
          lastOriginalNo = currentNoStr;
          isFirstNewGroup = false;
        } else if (currentNoStr !== lastOriginalNo) {
          currentNoUrut++;
          lastOriginalNo = currentNoStr;
        }
        
        row[colNoTugIdx] = currentNoUrut.toString().padStart(3, '0');
      } 

      dataValid.push(row);
    }

    if (countDeleted === 0) {
      throw new Error(`Data nomor TUG ${targetNo} tidak ditemukan.`);
    }

    const lastRow = sheet.getLastRow();
    if (lastRow >= 2) {
      sheet.getRange(2, 1, lastRow - 1, sheet.getLastColumn()).clearContent();
    }

    if (dataValid.length > 0) {
      sheet.getRange(2, 1, dataValid.length, sheet.getLastColumn()).setValues(dataValid);
      sheet.getRange(2, colNoTugIdx + 1, dataValid.length, 1).setNumberFormat("@");
    }

    return {
      status: "success",
      msg: `Berhasil menghapus No TUG ${targetNo}`,
      urls: urlsToHapus
    };
    
  } catch (e) { 
    throw new Error(e.message || e.toString()); 
  }
}

/** 7. MENYIMPAN FOTO SERAH TERIMA BARANG **/
function saveFotoHanyaGSTUG8(rowId, fileBlob) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName("TUG8");
    const data = sheet.getDataRange().getValues();
    const headers = data[0];
    
    const targetNoTug = data[rowId - 1][0]; 
    const colIdx = headers.indexOf("Foto Barang") + 1;
    if (colIdx === 0) throw "Kolom 'Foto Barang' tidak ditemukan!";

    const bucketName = "foto_evidence";
    const folderMenu = "foto_transferantargudang_tug8";
    
    const sekarang = new Date();
    const formatWaktu = Utilities.formatDate(sekarang, ss.getSpreadsheetTimeZone(), "dd-MM-yyyy_HH.mm");
    
    const noTugClean = targetNoTug.toString().trim().replace(/\//g, "_");
    const namaFileBaru = "Foto Transfer " + noTugClean + "_" + formatWaktu + ".jpg";
    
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