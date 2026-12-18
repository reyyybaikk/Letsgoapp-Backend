/**
 * ============================================================
 * AUTO SYNCHRONIZATION TUG9 -> TUG10 RETURN
 * LETS GO APPLICATION - REVISED FULL VERSION
 * ============================================================
 *
 * GUNAKAN FILE INI SEBAGAI PENGGANTI SCRIPT SINKRONISASI LAMA.
 * File ini adalah SATU fungsi sinkronisasi otomatis, bukan
 * backend terpisah untuk TUG9 dan TUG10.
 *
 * SUMBER       : Sheet TUG9
 * MASTER       : Sheet Database Barang (Jenis, No Item)
 * TARGET       : Sheet TUG10
 * FILTER       : Jenis = "Alat Kerja/APD" (kategori gabungan)
 * MAPPING      : _MAP_TUG9_TUG10_RETURN
 *
 * PERILAKU:
 * 1. Satu NoTUG9 dipetakan ke satu NoTUG10.
 * 2. Nomor otomatis melihat nomor terbesar di TUG10 DAN mapping.
 * 3. Item baru dibuat dengan Jumlah = 0.
 * 4. Data sumber TUG10 mengikuti revisi TUG9.
 * 5. Jumlah aktual, kondisi, foto, TTD, PDF, dan status validasi
 *    pada item yang masih ada tidak ditimpa.
 * 6. Item yang dihapus/diganti dari TUG9:
 *    - dihapus fisik jika belum ada aktivitas validasi;
 *    - dipertahankan sebagai audit bila sudah ada aktivitas,
 *      dengan Status Proses = "Dibatalkan - Revisi TUG9".
 * 7. Item batal tidak dipakai lagi saat item yang sama ditambahkan
 *    kembali. Sistem membuat baris aktif baru.
 * 8. Jika semua item Alat Kerja/APD dihapus dari TUG9, baris
 *    TUG10 terkait tetap direkonsiliasi (tidak berhenti lebih awal).
 * 9. No Item yang sama boleh muncul beberapa kali dalam satu TUG9;
 *    setiap kemunculan dipertahankan sebagai baris detail terpisah.
 *
 * CATATAN:
 * Fungsi ini harus dipanggil setelah penyimpanan TUG9 berhasil,
 * misalnya dari processSavePemakaian(noTug9).
 * ============================================================
 */

function syncTUG9ToTUG10Return(noTug9, lockSudahDipegang) {
  const lock = LockService.getScriptLock();
  let lockDikuasaiFungsi = false;

  try {
    // Fungsi massal boleh memanggil fungsi ini dengan lockSudahDipegang=true.
    // Dengan begitu, fungsi ini tidak mencoba mengambil ScriptLock yang sama
    // untuk kedua kalinya dan tidak menunggu dirinya sendiri.
    if (lockSudahDipegang !== true) {
      lock.waitLock(30000);
      lockDikuasaiFungsi = true;
    }

    if (noTug9 === undefined || noTug9 === null ||
        String(noTug9).trim() === "") {
      throw new Error("Nomor TUG9 tidak boleh kosong.");
    }

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sh9 = ss.getSheetByName("TUG9");
    const sh10 = ss.getSheetByName("TUG10");
    const shDB = ss.getSheetByName("Database Barang");

    if (!sh9) throw new Error("Sheet TUG9 tidak ditemukan.");
    if (!sh10) throw new Error("Sheet TUG10 tidak ditemukan.");
    if (!shDB) throw new Error("Sheet Database Barang tidak ditemukan.");

    SpreadsheetApp.flush();

    // ----------------------------------------------------------
    // HELPER
    // ----------------------------------------------------------
    function norm(value) {
      return String(value === undefined || value === null ? "" : value)
        .trim()
        .toLowerCase()
        .replace(/\s+/g, " ");
    }

    function normNo(value) {
      const valueText = String(value === undefined || value === null ? "" : value).trim();
      return valueText ? (valueText.replace(/^0+/, "") || "0") : "";
    }

    function headerIndex(headers, name) {
      return headers.findIndex(function(h) {
        return norm(h) === norm(name);
      });
    }

    function validateHeaders(headers, required, sheetName) {
      const missing = required.filter(function(name) {
        return headerIndex(headers, name) < 0;
      });
      if (missing.length) {
        throw new Error(
          "Header berikut tidak ditemukan di sheet " + sheetName +
          ": " + missing.join(", ")
        );
      }
    }

    function getNumberSuffix(value) {
      const match = String(value === undefined || value === null ? "" : value)
        .trim().match(/(\d+)$/);
      return match ? (parseInt(match[1], 10) || 0) : 0;
    }

    function isCanceled(row, ix) {
      const status = ix["Status Proses"] >= 0
        ? norm(row[ix["Status Proses"]])
        : "";
      return status.indexOf("dibatalkan - revisi tug9") === 0;
    }

    function hasValidatorActivity(row, ix) {
      // Jumlah nol adalah nilai awal otomatis, bukan bukti validasi.
      const qty = ix["Jumlah"] >= 0 ? row[ix["Jumlah"]] : "";
      const qtyText = String(qty === null || qty === undefined ? "" : qty).trim();
      const qtyNumber = Number(qtyText.replace(",", "."));
      const qtyTerisiNonNol = qtyText !== "" &&
        (!Number.isFinite(qtyNumber) || qtyNumber !== 0);

      const buktiFields = [
        "Kondisi",
        "Foto Barang",
        "TTD Pemeriksa",
        "TTD Kepala Gudang",
        "TTD Approval",
        "URL PDF TUG-10"
      ];

      const adaBukti = buktiFields.some(function(name) {
        return ix[name] >= 0 &&
          String(row[ix[name]] === undefined || row[ix[name]] === null ? "" : row[ix[name]]).trim() !== "";
      });

      const statusProses = ix["Status Proses"] >= 0
        ? norm(row[ix["Status Proses"]])
        : "";
      const statusWa = ix["Status Wa"] >= 0
        ? norm(row[ix["Status Wa"]])
        : "";

      // "Waiting" adalah status awal sistem.
      // Status selain kosong/Waiting menandakan sudah ada proses lain.
      const prosesBerubah = statusProses !== "" && statusProses !== "waiting";
      const waBerubah = statusWa !== "" && statusWa !== "pending";

      return qtyTerisiNonNol || adaBukti || prosesBerubah || waBerubah;
    }

    function eligibleReturn(jenis) {
      const category = norm(jenis);
      return category === "alat kerja/apd";
    }

    // ----------------------------------------------------------
    // 1. BACA TUG9
    // ----------------------------------------------------------
    const data9 = sh9.getDataRange().getValues();
    if (!data9.length || !data9[0].length) {
      throw new Error("Header TUG9 belum tersedia.");
    }

    const header9 = data9[0].map(function(h) { return String(h).trim(); });
    const required9 = [
      "NoTUG9", "Tanggal Pemakaian", "Dari Gudang", "Dikeluarkan Ke",
      "Pekerjaan", "Fungsi", "Diserahkan oleh", "Nama Barang",
      "No Item", "Satuan", "Jumlah"
    ];
    validateHeaders(header9, required9, "TUG9");

    const ix9 = {};
    required9.forEach(function(name) {
      ix9[name] = headerIndex(header9, name);
    });

    const targetNoTUG9 = String(noTug9).trim();
    const targetNoTUG9Key = normNo(targetNoTUG9);
    const sourceRows = data9.filter(function(row, index) {
      return index > 0 && normNo(row[ix9["NoTUG9"]]) === targetNoTUG9Key;
    });

    // sourceRows boleh kosong. Jika mapping sudah ada, kondisi ini berarti
    // seluruh detail TUG9 dihapus dan detail TUG10 harus direkonsiliasi.

    // ----------------------------------------------------------
    // 2. MASTER KATEGORI BARANG
    // ----------------------------------------------------------
    const dataDB = shDB.getDataRange().getValues();
    if (dataDB.length < 2) {
      throw new Error("Database Barang belum memiliki data master.");
    }

    const headerDB = dataDB[0].map(function(h) { return String(h).trim(); });
    const ixJenisDB = headerIndex(headerDB, "Jenis");
    const ixNoItemDB = headerIndex(headerDB, "No Item");

    if (ixJenisDB < 0 || ixNoItemDB < 0) {
      throw new Error("Header Jenis atau No Item tidak ditemukan di Database Barang.");
    }

    const mapJenis = new Map();
    for (let i = 1; i < dataDB.length; i++) {
      const noItem = dataDB[i][ixNoItemDB];
      if (!noItem) continue;
      mapJenis.set(norm(noItem), String(dataDB[i][ixJenisDB] || "").trim());
    }

    const itemReturn = [];
    const unknownItems = [];

    sourceRows.forEach(function(row) {
      const noItem = row[ix9["No Item"]];
      if (!noItem) return;

      const itemKey = norm(noItem);

      if (!mapJenis.has(itemKey)) {
        unknownItems.push(String(noItem));
        return;
      }

      const jenis = mapJenis.get(itemKey);
      if (!eligibleReturn(jenis)) return;

      itemReturn.push({
        gudang: row[ix9["Dari Gudang"]],
        tanggal: row[ix9["Tanggal Pemakaian"]],
        unit: row[ix9["Dikeluarkan Ke"]],
        fungsi: row[ix9["Fungsi"]],
        pekerjaan: row[ix9["Pekerjaan"]],
        diperiksa: row[ix9["Diserahkan oleh"]],
        nama: row[ix9["Nama Barang"]],
        noItem: noItem,
        satuan: row[ix9["Satuan"]],
        jenis: jenis
      });
    });

    // Jangan lanjut menghapus data TUG10 bila ada No Item yang
    // tidak dikenali master. Ini mencegah penghapusan salah akibat
    // master Database Barang belum lengkap/tidak sinkron.
    if (unknownItems.length) {
      throw new Error(
        "No Item berikut pada TUG9 tidak ditemukan di Database Barang: " +
        unknownItems.join(", ") +
        ". Perbaiki master terlebih dahulu; TUG10 belum diubah."
      );
    }

    // ----------------------------------------------------------
    // 3. BACA HEADER TUG10
    // ----------------------------------------------------------
    const data10 = sh10.getDataRange().getValues();
    if (!data10.length || !data10[0].length) {
      throw new Error("Header TUG10 belum tersedia.");
    }

    const header10 = data10[0].map(function(h) { return String(h).trim(); });
    const required10 = [
      "NoTUG10", "Diterima Gudang", "Tanggal Return", "Unit", "Fungsi",
      "Pekerjaan", "Diperiksa oleh", "Nama Barang", "No Item", "Satuan",
      "Jumlah", "Kondisi", "Mengetahui", "Jabatan", "Foto Barang",
      "TTD Pemeriksa", "TTD Kepala Gudang", "TTD Approval",
      "URL PDF TUG-10", "Status Proses", "Status Wa"
    ];
    validateHeaders(header10, required10, "TUG10");

    const ix10 = {};
    required10.forEach(function(name) {
      ix10[name] = headerIndex(header10, name);
    });

    // ----------------------------------------------------------
    // 4. SIAPKAN / BACA MAPPING
    // ----------------------------------------------------------
    const mapSheetName = "_MAP_TUG9_TUG10_RETURN";
    let shMap = ss.getSheetByName(mapSheetName);

    if (!shMap) {
      shMap = ss.insertSheet(mapSheetName);
      shMap.getRange(1, 1, 1, 2).setValues([["NoTUG9", "NoTUG10"]]);
      shMap.getRange("A:B").setNumberFormat("@");
      try { shMap.hideSheet(); } catch (hideErr) {
        console.warn("Tab mapping tidak dapat disembunyikan: " + hideErr.message);
      }
    }

    if (shMap.getLastRow() === 0) {
      shMap.getRange(1, 1, 1, 2).setValues([["NoTUG9", "NoTUG10"]]);
    }

    const dataMap = shMap.getDataRange().getValues();
    const mapHeaders = dataMap[0].map(function(h) { return norm(h); });
    if (mapHeaders[0] !== "notug9" || mapHeaders[1] !== "notug10") {
      throw new Error(
        "Header tab " + mapSheetName + " harus NoTUG9 dan NoTUG10."
      );
    }

    let mappingRow = -1;
    let nomorTUG10 = "";

    for (let i = 1; i < dataMap.length; i++) {
      if (normNo(dataMap[i][0]) === targetNoTUG9Key) {
        mappingRow = i + 1;
        nomorTUG10 = String(dataMap[i][1] || "").trim();
        break;
      }
    }

    // ----------------------------------------------------------
    // 5. TENTUKAN NOMOR TUG10
    // Nomor mapping yang sudah ada tetap dicadangkan, meskipun
    // baris detail TUG10-nya pernah dihapus secara manual.
    // ----------------------------------------------------------
    if (!nomorTUG10 && itemReturn.length > 0) {
      let maxNumber = 0;

      for (let i = 1; i < data10.length; i++) {
        maxNumber = Math.max(maxNumber, getNumberSuffix(data10[i][ix10["NoTUG10"]]));
      }
      for (let i = 1; i < dataMap.length; i++) {
        maxNumber = Math.max(maxNumber, getNumberSuffix(dataMap[i][1]));
      }

      nomorTUG10 = String(maxNumber + 1).padStart(3, "0");
    }

    // Belum pernah punya mapping dan tidak ada item kategori wajib:
    // tidak perlu membuat transaksi TUG10 baru.
    if (!nomorTUG10 && itemReturn.length === 0) {
      return {
        success: true,
        skipped: true,
        noTug9: targetNoTUG9,
        jumlahItem: 0,
        msg: "Tidak ada item Alat Kerja/APD pada TUG9 " +
          targetNoTUG9 + ". Tidak dibuat TUG10 otomatis."
      };
    }

    // ----------------------------------------------------------
    // 6. CARI DETAIL TUG10 AKTIF UNTUK NOMOR MAPPING INI
    // Baris yang sudah dibatalkan tidak pernah diaktifkan kembali.
    // ----------------------------------------------------------
    const existingRows = [];
    if (nomorTUG10) {
      for (let i = 1; i < data10.length; i++) {
        const row = data10[i];
        if (normNo(row[ix10["NoTUG10"]]) !== normNo(nomorTUG10)) continue;
        if (isCanceled(row, ix10)) continue;

        existingRows.push({
          rowNumber: i + 1,
          values: row.slice()
        });
      }
    }

    const oldItemsByNo = new Map();
    existingRows.forEach(function(entry) {
      const key = norm(entry.values[ix10["No Item"]]);
      if (!oldItemsByNo.has(key)) oldItemsByNo.set(key, []);
      oldItemsByNo.get(key).push(entry);
    });

    // ----------------------------------------------------------
    // 7. CARI MANAGER / JABATAN
    // ----------------------------------------------------------
    let manager = "";
    let jabatan = "";
    const shManager = ss.getSheetByName("Database Manager");

    if (shManager && itemReturn.length > 0) {
      const dataManager = shManager.getDataRange().getValues();
      const gudangKey = norm(itemReturn[0].gudang);
      const pekerjaanKey = norm(itemReturn[0].pekerjaan);

      for (let i = 1; i < dataManager.length; i++) {
        if (norm(dataManager[i][0]) === gudangKey &&
            norm(dataManager[i][1]) === pekerjaanKey) {
          manager = dataManager[i][2] || "";
          jabatan = dataManager[i][3] || "";
          break;
        }
      }
    }

    // ----------------------------------------------------------
    // 8. SUSUN UPDATE, BARIS BARU, DAN BARIS YANG SUDAH DIHAPUS
    // ----------------------------------------------------------
    const updates = [];
    const newRows = [];
    const deleteRowNumbers = [];
    const canceledRows = [];

    itemReturn.forEach(function(item) {
      const key = norm(item.noItem);
      // Bila No Item muncul berulang, ambil detail TUG10 lama satu per satu
      // sesuai urutan. Kemunculan tambahan dibuat sebagai baris baru.
      const oldQueue = oldItemsByNo.get(key);
      const oldEntry = oldQueue && oldQueue.length ? oldQueue.shift() : null;

      const row = oldEntry
        ? oldEntry.values.slice()
        : new Array(header10.length).fill("");

      function put(name, value) {
        row[ix10[name]] = value;
      }

      // Kolom sumber selalu mengikuti TUG9.
      put("NoTUG10", nomorTUG10);
      put("Diterima Gudang", item.gudang);
      put("Tanggal Return", item.tanggal);
      put("Unit", item.unit);
      put("Fungsi", item.fungsi);
      put("Pekerjaan", item.pekerjaan);
      put("Diperiksa oleh", item.diperiksa);
      put("Nama Barang", item.nama);
      put("No Item", item.noItem);
      put("Satuan", item.satuan);

      if (!oldEntry) {
        // Nilai awal validasi untuk item baru.
        put("Jumlah", 0);
        put("Kondisi", "");
        put("Mengetahui", manager);
        put("Jabatan", jabatan);
        put("Foto Barang", "");
        put("TTD Pemeriksa", "");
        put("TTD Kepala Gudang", "");
        put("TTD Approval", "");
        put("URL PDF TUG-10", "");
        put("Status Proses", "Waiting");
        put("Status Wa", "Pending");
        newRows.push(row);
      } else {
        // Jangan menimpa nilai validator.
        if (!row[ix10["Mengetahui"]]) put("Mengetahui", manager);
        if (!row[ix10["Jabatan"]]) put("Jabatan", jabatan);

        updates.push({
          rowNumber: oldEntry.rowNumber,
          values: row
        });
      }
    });

    // Sisa item lama yang sudah tidak ada di TUG9 atau tidak lagi
    // termasuk Alat Kerja/APD harus dikeluarkan dari daftar aktif.
    oldItemsByNo.forEach(function(queue) {
      queue.forEach(function(entry) {
        if (hasValidatorActivity(entry.values, ix10)) {
          const canceled = entry.values.slice();
          canceled[ix10["Status Proses"]] = "Dibatalkan - Revisi TUG9";
          canceledRows.push({
            rowNumber: entry.rowNumber,
            values: canceled
          });
        } else {
          deleteRowNumbers.push(entry.rowNumber);
        }
      });
    });

    // ----------------------------------------------------------
    // 9. SIMPAN PERUBAHAN BARIS YANG SUDAH ADA
    // ----------------------------------------------------------
    updates.concat(canceledRows).forEach(function(entry) {
      sh10.getRange(entry.rowNumber, 1, 1, header10.length)
        .setValues([entry.values]);
    });

    // Hapus fisik dari bawah ke atas agar nomor baris tidak bergeser
    // sebelum seluruh penghapusan selesai.
    deleteRowNumbers.sort(function(a, b) { return b - a; });
    deleteRowNumbers.forEach(function(rowNumber) {
      sh10.deleteRow(rowNumber);
    });

    // Tambahkan item baru setelah penghapusan selesai.
    if (newRows.length > 0) {
      const startRow = sh10.getLastRow() + 1;
      sh10.getRange(startRow, 1, newRows.length, header10.length)
        .setValues(newRows);
      sh10.getRange(startRow, ix10["NoTUG10"] + 1, newRows.length, 1)
        .setNumberFormat("@");
    }

    // ----------------------------------------------------------
    // 10. SIMPAN / PERBARUI MAPPING
    // Jika sebelumnya sudah ada mapping, nomor TUG10 tetap sama.
    // ----------------------------------------------------------
    if (mappingRow > 0) {
      shMap.getRange(mappingRow, 1, 1, 2)
        .setValues([[targetNoTUG9, nomorTUG10]]);
    } else if (itemReturn.length > 0) {
      const newMapRow = shMap.getLastRow() + 1;
      shMap.getRange(newMapRow, 1, 1, 2)
        .setValues([[targetNoTUG9, nomorTUG10]]);
      shMap.getRange(newMapRow, 1, 1, 2).setNumberFormat("@");
    }

    SpreadsheetApp.flush();

    return {
      success: true,
      noTug9: targetNoTUG9,
      noTug10: nomorTUG10,
      jumlahItemKategori: itemReturn.length,
      itemBaru: newRows.length,
      itemDiperbarui: updates.length,
      itemDibatalkan: canceledRows.length,
      itemDihapus: deleteRowNumbers.length,
      msg:
        "Sinkronisasi TUG9 ke TUG10 berhasil. NoTUG10: " + nomorTUG10 +
        ". Item baru: " + newRows.length +
        ". Item diperbarui: " + updates.length +
        ". Riwayat dibatalkan: " + canceledRows.length +
        ". Dihapus (belum divalidasi): " + deleteRowNumbers.length + "."
    };

  } catch (error) {
    console.error("ERROR syncTUG9ToTUG10Return: " + (error.stack || error.message));
    return {
      success: false,
      noTug9: noTug9 || "",
      msg: error.message || String(error)
    };
  } finally {
    if (lockDikuasaiFungsi && lock.hasLock()) {
      lock.releaseLock();
    }
  }
}


/**
 * ============================================================
 * SINKRONISASI MASSAL SELURUH TUG9 KE TUG10
 * ============================================================
 * Jalankan fungsi ini dari Apps Script untuk memproses seluruh
 * nomor transaksi unik pada sheet TUG9 secara berurutan.
 *
 * Transaksi TUG10 manual tetap dipertahankan selama nomor TUG10-nya
 * tidak salah dipetakan pada tab _MAP_TUG9_TUG10_RETURN.
 * Nomor otomatis baru selalu dibuat di atas nomor terbesar yang
 * ditemukan pada TUG10 dan tab mapping.
 *
 * Fungsi sinkronisasi per transaksi tetap tersedia:
 *   syncTUG9ToTUG10Return(noTug9)
 * ============================================================
 */
function syncSemuaTUG9KeTUG10Return() {
  const lock = LockService.getScriptLock();
  let lockAcquired = false;

  try {
    // Satu lock untuk seluruh proses import awal. Fungsi ini TIDAK
    // memanggil syncTUG9ToTUG10Return() berulang kali.
    lock.waitLock(30000);
    lockAcquired = true;

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sh9 = ss.getSheetByName("TUG9");
    const sh10 = ss.getSheetByName("TUG10");
    const shDB = ss.getSheetByName("Database Barang");

    if (!sh9) throw new Error("Sheet TUG9 tidak ditemukan.");
    if (!sh10) throw new Error("Sheet TUG10 tidak ditemukan.");
    if (!shDB) throw new Error("Sheet Database Barang tidak ditemukan.");

    // ------------------------------------------------------------
    // 1. BACA SETIAP MASTER HANYA SEKALI
    // ------------------------------------------------------------
    const data9 = sh9.getDataRange().getValues();
    const data10 = sh10.getDataRange().getValues();
    const dataDB = shDB.getDataRange().getValues();

    if (!data9.length || !data9[0].length) {
      throw new Error("Header TUG9 belum tersedia.");
    }
    if (!data10.length || !data10[0].length) {
      throw new Error("Header TUG10 belum tersedia.");
    }
    if (dataDB.length < 2 || !dataDB[0].length) {
      throw new Error("Database Barang belum memiliki data master.");
    }

    function norm(value) {
      return String(value === undefined || value === null ? "" : value)
        .trim().toLowerCase().replace(/\s+/g, " ");
    }

    function normNo(value) {
      const s = String(value === undefined || value === null ? "" : value).trim();
      return s ? (s.replace(/^0+/, "") || "0") : "";
    }

    function idx(headers, name) {
      return headers.findIndex(function (h) { return norm(h) === norm(name); });
    }

    function requireHeaders(headers, names, sheetName) {
      const missing = names.filter(function (name) { return idx(headers, name) < 0; });
      if (missing.length) {
        throw new Error("Header tidak ditemukan di " + sheetName + ": " + missing.join(", "));
      }
    }

    function numberSuffix(value) {
      const m = String(value === undefined || value === null ? "" : value)
        .trim().match(/(\d+)$/);
      return m ? (parseInt(m[1], 10) || 0) : 0;
    }

    function isEligibleType(jenis) {
      const k = norm(jenis);
      // Master Database Barang menggunakan satu kategori gabungan.
      // Hanya nilai persis "Alat Kerja/APD" yang dimasukkan.
      return k === "alat kerja/apd";
    }

    const header9 = data9[0].map(function (h) { return String(h).trim(); });
    const header10 = data10[0].map(function (h) { return String(h).trim(); });
    const headerDB = dataDB[0].map(function (h) { return String(h).trim(); });

    const required9 = [
      "NoTUG9", "Tanggal Pemakaian", "Dari Gudang", "Dikeluarkan Ke",
      "Pekerjaan", "Fungsi", "Diserahkan oleh", "Nama Barang",
      "No Item", "Satuan", "Jumlah"
    ];
    const required10 = [
      "NoTUG10", "Diterima Gudang", "Tanggal Return", "Unit", "Fungsi",
      "Pekerjaan", "Diperiksa oleh", "Nama Barang", "No Item", "Satuan",
      "Jumlah", "Kondisi", "Mengetahui", "Jabatan", "Foto Barang",
      "TTD Pemeriksa", "TTD Kepala Gudang", "TTD Approval",
      "URL PDF TUG-10", "Status Proses", "Status Wa"
    ];

    requireHeaders(header9, required9, "TUG9");
    requireHeaders(header10, required10, "TUG10");

    const ix9 = {};
    const ix10 = {};
    required9.forEach(function (name) { ix9[name] = idx(header9, name); });
    required10.forEach(function (name) { ix10[name] = idx(header10, name); });

    const ixDbNoItem = idx(headerDB, "No Item");
    const ixDbJenis = idx(headerDB, "Jenis");
    if (ixDbNoItem < 0 || ixDbJenis < 0) {
      throw new Error('Kolom "No Item" dan/atau "Jenis" tidak ditemukan di Database Barang.');
    }

    // Buat lookup No Item -> Jenis satu kali.
    const jenisByNoItem = new Map();
    for (let r = 1; r < dataDB.length; r++) {
      const noItem = dataDB[r][ixDbNoItem];
      if (!noItem) continue;
      jenisByNoItem.set(norm(noItem), String(dataDB[r][ixDbJenis] || "").trim());
    }

    // ------------------------------------------------------------
    // 2. KELOMPOKKAN SEMUA ITEM TUG9 SEKALI SAJA
    // ------------------------------------------------------------
    const transactions = new Map();
    const unknownItems = [];

    for (let r = 1; r < data9.length; r++) {
      const row = data9[r];
      const rawNoTug9 = String(row[ix9["NoTUG9"]] || "").trim();
      const keyTug9 = normNo(rawNoTug9);
      if (!keyTug9) continue;

      if (!transactions.has(keyTug9)) {
        transactions.set(keyTug9, {
          noTug9: rawNoTug9,
          allRows: [],
          items: []
        });
      }

      const tx = transactions.get(keyTug9);
      tx.allRows.push(row);
      const noItem = row[ix9["No Item"]];
      if (!noItem) continue;

      const itemKey = norm(noItem);
      if (!jenisByNoItem.has(itemKey)) {
        unknownItems.push("TUG9 " + rawNoTug9 + " / No Item " + noItem);
        continue;
      }

      const jenis = jenisByNoItem.get(itemKey);
      if (!isEligibleType(jenis)) continue;

      tx.items.push({
        gudang: row[ix9["Dari Gudang"]],
        tanggal: row[ix9["Tanggal Pemakaian"]],
        unit: row[ix9["Dikeluarkan Ke"]],
        fungsi: row[ix9["Fungsi"]],
        pekerjaan: row[ix9["Pekerjaan"]],
        diperiksa: row[ix9["Diserahkan oleh"]],
        nama: row[ix9["Nama Barang"]],
        noItem: noItem,
        satuan: row[ix9["Satuan"]],
        jenis: jenis
      });
    }

    // No Item yang tidak ditemukan master tidak bisa dipastikan
    // kategorinya. Jangan masukkan sebagai barang return secara spekulatif.
    // No Item berulang tetap dipertahankan sebagai detail terpisah.
    // ------------------------------------------------------------
    // 3. SIAPKAN / BACA SHEET MAPPING
    // ------------------------------------------------------------
    const mapSheetName = "_MAP_TUG9_TUG10_RETURN";
    let shMap = ss.getSheetByName(mapSheetName);
    if (!shMap) {
      shMap = ss.insertSheet(mapSheetName);
      shMap.getRange(1, 1, 1, 2).setValues([["NoTUG9", "NoTUG10"]]);
      shMap.getRange("A:B").setNumberFormat("@");
    }
    if (shMap.getLastRow() === 0) {
      shMap.getRange(1, 1, 1, 2).setValues([["NoTUG9", "NoTUG10"]]);
      shMap.getRange("A:B").setNumberFormat("@");
    }
    try { shMap.hideSheet(); } catch (hideErr) {
      console.warn("Tab mapping tidak dapat disembunyikan: " + hideErr.message);
    }

    const dataMap = shMap.getDataRange().getValues();
    if (!dataMap.length || norm(dataMap[0][0]) !== "notug9" || norm(dataMap[0][1]) !== "notug10") {
      throw new Error('Header sheet mapping harus "NoTUG9" dan "NoTUG10".');
    }

    const mapRowByTug9 = new Map();
    let maxNoTug10 = 0;
    for (let r = 1; r < dataMap.length; r++) {
      const no9 = normNo(dataMap[r][0]);
      const no10 = String(dataMap[r][1] || "").trim();
      if (!no9) continue;
      if (mapRowByTug9.has(no9)) {
        throw new Error("Mapping NoTUG9 duplikat ditemukan: " + dataMap[r][0] + ". Periksa tab mapping sebelum melanjutkan.");
      }
      mapRowByTug9.set(no9, no10);
      maxNoTug10 = Math.max(maxNoTug10, numberSuffix(no10));
    }

    // Ambil nomor terbesar dari SEMUA TUG10, termasuk transaksi manual,
    // agar nomor otomatis baru tidak menabrak nomor input manual.
    for (let r = 1; r < data10.length; r++) {
      maxNoTug10 = Math.max(maxNoTug10, numberSuffix(data10[r][ix10["NoTUG10"]]));
    }

    // Hitung jumlah detail aktif per kombinasi NoTUG10 + No Item.
    // Set tidak digunakan karena No Item yang sama boleh memiliki beberapa baris.
    // Hitungan ini juga membuat eksekusi ulang tetap idempoten.
    const activeItemCountsByNoTug10 = new Map();
    for (let r = 1; r < data10.length; r++) {
      const row = data10[r];
      const no10 = normNo(row[ix10["NoTUG10"]]);
      const noItem = norm(row[ix10["No Item"]]);
      if (!no10 || !noItem) continue;
      const status = norm(row[ix10["Status Proses"]]);
      if (status.indexOf("dibatalkan - revisi tug9") === 0) continue;

      if (!activeItemCountsByNoTug10.has(no10)) {
        activeItemCountsByNoTug10.set(no10, new Map());
      }
      const itemCounts = activeItemCountsByNoTug10.get(no10);
      itemCounts.set(noItem, (itemCounts.get(noItem) || 0) + 1);
    }

    // ------------------------------------------------------------
    // 4. BACA DATABASE MANAGER SEKALI (OPSIONAL)
    // ------------------------------------------------------------
    const managerByKey = new Map();
    const shManager = ss.getSheetByName("Database Manager");
    if (shManager && shManager.getLastRow() > 1) {
      const managerData = shManager.getDataRange().getValues();
      for (let r = 1; r < managerData.length; r++) {
        const key = norm(managerData[r][0]) + "|" + norm(managerData[r][1]);
        if (!managerByKey.has(key)) {
          managerByKey.set(key, {
            manager: managerData[r][2] || "",
            jabatan: managerData[r][3] || ""
          });
        }
      }
    }

    // ------------------------------------------------------------
    // 5. SUSUN SEMUA BARIS TUG10 DAN MAPPING DI MEMORI
    // ------------------------------------------------------------
    const rowsToAppend = [];
    const mappingsToAppend = [];
    let transactionsWithEligibleItems = 0;
    let transactionsAlreadyMapped = 0;
    let rowsAlreadyPresent = 0;
    let transactionsWithoutEligibleItems = 0;

    transactions.forEach(function (tx, keyTug9) {
      if (!tx.items.length) {
        transactionsWithoutEligibleItems++;
        return;
      }

      transactionsWithEligibleItems++;
      let noTug10 = mapRowByTug9.get(keyTug9) || "";

      if (noTug10) {
        transactionsAlreadyMapped++;
      } else {
        maxNoTug10++;
        noTug10 = String(maxNoTug10).padStart(3, "0");
        // Mapping ditulis lebih dahulu. Jika proses berhenti sebelum detail
        // TUG10 selesai ditulis, run berikutnya akan memakai nomor yang sama.
        mappingsToAppend.push([tx.noTug9, noTug10]);
        mapRowByTug9.set(keyTug9, noTug10);
      }

      const noTug10Key = normNo(noTug10);
      if (!activeItemCountsByNoTug10.has(noTug10Key)) {
        activeItemCountsByNoTug10.set(noTug10Key, new Map());
      }
      const existingItemCounts = activeItemCountsByNoTug10.get(noTug10Key);
      const sourceOccurrenceByItem = new Map();

      const firstItem = tx.items[0];
      const managerKey = norm(firstItem.gudang) + "|" + norm(firstItem.pekerjaan);
      const managerInfo = managerByKey.get(managerKey) || { manager: "", jabatan: "" };

      tx.items.forEach(function (item) {
        const itemKey = norm(item.noItem);
        const occurrence = (sourceOccurrenceByItem.get(itemKey) || 0) + 1;
        sourceOccurrenceByItem.set(itemKey, occurrence);

        const existingCount = existingItemCounts.get(itemKey) || 0;
        if (occurrence <= existingCount) {
          rowsAlreadyPresent++;
          return;
        }

        const row = new Array(header10.length).fill("");
        function put(name, value) { row[ix10[name]] = value; }

        put("NoTUG10", noTug10);
        put("Diterima Gudang", item.gudang);
        put("Tanggal Return", item.tanggal);
        put("Unit", item.unit);
        put("Fungsi", item.fungsi);
        put("Pekerjaan", item.pekerjaan);
        put("Diperiksa oleh", item.diperiksa);
        put("Nama Barang", item.nama);
        put("No Item", item.noItem);
        put("Satuan", item.satuan);
        put("Jumlah", 0);
        put("Kondisi", "");
        put("Mengetahui", managerInfo.manager);
        put("Jabatan", managerInfo.jabatan);
        put("Foto Barang", "");
        put("TTD Pemeriksa", "");
        put("TTD Kepala Gudang", "");
        put("TTD Approval", "");
        put("URL PDF TUG-10", "");
        put("Status Proses", "Waiting");
        put("Status Wa", "Pending");

        rowsToAppend.push(row);
        // Perbarui hitungan agar kemunculan No Item berikutnya tetap terpisah.
        existingItemCounts.set(itemKey, occurrence);
      });
    });

    // ------------------------------------------------------------
    // 6. TULIS MAPPING DAN DETAIL TUG10 SECARA MASSAL
    // ------------------------------------------------------------
    // Mapping didahulukan supaya eksekusi ulang setelah timeout dapat
    // menemukan NoTUG10 yang sama dan hanya menambahkan detail yang belum ada.
    if (mappingsToAppend.length > 0) {
      const mapStartRow = shMap.getLastRow() + 1;
      shMap.getRange(mapStartRow, 1, mappingsToAppend.length, 2)
        .setValues(mappingsToAppend);
      shMap.getRange(mapStartRow, 1, mappingsToAppend.length, 2)
        .setNumberFormat("@");
    }

    if (rowsToAppend.length > 0) {
      const startRow10 = sh10.getLastRow() + 1;
      sh10.getRange(startRow10, 1, rowsToAppend.length, header10.length)
        .setValues(rowsToAppend);
      sh10.getRange(startRow10, ix10["NoTUG10"] + 1, rowsToAppend.length, 1)
        .setNumberFormat("@");
    }

    SpreadsheetApp.flush();

    const result = {
      success: true,
      complete: true,
      totalTransaksiTUG9: transactions.size,
      transaksiDenganAlatKerjaAPD: transactionsWithEligibleItems,
      transaksiTanpaAlatKerjaAPD: transactionsWithoutEligibleItems,
      mappingBaru: mappingsToAppend.length,
      transaksiSudahMemilikiMapping: transactionsAlreadyMapped,
      detailBaruMasukTUG10: rowsToAppend.length,
      detailSudahAdaTidakDigandakan: rowsAlreadyPresent,
      noItemTidakDitemukanDiDatabaseBarang: unknownItems.slice(0, 100),
      totalNoItemTidakDikenal: unknownItems.length,
      msg: "Import massal selesai. " +
        "Transaksi TUG9: " + transactions.size +
        ", transaksi kategori Alat Kerja/APD: " + transactionsWithEligibleItems +
        ", mapping baru: " + mappingsToAppend.length +
        ", detail baru TUG10: " + rowsToAppend.length +
        ", detail yang sudah ada: " + rowsAlreadyPresent +
        ", No Item tidak dikenal: " + unknownItems.length + "."
    };

    Logger.log(JSON.stringify(result));
    return result;

  } catch (error) {
    console.error("ERROR syncSemuaTUG9KeTUG10Return: " + (error.stack || error.message));
    return {
      success: false,
      complete: false,
      msg: error.message || String(error)
    };
  } finally {
    if (lockAcquired && lock.hasLock()) {
      SpreadsheetApp.flush();
      lock.releaseLock();
    }
  }
}

/**
 * Reset progres batch hanya jika ingin memulai sinkronisasi massal dari awal.
 * Tidak menghapus atau mengubah data TUG9 maupun TUG10.
 */
function resetProgressSyncTUG9TUG10() {
  PropertiesService.getScriptProperties()
    .deleteProperty("SYNC_TUG9_TUG10_BATCH_STATE_V2");
  Logger.log("Progres batch direset. Jalankan syncSemuaTUG9KeTUG10Return() untuk mulai dari awal.");
}

// GANTI fungsi hapusTUG10DanMappingByNoTUG9 lama di file sinkronisasi TUG9 -> TUG10
// dengan dua fungsi berikut. Jangan ubah file/backend TUG9.

/**
 * Menghapus seluruh detail TUG10 yang dipetakan dari satu NoTUG9,
 * menghapus baris mapping tersebut, lalu menyesuaikan nomor NoTUG9
 * pada mapping lain. Nomor NoTUG10 TIDAK diubah.
 *
 * Fungsi ini aman dipanggil dari hapusTug9TotalGS(noTug) yang sudah
 * memegang ScriptLock dengan parameter lockSudahDipegang=true.
 */
function hapusTUG10DanMappingByNoTUG9(noTug9, lockSudahDipegang) {
  const lock = LockService.getScriptLock();
  let lockDikuasai = false;

  try {
    if (lockSudahDipegang !== true) {
      lock.waitLock(30000);
      lockDikuasai = true;
    }

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sh10 = ss.getSheetByName("TUG10");
    const shMap = ss.getSheetByName("_MAP_TUG9_TUG10_RETURN");

    if (!sh10) throw new Error("Sheet TUG10 tidak ditemukan.");

    const targetRaw = String(noTug9 === undefined || noTug9 === null ? "" : noTug9).trim();
    const targetMatch = targetRaw.match(/^\d+$/);
    if (!targetMatch) {
      throw new Error("NoTUG9 harus berupa nomor angka, contoh 025.");
    }
    const targetNo = parseInt(targetRaw, 10);
    const targetKey = String(targetNo);

    // Jika tab mapping belum ada, tidak ada pasangan TUG10 yang aman dihapus.
    // Namun pada kondisi ini juga tidak ada mapping lain yang perlu digeser.
    if (!shMap || shMap.getLastRow() < 1) {
      return {
        success: true,
        skipped: true,
        msg: "Mapping belum tersedia; tidak ada detail TUG10 otomatis yang dapat diidentifikasi."
      };
    }

    const mapData = shMap.getDataRange().getValues();
    const mapHeaders = mapData[0].map(h => String(h).trim().toLowerCase());
    const ixNo9 = mapHeaders.indexOf("notug9");
    const ixNo10 = mapHeaders.indexOf("notug10");
    if (ixNo9 < 0 || ixNo10 < 0) {
      throw new Error('Header mapping harus berisi "NoTUG9" dan "NoTUG10".');
    }

    const normNo = value => {
      const valueText = String(value === undefined || value === null ? "" : value).trim();
      return valueText ? (valueText.replace(/^0+/, "") || "0") : "";
    };

    const mappingRows = [];
    for (let i = 1; i < mapData.length; i++) {
      if (normNo(mapData[i][ixNo9]) === targetKey) {
        mappingRows.push({
          row: i + 1,
          noTUG10: String(mapData[i][ixNo10] === undefined || mapData[i][ixNo10] === null ? "" : mapData[i][ixNo10]).trim()
        });
      }
    }

    let targetNoTUG10 = "";
    let detailTUG10Dihapus = 0;

    // Bila transaksi TUG9 tidak memiliki mapping (misalnya tidak mempunyai
    // item kategori Alat Kerja/APD), TUG10 tidak disentuh. Mapping transaksi
    // lain tetap harus disesuaikan setelah nomor TUG9 dirapatkan.
    if (mappingRows.length > 0) {
      const uniqueNo10 = [...new Set(mappingRows.map(x => normNo(x.noTUG10)))];
      if (uniqueNo10.length !== 1 || !uniqueNo10[0]) {
        throw new Error(
          "Mapping NoTUG9 " + targetRaw + " memiliki NoTUG10 ganda atau kosong."
        );
      }
      targetNoTUG10 = mappingRows[0].noTUG10;

      // Pastikan NoTUG10 yang akan dihapus tidak dipakai mapping lain.
      for (let i = 1; i < mapData.length; i++) {
        if (
          normNo(mapData[i][ixNo10]) === normNo(targetNoTUG10) &&
          normNo(mapData[i][ixNo9]) !== targetKey
        ) {
          throw new Error(
            "NoTUG10 " + targetNoTUG10 +
            " juga terhubung dengan NoTUG9 lain. Penghapusan dibatalkan."
          );
        }
      }

      if (sh10.getLastRow() < 1) {
        throw new Error("Sheet TUG10 belum memiliki header.");
      }
      const data10 = sh10.getDataRange().getValues();
      const header10 = data10[0].map(h => String(h).trim());
      const ixNoTUG10 = header10.indexOf("NoTUG10");
      if (ixNoTUG10 < 0) {
        throw new Error('Kolom "NoTUG10" tidak ditemukan di TUG10.');
      }

      const rowsToDelete = [];
      for (let i = 1; i < data10.length; i++) {
        if (normNo(data10[i][ixNoTUG10]) === normNo(targetNoTUG10)) {
          rowsToDelete.push(i + 1);
        }
      }

      // Hapus dari bawah ke atas agar nomor baris tidak bergeser.
      rowsToDelete.sort((a, b) => b - a).forEach(rowNumber => {
        sh10.deleteRow(rowNumber);
      });
      detailTUG10Dihapus = rowsToDelete.length;

      // Hapus mapping milik transaksi yang dihapus.
      mappingRows.map(x => x.row).sort((a, b) => b - a).forEach(rowNumber => {
        shMap.deleteRow(rowNumber);
      });
      SpreadsheetApp.flush();
    }

    // Penyesuaian tetap dijalankan walaupun NoTUG9 yang dihapus tidak
    // mempunyai mapping TUG10.
    const hasilPenyesuaian = sesuaikanMappingTUG9SetelahHapus(targetRaw, true);
    if (!hasilPenyesuaian.success) {
      throw new Error("Detail TUG10/mapping target sudah diproses, tetapi penyesuaian mapping gagal: " + hasilPenyesuaian.msg);
    }

    return {
      success: true,
      skipped: mappingRows.length === 0,
      noTUG9Dihapus: targetRaw,
      noTUG10Dihapus: targetNoTUG10,
      detailTUG10Dihapus: detailTUG10Dihapus,
      mappingDihapus: mappingRows.length,
      mappingNoTUG9Disesuaikan: hasilPenyesuaian.jumlahDiubah,
      msg: mappingRows.length > 0
        ? "Detail TUG10 nomor " + targetNoTUG10 + " dan mapping NoTUG9 " + targetRaw +
          " berhasil dihapus. " + hasilPenyesuaian.jumlahDiubah +
          " nomor NoTUG9 pada mapping lain disesuaikan. NoTUG10 lainnya tetap."
        : "NoTUG9 " + targetRaw + " tidak memiliki mapping TUG10. " +
          hasilPenyesuaian.jumlahDiubah + " nomor NoTUG9 pada mapping lain disesuaikan."
    };

  } catch (error) {
    console.error("Gagal hapus TUG10 dan sesuaikan mapping: " + (error.stack || error.message));
    return {
      success: false,
      msg: error.message || String(error)
    };
  } finally {
    if (lockDikuasai && lock.hasLock()) {
      lock.releaseLock();
    }
  }
}

/**
 * Menyesuaikan kolom NoTUG9 pada mapping setelah satu transaksi TUG9 dihapus
 * dan nomor TUG9 yang tersisa dirapatkan.
 *
 * HANYA kolom NoTUG9 yang diubah. Kolom NoTUG10 tidak pernah disentuh.
 * Pemanggilan dari fungsi penghapusan di atas menggunakan lockSudahDipegang=true.
 */
function sesuaikanMappingTUG9SetelahHapus(noTug9Dihapus, lockSudahDipegang) {
  const lock = LockService.getScriptLock();
  let lockDikuasai = false;

  try {
    if (lockSudahDipegang !== true) {
      lock.waitLock(30000);
      lockDikuasai = true;
    }

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const shMap = ss.getSheetByName("_MAP_TUG9_TUG10_RETURN");
    if (!shMap || shMap.getLastRow() < 2) {
      return { success: true, jumlahDiubah: 0, msg: "Tidak ada mapping yang perlu disesuaikan." };
    }

    const targetRaw = String(noTug9Dihapus === undefined || noTug9Dihapus === null ? "" : noTug9Dihapus).trim();
    if (!/^\d+$/.test(targetRaw)) {
      throw new Error("NoTUG9 yang dihapus harus berupa nomor angka.");
    }
    const targetNo = parseInt(targetRaw, 10);

    const data = shMap.getDataRange().getValues();
    const headers = data[0].map(h => String(h).trim().toLowerCase());
    const ixNo9 = headers.indexOf("notug9");
    const ixNo10 = headers.indexOf("notug10");
    if (ixNo9 < 0 || ixNo10 < 0) {
      throw new Error('Header mapping harus berisi "NoTUG9" dan "NoTUG10".');
    }

    const perubahan = [];
    for (let i = 1; i < data.length; i++) {
      const rawNo9 = String(data[i][ixNo9] === undefined || data[i][ixNo9] === null ? "" : data[i][ixNo9]).trim();
      if (!rawNo9) continue;
      if (!/^\d+$/.test(rawNo9)) {
        throw new Error("Nilai NoTUG9 pada mapping baris " + (i + 1) + " bukan angka valid: " + rawNo9);
      }

      const oldNo = parseInt(rawNo9, 10);
      if (oldNo > targetNo) {
        const lebarNomor = Math.max(3, rawNo9.length);
        const newNo9 = String(oldNo - 1).padStart(lebarNomor, "0");
        perubahan.push({ row: i + 1, value: newNo9 });
      }
    }

    // Hanya tulis kolom NoTUG9; kolom NoTUG10 dipertahankan apa adanya.
    perubahan.forEach(item => {
      const cell = shMap.getRange(item.row, ixNo9 + 1);
      cell.setNumberFormat("@");
      cell.setValue(item.value);
    });

    SpreadsheetApp.flush();
    return {
      success: true,
      jumlahDiubah: perubahan.length,
      noTUG9Acuan: targetRaw,
      msg: perubahan.length + " nilai NoTUG9 berhasil disesuaikan."
    };

  } catch (error) {
    console.error("Gagal menyesuaikan mapping TUG9: " + (error.stack || error.message));
    return { success: false, jumlahDiubah: 0, msg: error.message || String(error) };
  } finally {
    if (lockDikuasai && lock.hasLock()) {
      lock.releaseLock();
    }
  }
}
