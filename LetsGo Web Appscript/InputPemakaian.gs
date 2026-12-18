const FOLDER_FOTO_TUG9 = "1ZBK5-KKTBfOLuLHicn2-2NknXxx1RsCj";

// ==========================================
// 3. INPUT PEMAKAIAN (TUG9)
// ==========================================
function getInitialDataPemakaian(activeUsername) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const userSheet = ss.getSheetByName("User Manager");
    const userData = userSheet ? userSheet.getDataRange().getValues() : [];
    let userGudang = "";
    let isAdmin = false;

    if (activeUsername && userData.length > 0) {
      const searchTarget = activeUsername.toString().toLowerCase().trim();
      for (let i = 1; i < userData.length; i++) {
        if (userData[i][0] && userData[i][0].toString().toLowerCase().trim() === searchTarget) {
          isAdmin = (userData[i][2] && userData[i][2].toString().toLowerCase().trim() === "admin");
          userGudang = userData[i][4] || ""; 
          break;
        }
      }
    }

    const getCleanValues = (sheetName) => {
      const sh = ss.getSheetByName(sheetName);
      if (!sh) return [];
      const lastRow = sh.getLastRow();
      const lastCol = sh.getLastColumn();
      if (lastRow === 0 || lastCol === 0) return [];
      return sh.getRange(1, 1, lastRow, lastCol).getValues();
    };

    const dataBarang = getCleanValues("Database Barang");
    const dataUnit   = getCleanValues("Database Unit");
    const dataPIC    = getCleanValues("Database PIC Gudang");
    const dataKontrakDistribusi = getCleanValues("Kontrak Distribusi");
    const sheetKontrak = ss.getSheetByName("Database KR");
    let formattedKontrakData = [];
    
    if (sheetKontrak) {
      const dataKontrak = sheetKontrak.getDataRange().getValues();
      const rowsKontrak = dataKontrak.slice(1);
      
      let lastNo = "", lastMitra = "", lastBidang = "", lastTgl = "";
      
      let listKontrakFull = rowsKontrak.map(r => {
        if (r[1] && r[1].toString().trim() !== "") {
          lastNo = r[1].toString().trim();
          lastMitra = r[3] ? r[3].toString().trim() : "";
          lastBidang = r[4] ? r[4].toString().trim() : "";
          lastTgl = r[5] instanceof Date ? Utilities.formatDate(r[5], "GMT+8", "yyyy-MM-dd") : "";
        }
        return { 
          no: lastNo, 
          mitra: lastMitra, 
          bidang: lastBidang, 
          tanggal: lastTgl, 
          noItem: r[10] ? r[10].toString().trim() : "", 
          jumlah: (r[13] !== "" && !isNaN(r[13])) ? r[13] : 0,
          hargaSatuan: (r[14] !== "" && !isNaN(r[14])) ? r[14] : 0 
        };
      }).filter(x => x.no !== "" && x.noItem !== "");
      
      const mockHeader = ["NoKontrak", "NoItem", "Vendor", "Jumlah"];
      formattedKontrakData = [mockHeader];
      
      listKontrakFull.forEach(k => {
         formattedKontrakData.push([k.no, k.noItem, k.mitra, k.jumlah]);
      });
    }

    return {
      "barang": dataBarang,
      "unit": dataUnit,
      "pic": dataPIC,
      "kontrak": formattedKontrakData,
      "kontrakDistribusi": dataKontrakDistribusi, // 🔥 DIKIRIM KE FRONTEND
      "user": { "gudang": userGudang, "isAdmin": isAdmin }
    };
    
  } catch (e) {
    return { "error": e.toString(), "barang": [] };
  }
}

function getTug5WaitingList() {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sTug5 = ss.getSheetByName("Permintaan");
    if (!sTug5) return [];
    
    const lastRow = sTug5.getLastRow();
    const lastCol = sTug5.getLastColumn();
    if (lastRow === 0 || lastCol === 0) return [];
    
    return sTug5.getRange(1, 1, lastRow, lastCol).getDisplayValues();
  } catch (err) {
    return [["Error", "Data Permintaan Gagal Dimuat"]];
  }
}

function getDetailTug9(noTug) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName("TUG9");
    const data = sheet.getDataRange().getValues();
    const headers = data[0].map(h => h.toString().trim());

    const getIdx = (name) => headers.indexOf(name);
    const cleanNo = (val) => val.toString().trim().replace(/^0+/, '');
    const targetNo = cleanNo(noTug);

    // Filter semua baris yang NoTUG9-nya sama
    const rows = data.filter((r, i) => i !== 0 && cleanNo(r[getIdx("NoTUG9")]) === targetNo);
    
    if (rows.length === 0) throw "Nomor TUG " + noTug + " tidak ditemukan.";
    
    // Ambil data header dari baris pertama (karena header pasti sama semua dalam 1 nomor TUG)
    const firstRow = rows[0];
    const headerData = {
      "tanggal": firstRow[getIdx("Tanggal Pemakaian")] instanceof Date ? 
                 Utilities.formatDate(firstRow[getIdx("Tanggal Pemakaian")], "GMT+8", "yyyy-MM-dd") : 
                 firstRow[getIdx("Tanggal Pemakaian")],
      "gudang": firstRow[getIdx("Dari Gudang")],
      "dasar": firstRow[getIdx("Dasar Permintaan")],
      "unit": firstRow[getIdx("Dikeluarkan Ke")],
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

function getStokTersedia(namaGudang, noItem) {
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
 * FUNGSI SIMPAN DATA TUG9 (FORMAT VERTIKAL) - FIXED UPDATE MODE OVERWRITE + AUTO COPY FOTO/TTD
 * Satu item barang = Satu baris di GSheet (Diberi Pengaman Try...Catch Internal pada Baris Tindakan)
 */
function processSavePemakaian(payload) {
  const lock = LockService.getScriptLock();
  try {
    // 1. Kunci Script selama 15 detik agar nomor urut tidak duplikat
    lock.waitLock(15000);

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName("TUG9");
    if (!sheet) return { success: false, msg: "❌ Sheet TUG9 tidak ditemukan" };

    const dataFull = sheet.getDataRange().getValues();
    const headers = dataFull[0].map(h => h.toString().trim());
    
    // Fungsi pembantu cari index kolom
    const getCol = (name) => headers.indexOf(name);
    const idxNoTug = getCol("NoTUG9");

    // 2. Tentukan Nomor TUG9 (Wajib Angka Murni 3 Digit: 001, 002, dst)
    let noUrutMurni = "";
    const tahunSekarang = new Date().getFullYear(); // Ambil tahun berjalan otomatis

    let updateRowIndices = []; // Untuk mencatat index baris data lama jika mode update
    
    // === VARIABEL PENAMPUNG FOTO & TTD LAMA ===
    let existingFoto = "";
    let existingTtdPemeriksa = "";
    let existingTtdPenerima = "";
    let existingTtdVerifikasi = "";
    let existingTtdApproval = "";

    if (payload.isUpdate && payload.noTugTarget) {
      // Jika update, ambil angka depannya saja untuk NoTUG9 murni
      const valTarget = payload.noTugTarget.toString().trim();
      const match = valTarget.match(/^(\d+)/);
      noUrutMurni = match ? match[1].padStart(3, '0') : valTarget.padStart(3, '0');

      // Cari baris mana saja yang memiliki NoTUG9 ini & Ambil data TTD/Foto yang sudah ada
      for (let i = 1; i < dataFull.length; i++) {
        if (_normalizeKey(dataFull[i][idxNoTug]) === _normalizeKey(noUrutMurni)) {
          updateRowIndices.push(i + 1); // Simpan nomor baris aslinya (1-based index)
          
          // Ambil value Foto & TTD dari baris pertama yang ditemukan
          if (updateRowIndices.length === 1) {
            if (getCol("Foto Barang") > -1) existingFoto = dataFull[i][getCol("Foto Barang")] || "";
            if (getCol("TTD Pemeriksa") > -1) existingTtdPemeriksa = dataFull[i][getCol("TTD Pemeriksa")] || "";
            if (getCol("TTD Penerima") > -1) existingTtdPenerima = dataFull[i][getCol("TTD Penerima")] || "";
            if (getCol("TTD Verifikasi") > -1) existingTtdVerifikasi = dataFull[i][getCol("TTD Verifikasi")] || "";
            if (getCol("TTD Approval") > -1) existingTtdApproval = dataFull[i][getCol("TTD Approval")] || "";
          }
        }
      }
    } else {
      let maxNum = 0;
      
      // Sisir seluruh kolom NoTUG9 untuk mencari angka urut murni paling besar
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

    // ==================== FORMAT DASAR PERMINTAAN ====================
    let formatDasarPermintaan = "";
    if (payload["Dasar"]) {
      const stringDasar = payload["Dasar"].toString().trim();
      const matchDasar = stringDasar.match(/^(\d+)/); // Ambil angka di depan saja
      
      if (matchDasar) {
        const nomorAsliDasar = matchDasar[1].padStart(3, '0');
        formatDasarPermintaan = `${nomorAsliDasar}/DPB/UPKAL2/PLNND/${tahunSekarang}`;
      } else {
        formatDasarPermintaan = stringDasar;
      }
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

      // Mapping isi kolom sesuai Header di GSheet TUG9
      return headers.map(h => {
        switch(h) {
          case "NoTUG9": return noUrutMurni; 
          case "Tanggal Pemakaian": return payload["Tanggal"]; 
          case "Dari Gudang": return payload["Gudang"];
          case "Dasar Permintaan": return formatDasarPermintaan;
          case "Dikeluarkan Ke": return payload["Unit"];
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
          
          // === COPY FOTO & TTD LAMA KE BARIS BARU SECARA OTOMATIS ===
          case "Foto Barang": return payload.isUpdate ? existingFoto : ""; 
          case "TTD Pemeriksa": return payload.isUpdate ? existingTtdPemeriksa : "";
          case "TTD Penerima": return payload.isUpdate ? existingTtdPenerima : "";
          case "TTD Verifikasi": return payload.isUpdate ? existingTtdVerifikasi : "";
          case "TTD Approval": return payload.isUpdate ? existingTtdApproval : "";
          
          case "Link PDF": return "";
          case "Status WA": return "";
          default: return "";
        }
      });
    });

    
    // 6. PROSES SIMPAN / UPDATE TUG9
    const oldRowCount = updateRowIndices.length;
    const newRowCount = rowsToInsert.length;
    let startRow = 0;

    if (payload.isUpdate && oldRowCount > 0) {

      // MODE UPDATE
      startRow = updateRowIndices[0];

      if (newRowCount > oldRowCount) {
        const diff = newRowCount - oldRowCount;

        sheet.insertRowsAfter(
          startRow + oldRowCount - 1,
          diff
        );

      } else if (newRowCount < oldRowCount) {
        const diff = oldRowCount - newRowCount;

        sheet.deleteRows(
          startRow + newRowCount,
          diff
        );
      }

      if (newRowCount > 0) {
        sheet.getRange(
          startRow,
          1,
          newRowCount,
          headers.length
        ).setValues(rowsToInsert);
      }

    } else if (newRowCount > 0) {

      // MODE SIMPAN BARU
      startRow = sheet.getLastRow() + 1;

      sheet.getRange(
        startRow,
        1,
        newRowCount,
        headers.length
      ).setValues(rowsToInsert);
    }

    // FORMAT NOMOR DAN TOTAL HARGA
    if (newRowCount > 0 && startRow > 0) {

      sheet.getRange(
        startRow,
        idxNoTug + 1,
        newRowCount,
        1
      ).setNumberFormat("@");

      const colTotalHarga = getCol("Total Harga") + 1;

      if (colTotalHarga > 0) {
        sheet.getRange(
          startRow,
          colTotalHarga,
          newRowCount,
          1
        ).setNumberFormat('"Rp"#,##0.00');
      }
    }

    // PASTIKAN PERUBAHAN TUG9 TERSIMPAN
    SpreadsheetApp.flush();

    // 7. SINKRONISASI OTOMATIS TUG9 -> TUG10
    let hasilSyncTUG10;

    try {
      hasilSyncTUG10 = syncTUG9ToTUG10Return(
        noUrutMurni,
        true
      );

    } catch (syncError) {

      hasilSyncTUG10 = {
        success: false,
        msg: syncError.message || String(syncError)
      };
    }

    // 8. HASIL SIMPAN
    if (!hasilSyncTUG10 || !hasilSyncTUG10.success) {

      return {
        success: true,
        noTUG9: noUrutMurni,
        syncTUG10: hasilSyncTUG10,
        msg:
          "✅ TUG9 berhasil disimpan, tetapi sinkronisasi TUG10 gagal: " +
          (hasilSyncTUG10 ? hasilSyncTUG10.msg : "Tidak ada respons.")
      };
    }

    return {
      success: true,
      noTUG9: noUrutMurni,
      noTUG10: hasilSyncTUG10.noTug10 || "",
      syncTUG10: hasilSyncTUG10,
      msg:
        "✅ TUG9 berhasil disimpan. " +
        hasilSyncTUG10.msg
    };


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
UPDATE TTD & EDIT PEMAKAIAN
================================================ */
/** 1. AMBIL DAFTAR TUG9 PENDING (TTD KOSONG ATAU FOTO KOSONG) **/
function getTugWaitingList() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName("TUG9");
  const data = sheet.getDataRange().getValues();
  const headers = data[0];
  
  const idx = {
    noTug: headers.indexOf("NoTUG9"),
    tgl: headers.indexOf("Tanggal Pemakaian"),
    gudang: headers.indexOf("Dari Gudang"),
    ke: headers.indexOf("Dikeluarkan Ke"),
    kerja: headers.indexOf("Pekerjaan"),
    pemeriksa : headers.indexOf("Diserahkan oleh"),
    penerima : headers.indexOf("Penerima"),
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
          pemeriksa : data[i][idx.pemeriksa],
          penerima : data[i][idx.penerima],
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

/** 2. VERSI BERSIH: SIMPAN TTD INTERNAL LANGSUNG KE SUPABASE & SHEET (TUG9) **/
function saveTTDToDriveAndSheet(rowId, type, base64Data) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName("TUG9");
    if (!sheet) throw new Error("Sheet TUG9 tidak ditemukan!");

    const dataFull = sheet.getDataRange().getValues();
    const headers = dataFull[0].map(h => h.toString().trim());

    if (!dataFull[rowId - 1]) throw new Error("Baris referensi ID tidak valid!");
    const targetNoTug = dataFull[rowId - 1][0].toString().trim();

    let colName = (type.toLowerCase() === "pemeriksa") ? "TTD Pemeriksa" : "TTD Penerima";
    const colIdx = headers.indexOf(colName);
    if (colIdx === -1) throw new Error("Kolom '" + colName + "' tidak ditemukan di sheet TUG9!");

    const bucketName = "e_sign_pemakaian_tug9"; 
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

/** 3. HAPUS TOTAL DATA TUG9 SECARA FISIK (FIXED PENCATATAN FORMAT NOMOR) **/
function hapusTug9TotalGS(noTug) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName("TUG9");
    if (!sheet) throw new Error("Sheet TUG9 tidak ditemukan");

    const dataFull = sheet.getDataRange().getValues();
    const headers = dataFull[0].map(h => h.toString().trim());
    const colNoTugIdx = headers.indexOf("NoTUG9");
    
    if (colNoTugIdx === -1) throw new Error("Kolom NoTUG9 tidak ditemukan");
    
    const idxPemeriksa = headers.indexOf("TTD Pemeriksa");
    const idxPenerima = headers.indexOf("TTD Penerima");
    const idxVerifikasi = headers.indexOf("TTD Verifikasi");
    const idxApproval = headers.indexOf("TTD Approval");
    const idxFotoBarang = headers.indexOf("Foto Barang");

    const targetNoClean = _normalizeKey(noTug); 
    const targetNoNoZero = noTug.toString().trim().replace(/^0+/, ''); 
    const targetNoNum = parseInt(noTug, 10) || 0; 

    const dataBaruSisa = [dataFull[0]]; 
    let countDeleted = 0;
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
        if (idxPenerima !== -1 && dataFull[i][idxPenerima]) urlsToHapus.push(dataFull[i][idxPenerima]);
        if (idxVerifikasi !== -1 && dataFull[i][idxVerifikasi]) urlsToHapus.push(dataFull[i][idxVerifikasi]);
        if (idxApproval !== -1 && dataFull[i][idxApproval]) urlsToHapus.push(dataFull[i][idxApproval]);
        if (idxFotoBarang !== -1 && dataFull[i][idxFotoBarang]) urlsToHapus.push(dataFull[i][idxFotoBarang]);
        
        countDeleted++; 
      } else {
        dataBaruSisa.push(dataFull[i]); 
      }
    }

    if (countDeleted === 0) {
      throw new Error(`Data nomor TUG ${noTug} tidak ditemukan.`);
    }

    let currentNoUrut = targetNoNum - 1; 
    let lastOriginalClean = "";
    let isFirstNewGroup = true;

    for (let i = 1; i < dataBaruSisa.length; i++) {
      const cellValue = dataBaruSisa[i][colNoTugIdx];
      if (!cellValue) continue;

      const currentNoStr = cellValue.toString().trim();
      const currentNoClean = _normalizeKey(cellValue);
      const matchNum = currentNoStr.match(/^(\d+)/);
      const currentNoNum = matchNum ? parseInt(matchNum[1], 10) : 0;

      if (currentNoNum > targetNoNum) {
        if (isFirstNewGroup) {
          currentNoUrut++; 
          lastOriginalClean = currentNoClean;
          isFirstNewGroup = false;
        } else if (currentNoClean !== lastOriginalClean) {
          currentNoUrut++;
          lastOriginalClean = currentNoClean;
        }
        
        dataBaruSisa[i][colNoTugIdx] = currentNoUrut.toString().padStart(3, '0');
      }
    }

    sheet.clearContents(); 
    sheet.getRange(1, 1, dataBaruSisa.length, headers.length).setValues(dataBaruSisa);
         
    sheet.getRange(2, colNoTugIdx + 1, dataBaruSisa.length - 1, 1).setNumberFormat("@");
    
    const colTotalHarga = headers.indexOf("Total Harga") + 1;
    if (colTotalHarga > 0) {
      sheet.getRange(2, colTotalHarga, dataBaruSisa.length - 1, 1).setNumberFormat('"Rp"#,##0.00');
    }

    // Pastikan penghapusan TUG9 sudah tersimpan
    SpreadsheetApp.flush();

    // HAPUS DETAIL TUG10 DAN MAPPING BERDASARKAN NoTUG9
    const hasilHapusTUG10 =
      hapusTUG10DanMappingByNoTUG9(noTug, true);

    // Periksa hasil penghapusan TUG10
    if (!hasilHapusTUG10.success) {
      console.error(
        "TUG9 sudah dihapus, tetapi TUG10 gagal dihapus: " +
        hasilHapusTUG10.msg
      );

      return {
        status: "partial",
        msg: "TUG9 berhasil dihapus, tetapi TUG10/mapping gagal dihapus: " +
          hasilHapusTUG10.msg,
        urls: urlsToHapus,
        syncTUG10: hasilHapusTUG10
      };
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

function hapusFileSupabaseDariUrl(publicUrl) {
  try {
    if (!publicUrl || publicUrl.toString().trim() === "" || publicUrl.indexOf("supabase.co") === -1) return false;
    
    const bagianUrl = publicUrl.split("/storage/v1/object/public/");
    if (bagianUrl.length < 2) return false;
    
    const pathPenuh = bagianUrl[1]; 
    const susunanPath = pathPenuh.split("/");
    const bucketName = susunanPath[0];
    const filePathInBucket = susunanPath.slice(1).join("/");
    
    const deleteUrl = "https://hljsswbnzppzuzzwhsfm.supabase.co/storage/v1/object/" + bucketName + "/" + filePathInBucket;
    
    const options = {
      method: 'delete',
      headers: {
        'apikey': SUPABASE_KEY,
        'Authorization': 'Bearer ' + SUPABASE_KEY
      },
      muteHttpExceptions: true
    };
    
    const response = UrlFetchApp.fetch(deleteUrl, options);
    return response.getResponseCode() === 200;
  } catch (e) {
    return false;
  }
}

/** 7. MENYIMPAN FOTO SERAH TERIMA BARANG **/
function saveFotoHanyaGS(rowId, fileBlob) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName("TUG9");
    const data = sheet.getDataRange().getValues();
    const headers = data[0];
    
    const targetNoTug = data[rowId - 1][0]; 
    const colIdx = headers.indexOf("Foto Barang") + 1;
    if (colIdx === 0) throw "Kolom 'Foto Barang' tidak ditemukan!";

    const bucketName = "foto_evidence";
    const folderMenu = "foto_pemakaian_tug9";
    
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


function getBarangByTug(noTug) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName("Pemakaian");
  const data = sheet.getDataRange().getValues();
  const header = data[0];
  
  // Ambil index kolom
  const idxTug = header.indexOf("No TUG9"); 
  const idxNama = header.indexOf("Nama Barang");
  const idxItem = header.indexOf("No Item");
  const idxQR = header.indexOf("QR Code");
  const idxPenerima = header.indexOf("Penerima");
  const idxKerja = header.indexOf("Pekerjaan");

  let results = [];

  // Filter data yang No TUG-nya sama DAN kolom QR-nya berisi link drive (bukan material/sparepart)
  for (let i = 1; i < data.length; i++) {
    let qrVal = String(data[i][idxQR]);
    if (data[i][idxTug] == noTug && qrVal.includes("http")) {
      results.push({
        namaBarang: data[i][idxNama],
        noItem: data[i][idxItem],
        qrCode: qrVal,
        penerima: data[i][idxPenerima],
        pekerjaan: data[i][idxKerja]
      });
    }
  }
  
  return results;
}

function getItemsForPrintByTug(noTug) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheetTUG9 = ss.getSheetByName("TUG9");
  const sheetDB = ss.getSheetByName("Database Barang");
  const data = sheetTUG9.getDataRange().getValues();
  
  // 1. Ambil DB Barang untuk Mapping Jenis
  const dbData = sheetDB.getDataRange().getValues();
  const dbMap = {};
  for (let d = 1; d < dbData.length; d++) {
    const kode = dbData[d][1] ? dbData[d][1].toString().trim() : "";
    const jenis = dbData[d][0] ? dbData[d][0].toString().trim() : "";
    if (kode) dbMap[kode] = jenis;
  }

  // 2. Petakan Nama Header ke Indeks Kolom secara Otomatis
  const headers = data[0].map(h => h.toString().trim());
  
  const idxNoTug      = headers.indexOf("NoTUG9");
  const idxTanggal    = headers.indexOf("Tanggal Pemakaian");
  const idxUnit       = headers.indexOf("Dikeluarkan Ke");
  const idxPekerjaan  = headers.indexOf("Pekerjaan");
  const idxPenerima   = headers.indexOf("Penerima");
  const idxNamaBarang = headers.indexOf("Nama Barang");
  const idxNoItem     = headers.indexOf("No Item");
  const idxSatuan     = headers.indexOf("Satuan");
  const idxJumlah     = headers.indexOf("Jumlah");
  const idxKeterangan = headers.indexOf("Keterangan");

  // Validasi jika ada nama header yang salah ketik/tidak ditemukan
  if (idxNoTug === -1 || idxNamaBarang === -1 || idxNoItem === -1) {
    Logger.log("Error: Ada nama header utama yang tidak ditemukan di sheet TUG9.");
    return [];
  }

  const itemsToPrint = [];

  // 3. Loop secara VERTIKAL dari baris ke-2 (index 1) sampai akhir
  for (let r = 1; r < data.length; r++) {
    const rowData = data[r];
    
    // Cek apakah NoTUG9 cocok
    if (rowData[idxNoTug].toString().trim() === noTug.toString().trim()) {
      
      // Ambil metadata umum menggunakan indeks dinamis
      const rawDate = rowData[idxTanggal];
      const tglStr = rawDate instanceof Date ? Utilities.formatDate(rawDate, "GMT+8", "dd-MM-yyyy") : (rawDate || "-");
      
      const unit      = idxUnit !== -1 ? (rowData[idxUnit] || "-") : "-";
      const pekerjaan = idxPekerjaan !== -1 ? (rowData[idxPekerjaan] || "-") : "-";
      const penerima  = idxPenerima !== -1 ? (rowData[idxPenerima] || "-") : "-";
      
      // Ambil data barang spesifik
      let namaBarang = rowData[idxNamaBarang] ? rowData[idxNamaBarang].toString().trim() : "";
      let noItem     = rowData[idxNoItem] ? rowData[idxNoItem].toString().trim() : "";
      let satuan     = idxSatuan !== -1 ? (rowData[idxSatuan] || "") : "";
      let jumlah     = idxJumlah !== -1 ? (rowData[idxJumlah] || 1) : 1;
      let keterangan = idxKeterangan !== -1 ? (rowData[idxKeterangan] || "-") : "-";

      // Validasi & Filter APD
      if (namaBarang !== "" && noItem !== "") {
        if (dbMap[noItem] === "Alat Kerja/APD") {
          let content = `PEMAKAIAN APD/ALAT KERJA\n` +
                        `No TUG9 : ${noTug}\n` +
                        `Unit : ${unit}\n` +
                        `Nama : ${namaBarang}\n` +
                        `Item : ${noItem}\n` +
                        `Qty : ${jumlah} ${satuan}\n` +
                        `Ket : ${keterangan}\n` +
                        `Penerima : ${penerima}\n` +
                        `Tanggal : ${tglStr}`;

          itemsToPrint.push({
            namaBarang: namaBarang,
            noItem: noItem,
            penerima: penerima,
            pekerjaan: pekerjaan,
            unit: unit,
            keterangan: keterangan,
            tanggal: tglStr,
            qty: parseInt(jumlah) || 1,
            qrUrl: `https://quickchart.io/qr?text=${encodeURIComponent(content)}&size=300&margin=5`
          });
        }
      }
    }
  }
  
  return itemsToPrint;
}