const FOLDER_FOTO = "14IeMOf8HcW7Tn3450iHwjvk0XMoFb1-Y";
const FOLDER_FOTO_ID = "14IeMOf8HcW7Tn3450iHwjvk0XMoFb1-Y";

// ==========================================
// 2. INPUT PENERIMAAN (TUG3&4)
// ==========================================
// --- 1. MODIFIKASI MASTER DATA (Sertakan Waiting List) ---
function getMasterDataPenerimaan(activeUsername) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();

    // Helper lokal: petakan header pada masing-masing sheet.
    const normalizeHeader = (value) => String(value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
    const buildHeaderMap = (headers, sheetName, requiredHeaders) => {
      const map = {};
      headers.forEach((header, index) => {
        const key = normalizeHeader(header);
        if (key) map[key] = index;
      });
      requiredHeaders.forEach(name => {
        if (!Object.prototype.hasOwnProperty.call(map, normalizeHeader(name))) {
          throw new Error(`Header '${name}' tidak ditemukan pada sheet '${sheetName}'.`);
        }
      });
      return map;
    };
    const valueByHeader = (row, map, header) => row[map[normalizeHeader(header)]];
    const formatTanggalSPK = (value) => {
      if (value === null || value === undefined || value === "") return "";
      if (value instanceof Date && !isNaN(value.getTime())) {
        return Utilities.formatDate(value, "GMT+8", "yyyy-MM-dd");
      }
      const text = value.toString().trim();
      const isoMatch = text.match(/^(\d{4}-\d{2}-\d{2})/);
      if (isoMatch) return isoMatch[1];
      const dmyMatch = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
      if (dmyMatch) {
        return `${dmyMatch[3]}-${dmyMatch[2].padStart(2, "0")}-${dmyMatch[1].padStart(2, "0")}`;
      }
      const parsed = new Date(text);
      return isNaN(parsed.getTime()) ? "" : Utilities.formatDate(parsed, "GMT+8", "yyyy-MM-dd");
    };

    // 1. Data kontrak KHS dari Database KR; kolom dirujuk berdasarkan nama header.
    const sheetKontrak = ss.getSheetByName("Database KR");
    let listKontrakFull = [];
    if (sheetKontrak) {
      const data = sheetKontrak.getDataRange().getValues();
      if (data.length > 0) {
        const columns = buildHeaderMap(data[0], "Database KR", [
          "Nomor KR", "Vendor", "Bidang", "Tgl Acc Vendor",
          "Kode Material", "Jumlah", "Harga Satuan"
        ]);
        const rows = data.slice(1);
        let lastNo = "", lastMitra = "", lastBidang = "", lastTgl = "";

        listKontrakFull = rows.map(row => {
          const nomorKR = valueByHeader(row, columns, "Nomor KR");
          if (nomorKR && nomorKR.toString().trim() !== "") {
            lastNo = nomorKR.toString().trim();
            const vendor = valueByHeader(row, columns, "Vendor");
            const bidang = valueByHeader(row, columns, "Bidang");
            const tgl = valueByHeader(row, columns, "Tgl Acc Vendor");
            lastMitra = vendor ? vendor.toString().trim() : "";
            lastBidang = bidang ? bidang.toString().trim() : "";
            lastTgl = tgl instanceof Date
              ? Utilities.formatDate(tgl, "GMT+8", "yyyy-MM-dd")
              : "";
          }
          const kode = valueByHeader(row, columns, "Kode Material");
          const jumlah = valueByHeader(row, columns, "Jumlah");
          const harga = valueByHeader(row, columns, "Harga Satuan");
          return {
            no: lastNo,
            mitra: lastMitra,
            bidang: lastBidang,
            tanggal: lastTgl,
            noItem: kode ? kode.toString().trim() : "",
            jumlah: (jumlah !== "" && !isNaN(jumlah)) ? jumlah : 0,
            hargaSatuan: (harga !== "" && !isNaN(harga)) ? harga : 0
          };
        }).filter(item => item.no !== "" && item.noItem !== "");
      }
    }

    // 2. Data SPK dari Database SPK; menggunakan header baru.
    const sheetSPK = ss.getSheetByName("Database SPK");
    let listSPKFull = [];
    if (sheetSPK) {
      const dataSPK = sheetSPK.getDataRange().getValues();
      if (dataSPK.length > 0) {
        const columns = buildHeaderMap(dataSPK[0], "Database SPK", [
          "Nomor SPK", "Vendor", "Bidang", "Tgl SPK",
          "Kode Material", "Jumlah", "Harga Satuan"
        ]);
        const rowsSPK = dataSPK.slice(1);
        let lastNoSPK = "", lastVendorSPK = "", lastBidangSPK = "", lastTglSPK = "";

        listSPKFull = rowsSPK.map(row => {
          const nomorSPK = valueByHeader(row, columns, "Nomor SPK");
          if (nomorSPK && nomorSPK.toString().trim() !== "") {
            lastNoSPK = nomorSPK.toString().trim();
            const vendor = valueByHeader(row, columns, "Vendor");
            const bidang = valueByHeader(row, columns, "Bidang");
            lastVendorSPK = vendor ? vendor.toString().trim() : "";
            lastBidangSPK = bidang ? bidang.toString().trim() : "";
            lastTglSPK = formatTanggalSPK(valueByHeader(row, columns, "Tgl SPK"));
          }
          const kode = valueByHeader(row, columns, "Kode Material");
          const jumlah = valueByHeader(row, columns, "Jumlah");
          const harga = valueByHeader(row, columns, "Harga Satuan");
          return {
            no: lastNoSPK,
            mitra: lastVendorSPK,
            bidang: lastBidangSPK,
            tanggal: lastTglSPK,
            noItem: kode ? kode.toString().trim() : "",
            jumlah: (jumlah !== "" && !isNaN(jumlah)) ? jumlah : 0,
            hargaSatuan: (harga !== "" && !isNaN(harga)) ? harga : 0
          };
        }).filter(item => item.no !== "" && item.noItem !== "");
      }
    }

    // Cari data user & hak akses (mapping User Manager tetap seperti kode asli).
    const userSheet = ss.getSheetByName("User Manager");
    const userData = userSheet ? userSheet.getDataRange().getValues() : [];
    let userGudang = "", isAdmin = false;
    if (activeUsername && userData.length > 0) {
      const searchTarget = activeUsername.toString().toLowerCase().trim();
      for (let i = 1; i < userData.length; i++) {
        if (userData[i][0] && userData[i][0].toString().toLowerCase().trim() === searchTarget) {
          isAdmin = (userData[i][2] && userData[i][2].toString().toLowerCase() === "admin");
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

    return {
      user: { gudang: userGudang, isAdmin: isAdmin },
      barang: getCleanValues("Database Barang"),
      mitra: getCleanValues("Database Mitra"),
      pic: getCleanValues("Database PIC Gudang"),
      unit: getCleanValues("Database Unit"),
      kontrak: listKontrakFull,
      spk: listSPKFull
    };
  } catch (err) {
    return { error: err.message };
  }
}


// --- 2. FUNGSI BARU: AMBIL DETAIL UNTUK EDIT ---
function getDetailTug4(noTug) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName("TUG3&4");
    const data = sheet.getDataRange().getValues();
    const headers = data[0].map(h => h.toString().trim());

    const cleanNo = (val) => val.toString().trim().replace(/^0+/, '');
    const targetNo = cleanNo(noTug);

    // Ambil semua baris yang cocok dengan NoTUG tersebut
    const matchedRows = data.filter((row, index) => index !== 0 && cleanNo(row[0]) === targetNo);

    if (matchedRows.length === 0) throw "Nomor TUG " + noTug + " tidak ditemukan.";

    // Ambil data header dari baris pertama saja (karena header di setiap baris sama)
    const firstRow = matchedRows[0];
    const headerData = {
      "no_tug": firstRow[0],
      "gudang": firstRow[1],
      "tanggal_terima": firstRow[2] instanceof Date ? Utilities.formatDate(firstRow[2], "GMT+8", "yyyy-MM-dd") : firstRow[2],
      "mitra": firstRow[3],
      "kontrak": firstRow[4],
      "tanggal_kontrak": firstRow[5] instanceof Date ? Utilities.formatDate(firstRow[5], "GMT+8", "yyyy-MM-dd") : firstRow[5],
      "pekerjaan": firstRow[6],
      "fungsi": firstRow[7],
      "pemeriksa": firstRow[8]
    };

    // Mapping items dari setiap baris yang ditemukan
    const items = matchedRows.map(row => {
      return {
        nama: row[9],   // Nama Barang
        noItem: row[10], // No Item
        satuan: row[11], // Satuan
        qty: row[12],    // Jumlah
        harga: row[13],  // Harga Satuan
        total: row[14],  // Total Harga
        ket: row[15]     // Keterangan
      };
    });

    return { header: headerData, details: items };
  } catch (err) {
    return { error: err.toString() };
  }
}

// --- 3. MODIFIKASI SAVE: HANDLE NEW & UPDATE ---
function processSavePenerimaan(payload, isUpdate, oldTug) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName("TUG3&4");
    const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(h => h.toString().trim());
    const timezone = "GMT+8"; // Set ke WITA
    const dateFormat = "dd/MM/yyyy"; // Format yang Boss minta

    let currentNoTug;

    // 1. Tentukan NoTUG3&4
    if (isUpdate && oldTug) {
      currentNoTug = oldTug;
      // Jika Update: Hapus dulu baris lama dengan NoTUG yang sama agar tidak duplikat saat simpan ulang
      const data = sheet.getDataRange().getValues();
      const cleanTarget = oldTug.toString().replace(/^0+/, '');
      
      // Hapus dari baris bawah ke atas agar index tidak berantakan
      for (let i = data.length - 1; i >= 1; i--) {
        if (data[i][0].toString().replace(/^0+/, '') === cleanTarget) {
          sheet.deleteRow(i + 1);
        }
      }
    } else {
      let nextNo = 1;
      if (sheet.getLastRow() > 1) {
        const lastValue = sheet.getRange(sheet.getLastRow(), 1).getValue().toString();
        const match = lastValue.match(/(\d+)$/);
        if (match) nextNo = parseInt(match[1]) + 1;
      }
      currentNoTug = nextNo.toString().padStart(3, '0');
    }

    // 2. Mapping Data Barang ke Baris Vertikal
    const allRows = [];
    
    if (payload.items && payload.items.length > 0) {
      payload.items.forEach(item => {
        const row = headers.map(h => {
          // Data Header (Diulang di setiap baris barang)
          if (h === "NoTUG4") return currentNoTug;
          if (h === "Diterima Gudang") return payload["penerimaan-gudang"];
          if (h === "Tanggal Terima") {return payload["penerimaan-tgl"] ? Utilities.formatDate(new Date(payload["penerimaan-tgl"]), timezone, dateFormat) : "";}
          if (h === "Mitra") return payload["penerimaan-mitra"];
          if (h === "Dasar Kontrak") return payload["penerimaan-kontrak"];
          if (h === "Tanggal Kontrak") {return payload["penerimaan-tgl-kontrak"] ? Utilities.formatDate(new Date(payload["penerimaan-tgl-kontrak"]), timezone, dateFormat) : "";}
          if (h === "Pekerjaan") return payload["penerimaan-pekerjaan"] || ""; // Tambahkan jika ada di form
          if (h === "Fungsi") return payload["penerimaan-fungsi"];
          if (h === "Diperiksa oleh") return payload["penerimaan-pemeriksa"];
          
          // Data Barang (Spesifik per baris)
          if (h === "Nama Barang") return item.nama;
          if (h === "No Item") return item.no;
          if (h === "Satuan") return item.satuan;
          if (h === "Jumlah") return item.qty;
          if (h === "Harga Satuan") return item.harga || 0;
          if (h === "Total Harga") return (item.qty * (item.harga || 0));
          if (h === "Keterangan") return item.ket;

          // Status & Metadata
          if (h === "Status Proses") return isUpdate ? "Updated" : "Foto Belum Lengkap";
          
          // Kolom lainnya (kosongkan jika tidak ada di payload)
          return ""; 
        });
        allRows.push(row);
      });
    }

    // 3. Simpan ke Sheet
    if (allRows.length > 0) {
      const lastRow = sheet.getLastRow();
      sheet.getRange(lastRow + 1, 1, allRows.length, headers.length).setValues(allRows);
      
      // Format kolom NoTUG4 agar tetap 3 digit (Kolom A)
      sheet.getRange(lastRow + 1, 1, allRows.length, 1).setNumberFormat("000");
    }

    // Delay untuk sinkronisasi (Opsional, sesuaikan dengan kebutuhan)
    Utilities.sleep(2000); 
    
    return { success: true, msg: "✅ Berhasil " + (isUpdate ? "Update" : "Simpan") + " No: " + currentNoTug };

  } catch (e) {
    return { success: false, msg: "❌ Error: " + e.toString() };
  }
}

function getTug4WaitingList() {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName("TUG3&4");
    if (!sheet) return [];

    const data = sheet.getDataRange().getValues();
    const headers = data[0].map(h => h.toString().trim());
    
    const idxStatus = headers.indexOf("Status Proses");
    const idxNoTug = headers.indexOf("NoTUG4");
    
    if (idxStatus === -1 || idxNoTug === -1) return [];

    let grouped = {};

    // Loop data dari atas ke bawah
    for (let i = 1; i < data.length; i++) {
      const row = data[i];
      const noTug = row[idxNoTug] ? row[idxNoTug].toString() : "";
      const status = row[idxStatus] ? row[idxStatus].toString().trim() : "";
      
      if (noTug && status !== "Done/Selesai") {
        if (!grouped[noTug]) {
          grouped[noTug] = {
            rowId: i + 1, 
            noTug: noTug,
            tanggal: row[2] instanceof Date ? Utilities.formatDate(row[2], "GMT+8", "dd/MM/yyyy") : row[2],
            gudang: row[1],
            mitra: row[3],
            kontrak: row[4],
            pemeriksa: row[8],
            urlFoto: row[16],
            urlSJ: row[17],
            ttdPemeriksa: row[18],
            ttdApproval: row[24],
            statusProses: status,
            statusWa: row[28],
            itemCount: 0 
          };
        }
        grouped[noTug].itemCount++;
      }
    }

    // Return dalam bentuk array
    return Object.values(grouped);
  } catch (err) {
    return [];
  }
}


function uploadFotoPenerimaan(noTug, fileObj, jenis) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName("TUG3&4");
    
    const bucketName = "foto_evidence";
    const folderMenu = "foto_penerimaan_tug3_tug4";
    
    const sekarang = new Date();
    const formatWaktu = Utilities.formatDate(sekarang, ss.getSpreadsheetTimeZone(), "dd-MM-yyyy_HH.mm");
    
    const noTugClean = noTug.toString().trim().replace(/\//g, "_");
    const awalanJudul = (jenis === 'barang') ? "Foto_Barang_TUG_" : "Surat_Jalan_TUG_";
    const namaFileBaru = awalanJudul + noTugClean + "_" + formatWaktu + ".jpg";

    const decodedData = Utilities.base64Decode(fileObj.data); 
    const blob = Utilities.newBlob(decodedData, "image/jpeg", namaFileBaru);
    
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

    const fileUrl = "https://hljsswbnzppzuzzwhsfm.supabase.co/storage/v1/object/public/" + bucketName + "/" + folderMenu + "/" + namaFileBaru;

    const range = sheet.getDataRange();
    const data = range.getValues();
    const headers = data[0].map(h => h.toString().trim());
    
    const idxNoTug = headers.indexOf("NoTUG4");
    const colName = (jenis === 'barang') ? "Foto Barang" : "Foto Surat Jalan";
    const idxFoto = headers.indexOf(colName);
    
    if (idxNoTug === -1 || idxFoto === -1) {
      throw new Error("Header 'NoTUG4' atau '" + colName + "' tidak ditemukan!");
    }

    const cleanTarget = noTug.toString().trim().replace(/^0+/, '');

    for (let i = 1; i < data.length; i++) {
      const currentNoTug = data[i][idxNoTug] ? data[i][idxNoTug].toString().trim().replace(/^0+/, '') : "";
      if (currentNoTug === cleanTarget) {
        data[i][idxFoto] = fileUrl;
      }
    }

    range.setValues(data);
    SpreadsheetApp.flush(); 

    return { success: true, url: fileUrl };
  } catch (e) { 
    console.error("Error upload foto penerimaan: " + e.toString());
    throw e.toString(); 
  }
}

// --- BAGIAN CRUD TUG3&4 ---

function hapusTug4TotalGS(noTug) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName("TUG3&4");
    const data = sheet.getDataRange().getValues();
    const cleanTarget = noTug.toString().replace(/^0+/, '');

    // Hapus dari bawah ke atas
    for (let i = data.length - 1; i >= 1; i--) {
      if (data[i][0].toString().replace(/^0+/, '') === cleanTarget) {
        sheet.deleteRow(i + 1);
      }
    }
    SpreadsheetApp.flush();
    
    return "✅ Semua baris data No: " + noTug + " Berhasil Dihapus";
  } catch (e) { throw "Gagal: " + e.toString(); }
}