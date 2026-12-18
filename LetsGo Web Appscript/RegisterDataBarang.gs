function autoRegisterBarangBaru() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  // Membaca nilai berdasarkan NAMA HEADER, bukan posisi kolom sumber KR/SPK.
  const normalizeHeader = (value) => String(value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  const buildHeaderMap = (headers, sheetName) => {
    const map = {};
    headers.forEach((header, index) => {
      const key = normalizeHeader(header);
      if (key) map[key] = index;
    });
    return {
      getIndex(name) {
        const key = normalizeHeader(name);
        if (!Object.prototype.hasOwnProperty.call(map, key)) {
          throw new Error(`Header '${name}' tidak ditemukan pada sheet '${sheetName}'.`);
        }
        return map[key];
      }
    };
  };
  const cleanHarga = (val) => {
    if (val === null || val === undefined || val === "") return 0;
    if (typeof val === "number") return val;
    const numericStr = val.toString().replace(/[^0-9]/g, "");
    const parsed = parseFloat(numericStr);
    return isNaN(parsed) ? 0 : parsed;
  };

  // 1. Load Database Barang. Mapping Database Barang tetap seperti kode asli.
  const sheetBarang = ss.getSheetByName("Database Barang");
  if (!sheetBarang) {
    SpreadsheetApp.getUi().alert("Error: Sheet 'Database Barang' tidak ditemukan!");
    return;
  }

  const dataBarang = sheetBarang.getDataRange().getValues();
  const existingNoItems = new Set(
    dataBarang.slice(1).map(r => r[1] ? r[1].toString().trim().toUpperCase() : "")
  );

  // 2. Baca material Database KR dan Database SPK menggunakan nama header.
  const materialToCheck = [];
  const readMaterials = (sheetName) => {
    const sheet = ss.getSheetByName(sheetName);
    if (!sheet) return;

    const data = sheet.getDataRange().getValues();
    if (!data || data.length < 2) return;

    const headerMap = buildHeaderMap(data[0], sheetName);
    const colKode = headerMap.getIndex("Kode Material");
    const colNama = headerMap.getIndex("Nama Material");
    const colSatuan = headerMap.getIndex("Satuan");
    const colHarga = headerMap.getIndex("Harga Satuan");

    data.slice(1).forEach(row => {
      const kodeValue = row[colKode];
      if (kodeValue) {
        materialToCheck.push({
          kode: kodeValue.toString().trim(),
          nama: row[colNama] ? row[colNama].toString().trim() : "",
          satuan: row[colSatuan] ? row[colSatuan].toString().trim() : "",
          harga: cleanHarga(row[colHarga])
        });
      }
    });
  };

  readMaterials("Database KR");
  readMaterials("Database SPK");

  // 3. Filter material yang belum terdaftar dan hilangkan duplikat.
  const newItemsMap = new Map();
  materialToCheck.forEach(item => {
    const kodeUpper = item.kode.toUpperCase();
    if (kodeUpper && !existingNoItems.has(kodeUpper) && !newItemsMap.has(kodeUpper)) {
      newItemsMap.set(kodeUpper, item);
    }
  });

  if (newItemsMap.size === 0) {
    Logger.log("Semua material sudah terdaftar. Tidak ada item baru.");
    return;
  }

  // 4. Siapkan baris data baru dengan Auto-Kategori.
  const rowsToAppend = [];
  newItemsMap.forEach(item => {
    let satuanNormal = item.satuan;
    if (!satuanNormal || satuanNormal === "-" || satuanNormal.trim() === "") {
      satuanNormal = "pcs";
    }

    const kode = item.kode.toUpperCase();
    let jenisOtomatis = "BELUM DIKATEGORIKAN";

    if (kode.includes("-03-")) {
      jenisOtomatis = "Spare Parts Pembangkit";
    } else if (kode.startsWith("AKS-T-")) {
      jenisOtomatis = "Alat Kerja/APD";
    } else if (kode.startsWith("MTS-T-") && (kode.includes("-K3-") || item.nama.toUpperCase().includes("APD"))) {
      jenisOtomatis = "Alat Kerja/APD";
    } else if (kode.startsWith("MTS-T-") && (kode.includes("-10-") || kode.includes("-17-") || kode.includes("-02-"))) {
      jenisOtomatis = "Material Distribusi";
    }

    rowsToAppend.push([jenisOtomatis, item.kode, item.nama, satuanNormal, item.harga]);
  });

  // 5. Tulis data ke Database Barang.
  if (rowsToAppend.length > 0) {
    const lastRow = sheetBarang.getLastRow();
    sheetBarang.getRange(lastRow + 1, 1, rowsToAppend.length, rowsToAppend[0].length).setValues(rowsToAppend);
    sheetBarang.getRange(lastRow + 1, 5, rowsToAppend.length, 1).setNumberFormat("#,##0");
    SpreadsheetApp.getUi().alert(
      `Berhasil mengelompokkan & mendaftarkan ${rowsToAppend.length} material baru secara otomatis!`
    );
  }
}
