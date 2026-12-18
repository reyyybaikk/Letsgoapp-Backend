// ==========================================
// 4. PERMINTAAN (TUG5)
// ==========================================
function getPermintaan(tglAwal, tglAkhir) {
  try {
    const sh = SS.getSheetByName('Permintaan');
    if (!sh) return { error: "Sheet 'Permintaan' tidak ditemukan" };
    
    const data = sh.getDataRange().getValues();
    if (data.length < 2) return [];

    const headers = data[0];
    const rows = data.slice(1);
    const idxTgl = headers.indexOf("Tanggal");

    const out = rows.filter(row => {
      if (!tglAwal || !tglAkhir) return true;

      let tglValue = row[idxTgl];
      let formattedSheetDate = "";

      if (tglValue instanceof Date) {
        formattedSheetDate = Utilities.formatDate(tglValue, Session.getScriptTimeZone(), "yyyy-MM-dd");
      } else {
        let parts = tglValue.toString().split("/");
        if (parts.length === 3) {
          formattedSheetDate = parts[2] + "-" + parts[1].padStart(2, '0') + "-" + parts[0].padStart(2, '0');
        }
      }
      return formattedSheetDate >= tglAwal && formattedSheetDate <= tglAkhir;
    }).map(row => {
      // Pastikan mapping index sesuai urutan kolom Boss
      return {
        noTUG5: row[headers.indexOf("NoTUG5")],
        gudang: row[headers.indexOf("Gudang")],
        nama: row[headers.indexOf("Nama")],
        tanggal: row[idxTgl] instanceof Date ? Utilities.formatDate(row[idxTgl], "GMT+8", "dd/MM/yyyy") : row[idxTgl],
        unit: row[headers.indexOf("Unit")],
        noHP: row[headers.indexOf("NoHP")],
        pekerjaan: row[headers.indexOf("Pekerjaan")],
        namaBarang: row[headers.indexOf("Nama Barang")],
        noItem: row[headers.indexOf("No Item")],
        satuan: row[headers.indexOf("Satuan")],
        jumlah: parseFloat(row[headers.indexOf("Jumlah")]) || 0,
        keterangan: row[headers.indexOf("Keterangan")],
        hargaBarang: parseFloat(row[headers.indexOf("Harga Barang")]) || 0,
        totalRp: parseFloat(row[headers.indexOf("Total Rupiah")]) || 0,
        pdf: row[headers.indexOf("PDF")]
      };
    });

    return out;
  } catch (e) {
    return { error: e.toString() };
  }
}

// ==========================================
// 5. PENERIMAAN (TUG4)
// ==========================================
function getPenerimaan(tglAwal, tglAkhir) {
  try {
    const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Penerimaan');
    if (!sh) return { error: "Sheet 'Penerimaan' tidak ditemukan" };
    
    const data = sh.getDataRange().getValues();
    if (data.length < 2) return [];

    const headers = data[0];
    const rows = data.slice(1);
    
    // Definisikan Index berdasarkan nama kolom baru di sheet Penerimaan
    const idx = {
      noTUG4: headers.indexOf("NoTUG4"),
      gudang: headers.indexOf("Diterima Gudang"),
      tanggal: headers.indexOf("Tanggal Terima"),
      mitra: headers.indexOf("Mitra"),
      nokontrak: headers.indexOf("Dasar Kontrak"),
      tglkontrak: headers.indexOf("Tanggal Kontrak"),
      pekerjaan: headers.indexOf("Pekerjaan"),
      fungsi: headers.indexOf("Fungsi"),
      namaBarang: headers.indexOf("Nama Barang"),
      noItem: headers.indexOf("No Item"),
      satuan: headers.indexOf("Satuan"),
      jumlah: headers.indexOf("Jumlah"),
      keterangan: headers.indexOf("Keterangan"),
      harga: headers.indexOf("Harga Satuan"),
      total: headers.indexOf("Total Rupiah"),
      fotoBarang: headers.indexOf("Foto Barang"),
      fotoSJ: headers.indexOf("Foto Surat Jalan"),
      pdftug3: headers.indexOf("URL PDF TUG3"),
      pdftug4: headers.indexOf("URL PDF TUG4")
    };

    return rows.filter(row => {
      if (!tglAwal || !tglAkhir) return true;
      let tglVal = row[idx.tanggal];
      let fmtDate = "";
      if (tglVal instanceof Date) {
        fmtDate = Utilities.formatDate(tglVal, SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone(), "yyyy-MM-dd");
      } else {
        let p = tglVal.toString().split("/");
        if (p.length === 3) fmtDate = p[2] + "-" + p[1].padStart(2, '0') + "-" + p[0].padStart(2, '0');
      }
      return fmtDate >= tglAwal && fmtDate <= tglAkhir;
    }).map(row => {
      // Format Tanggal Terima ke format Bahasa Indonesia dd mmmm yyyy (GMT+8)
      let rawTgl = row[idx.tanggal];
      let tglIndo = "";
      let tahun = new Date().getFullYear(); // Fallback tahun jika kosong
      if (rawTgl instanceof Date) {
        tahun = rawTgl.getFullYear();
        const bulanIndo = ["Januari","Februari","Maret","April","Mei","Juni","Juli","Agustus","September","Oktober","November","Desember"];
        tglIndo = rawTgl.getDate() + " " + bulanIndo[rawTgl.getMonth()] + " " + tahun;
      } else {
        tglIndo = rawTgl;
      }

      // Format Tanggal Kontrak
      let rawTglKontrak = row[idx.tglkontrak];
      let tglKontrakIndo = "";
      if (rawTglKontrak instanceof Date) {
        const bulanIndo = ["Januari","Februari","Maret","April","Mei","Juni","Juli","Agustus","September","Oktober","November","Desember"];
        // Diperbaiki dari rawTrakKontrak menjadi rawTglKontrak
        tglKontrakIndo = rawTglKontrak.getDate() + " " + bulanIndo[rawTglKontrak.getMonth()] + " " + rawTglKontrak.getFullYear();
      } else {
        tglKontrakIndo = rawTglKontrak;
      }

      return {
        noTUG4: row[idx.noTUG4] || "",
        gudang: row[idx.gudang] || "",
        tanggal: tglIndo,
        tahun: tahun,
        mitra: row[idx.mitra] || "",
        nokontrak: row[idx.nokontrak] || "",
        tglkontrak: tglKontrakIndo,
        pekerjaan: row[idx.pekerjaan] || "",
        fungsi: row[idx.fungsi] || "",
        namaBarang: row[idx.namaBarang] || "",
        noItem: row[idx.noItem] || "",
        satuan: row[idx.satuan] || "",
        jumlah: parseFloat(row[idx.jumlah]) || 0,
        keterangan: row[idx.keterangan] || "",
        harga: parseFloat(row[idx.harga]) || 0,
        total: parseFloat(row[idx.total]) || 0,
        fotoBarang: row[idx.fotoBarang] || "",
        fotoSJ: row[idx.fotoSJ] || "",
        pdftug3: row[idx.pdftug3] || "",
        pdftug4: row[idx.pdftug4] || ""
      };
    });
  } catch (e) { return { error: e.toString() }; }
}

// ==========================================
// PENGEMBALIAN/RETURN (TUG10)
// ==========================================
function getPengembalian(tglAwal, tglAkhir) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sh = ss.getSheetByName("Return");
    if (!sh) return { error: "Sheet 'Return' tidak ditemukan" };

    const data = sh.getDataRange().getValues();
    if (data.length < 2) return [];

    const headers = data[0].map(h => String(h === null || h === undefined ? "" : h).trim());
    const rows = data.slice(1);
    const indexByHeader = {};
    headers.forEach((header, index) => {
      indexByHeader[header.toLowerCase()] = index;
    });
    const getIdx = name => Object.prototype.hasOwnProperty.call(indexByHeader, name.toLowerCase())
      ? indexByHeader[name.toLowerCase()]
      : -1;

    // Mapping mengikuti struktur terbaru sheet Return (18 kolom).
    const idx = {
      noTUG10: getIdx("NoTUG10"),
      gudang: getIdx("Diterima Gudang"),
      tanggal: getIdx("Tanggal Terima"),
      unit: getIdx("Unit"),
      pekerjaan: getIdx("Pekerjaan"),
      fungsi: getIdx("Fungsi"),
      periksa: getIdx("Diperiksa oleh"),
      namaBarang: getIdx("Nama Barang"),
      noItem: getIdx("No Item"),
      satuan: getIdx("Satuan"),
      jumlah: getIdx("Jumlah"),
      kondisi: getIdx("Kondisi"),
      harga: getIdx("Harga Satuan"),
      total: getIdx("Total Rupiah"),
      bulan: getIdx("Bulan"),
      fotoBarang: getIdx("Foto Barang"),
      pdftug3: getIdx("URL PDF TUG3"),
      pdftug10: getIdx("URL PDF TUG10")
    };

    const required = [
      "NoTUG10", "Diterima Gudang", "Tanggal Terima", "Unit", "Pekerjaan",
      "Fungsi", "Diperiksa oleh", "Nama Barang", "No Item", "Satuan",
      "Jumlah", "Kondisi", "Harga Satuan", "Total Rupiah", "Bulan",
      "Foto Barang", "URL PDF TUG3", "URL PDF TUG10"
    ];
    const missing = required.filter(name => getIdx(name) < 0);
    if (missing.length) {
      return { error: "Header tidak ditemukan di sheet Return: " + missing.join(", ") };
    }

    const bulanIndo = [
      "Januari", "Februari", "Maret", "April", "Mei", "Juni",
      "Juli", "Agustus", "September", "Oktober", "November", "Desember"
    ];
    const bulanLookup = {};
    bulanIndo.forEach((nama, i) => { bulanLookup[nama.toLowerCase()] = i + 1; });
    const timeZone = ss.getSpreadsheetTimeZone();

    // Menghasilkan bagian tanggal [tahun, bulan, hari] dari Date atau teks tanggal.
    // Mendukung Date, yyyy-MM-dd, dd/MM/yyyy, dd-MM-yyyy, dan dd MMMM yyyy Indonesia.
    const parseTanggalParts = value => {
      if (value instanceof Date && !isNaN(value.getTime())) {
        const p = Utilities.formatDate(value, timeZone, "yyyy|MM|dd").split("|");
        return { tahun: Number(p[0]), bulan: Number(p[1]), hari: Number(p[2]) };
      }

      const s = String(value === null || value === undefined ? "" : value).trim();
      if (!s) return null;

      let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
      if (m) return { tahun: Number(m[1]), bulan: Number(m[2]), hari: Number(m[3]) };

      m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
      if (m) return { tahun: Number(m[3]), bulan: Number(m[2]), hari: Number(m[1]) };

      m = s.match(/^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/i);
      if (m) {
        const monthNumber = bulanLookup[m[2].toLowerCase()];
        if (monthNumber) {
          return { tahun: Number(m[3]), bulan: monthNumber, hari: Number(m[1]) };
        }
      }

      return null;
    };

    const formatTanggalIndo = value => {
      const parts = parseTanggalParts(value);
      if (!parts || parts.bulan < 1 || parts.bulan > 12) {
        return value === null || value === undefined ? "" : String(value);
      }
      return parts.hari + " " + bulanIndo[parts.bulan - 1] + " " + parts.tahun;
    };

    const dateKey = value => {
      const parts = parseTanggalParts(value);
      if (!parts || parts.bulan < 1 || parts.bulan > 12) return "";
      return String(parts.tahun).padStart(4, "0") + "-" +
        String(parts.bulan).padStart(2, "0") + "-" +
        String(parts.hari).padStart(2, "0");
    };

    const value = (row, columnIndex, fallback = "") =>
      columnIndex > -1 && row[columnIndex] !== null && row[columnIndex] !== undefined
        ? row[columnIndex]
        : fallback;
    const numberValue = value => {
      if (typeof value === "number") return Number.isFinite(value) ? value : 0;
      const s = String(value === null || value === undefined ? "" : value).trim();
      if (!s) return 0;
      const normalized = s.replace(/\s/g, "").replace(/\./g, "").replace(",", ".");
      const n = Number(normalized);
      return Number.isFinite(n) ? n : 0;
    };

    return rows.filter(row => {
      const noTUG10 = value(row, idx.noTUG10, "");
      const noItem = value(row, idx.noItem, "");
      if (!String(noTUG10).trim() || !String(noItem).trim()) return false;

      // Jika rentang tanggal belum lengkap, tampilkan seluruh data.
      if (!tglAwal || !tglAkhir) return true;

      const tanggalKey = dateKey(value(row, idx.tanggal, ""));
      return tanggalKey !== "" && tanggalKey >= tglAwal && tanggalKey <= tglAkhir;
    }).map(row => {
      const rawTgl = value(row, idx.tanggal, "");
      const tanggalParts = parseTanggalParts(rawTgl);
      const tahun = tanggalParts ? tanggalParts.tahun : new Date().getFullYear();
      const bulanDariTanggal = tanggalParts && tanggalParts.bulan >= 1 && tanggalParts.bulan <= 12
        ? bulanIndo[tanggalParts.bulan - 1]
        : "";

      return {
        noTUG10: value(row, idx.noTUG10),
        gudang: value(row, idx.gudang),
        tanggal: formatTanggalIndo(rawTgl),
        tahun: tahun,
        unit: value(row, idx.unit),
        pekerjaan: value(row, idx.pekerjaan),
        fungsi: value(row, idx.fungsi),
        periksa: value(row, idx.periksa),
        namaBarang: value(row, idx.namaBarang),
        noItem: value(row, idx.noItem),
        satuan: value(row, idx.satuan),
        jumlah: numberValue(value(row, idx.jumlah, 0)),
        kondisi: value(row, idx.kondisi),
        harga: numberValue(value(row, idx.harga, 0)),
        total: numberValue(value(row, idx.total, 0)),
        bulan: value(row, idx.bulan) || bulanDariTanggal,
        fotoBarang: value(row, idx.fotoBarang),
        pdftug3: value(row, idx.pdftug3),
        pdftug10: value(row, idx.pdftug10)
      };
    });
  } catch (e) {
    return { error: e.toString() };
  }
}

// ==========================================
// 6. PEMAKAIAN (TUG9)
// ==========================================
function getPemakaian(tglAwal, tglAkhir) {
  try {
    const sh = SS.getSheetByName('Pemakaian');
    if (!sh) return { error: "Sheet 'Pemakaian' tidak ditemukan" };
    const data = sh.getDataRange().getValues();
    if (data.length < 2) return [];

    const headers = data[0];
    const rows = data.slice(1);
    
    // Definisikan Index
    const idx = {
      noTug9: headers.indexOf("No TUG9"),
      tanggal: headers.indexOf("Tanggal Pemakaian"),
      gudang: headers.indexOf("Dari Gudang"),
      dasar: headers.indexOf("Dasar Permintaan"),
      tujuan: headers.indexOf("Dikeluarkan Ke"),
      pekerjaan: headers.indexOf("Pekerjaan"),
      fungsi: headers.indexOf("Fungsi"),
      diserahkan: headers.indexOf("Diserahkan oleh"),
      penerima: headers.indexOf("Penerima"),
      namaBarang: headers.indexOf("Nama Barang"),
      noItem: headers.indexOf("No Item"),
      satuan: headers.indexOf("Satuan"),
      jumlah: headers.indexOf("Jumlah"),
      keterangan: headers.indexOf("Keterangan"),
      harga: headers.indexOf("Harga Satuan"),
      total: headers.indexOf("Total Rupiah"),
      foto: headers.indexOf("Foto Barang"),
      pdf: headers.indexOf("PDF"),
      qrCode: headers.indexOf("QR Code")
    };

    return rows.filter(row => {
      if (!tglAwal || !tglAkhir) return true;
      let tglVal = row[idx.tanggal];
      let fmt = "";
      if (tglVal instanceof Date) { fmt = Utilities.formatDate(tglVal, Session.getScriptTimeZone(), "yyyy-MM-dd"); }
      else { let p = tglVal.toString().split("/"); if (p.length === 3) fmt = p[2] + "-" + p[1].padStart(2, '0') + "-" + p[0].padStart(2, '0'); }
      return fmt >= tglAwal && fmt <= tglAkhir;
    }).map(row => {
      return {
        noTug9: row[idx.noTug9],
        tanggal: row[idx.tanggal] instanceof Date ? Utilities.formatDate(row[idx.tanggal], "GMT+8", "dd/MM/yyyy") : row[idx.tanggal],
        gudang: row[idx.gudang],
        dasar: row[idx.dasar],
        tujuan: row[idx.tujuan],
        pekerjaan: row[idx.pekerjaan],
        fungsi: row[idx.fungsi],
        diserahkan: row[idx.diserahkan],
        penerima: row[idx.penerima],
        namaBarang: row[idx.namaBarang],
        noItem: row[idx.noItem],
        satuan: row[idx.satuan],
        jumlah: parseFloat(row[idx.jumlah]) || 0,
        keterangan: row[idx.keterangan],
        harga: parseFloat(row[idx.harga]) || 0,
        total: parseFloat(row[idx.total]) || 0,
        foto: row[idx.foto] || "",
        pdf: row[idx.pdf] || "",
        qrCode: row[idx.qrCode] || ""
      };
    });
  } catch (e) { return { error: e.toString() }; }
}

// ==========================================
// TRANSFER ANTAR GUDANG (TUG8)
// ==========================================
function getTUG8(tglAwal, tglAkhir) {
  try {
    const sh = SS.getSheetByName('Transfer/Mutasi');
    if (!sh) return { error: "Sheet 'Transfer/Mutasi' tidak ditemukan" };
    const data = sh.getDataRange().getValues();
    if (data.length < 2) return [];

    const headers = data[0];
    const rows = data.slice(1);
    
    // Definisikan Index
    const idx = {
      noTug8: headers.indexOf("No TUG8"),
      tanggal: headers.indexOf("Tanggal Transfer"),
      gudang: headers.indexOf("Dari Gudang"),
      dasar: headers.indexOf("Dasar Permintaan"),
      tujuan: headers.indexOf("Dikeluarkan Ke"),
      pekerjaan: headers.indexOf("Pekerjaan"),
      fungsi: headers.indexOf("Fungsi"),
      diserahkan: headers.indexOf("Diserahkan oleh"),
      penerima: headers.indexOf("Penerima"),
      namaBarang: headers.indexOf("Nama Barang"),
      noItem: headers.indexOf("No Item"),
      satuan: headers.indexOf("Satuan"),
      jumlah: headers.indexOf("Jumlah"),
      keterangan: headers.indexOf("Keterangan"),
      harga: headers.indexOf("Harga Satuan"),
      total: headers.indexOf("Total Rupiah"),
      foto: headers.indexOf("Foto Barang"),
      pdf: headers.indexOf("PDF"),
      qrCode: headers.indexOf("QR Code")
    };

    return rows.filter(row => {
      if (!tglAwal || !tglAkhir) return true;
      let tglVal = row[idx.tanggal];
      let fmt = "";
      if (tglVal instanceof Date) { fmt = Utilities.formatDate(tglVal, Session.getScriptTimeZone(), "yyyy-MM-dd"); }
      else { let p = tglVal.toString().split("/"); if (p.length === 3) fmt = p[2] + "-" + p[1].padStart(2, '0') + "-" + p[0].padStart(2, '0'); }
      return fmt >= tglAwal && fmt <= tglAkhir;
    }).map(row => {
      return {
        noTug8: row[idx.noTug8],
        tanggal: row[idx.tanggal] instanceof Date ? Utilities.formatDate(row[idx.tanggal], "GMT+8", "dd/MM/yyyy") : row[idx.tanggal],
        gudang: row[idx.gudang],
        dasar: row[idx.dasar],
        tujuan: row[idx.tujuan],
        pekerjaan: row[idx.pekerjaan],
        fungsi: row[idx.fungsi],
        diserahkan: row[idx.diserahkan],
        penerima: row[idx.penerima],
        namaBarang: row[idx.namaBarang],
        noItem: row[idx.noItem],
        satuan: row[idx.satuan],
        jumlah: parseFloat(row[idx.jumlah]) || 0,
        keterangan: row[idx.keterangan],
        harga: parseFloat(row[idx.harga]) || 0,
        total: parseFloat(row[idx.total]) || 0,
        foto: row[idx.foto] || "",
        pdf: row[idx.pdf] || "",
        qrCode: row[idx.qrCode] || ""
      };
    });
  } catch (e) { return { error: e.toString() }; }
}

// ==========================================
// 7. PERSEDIAAN
// ==========================================
function getPersediaan(namaUnit) {
  try {
    // namaUnit dikirim dari frontend (bisa dari dropdown admin atau unit user)
    const sh = SS.getSheetByName(namaUnit);
    
    if (!sh) return { error: "Sheet '" + namaUnit + "' tidak ditemukan" };
    
    const data = sh.getDataRange().getValues();
    const headers = data[0];
    const rows = data.slice(1);

    const getIdx = (name) => headers.findIndex(h => h.trim() === name);
    const idx = {
      jenis: getIdx("Jenis"),
      itemNo: getIdx("Item No"),
      desc: getIdx("Item Description"),
      satuan: getIdx("Satuan"),
      awal: getIdx("Stock Awal"),
      masuk: getIdx("Penerimaan"),
      keluar: getIdx("Pemakaian"),
      keUnit: getIdx("Ke Unit Lain"),
      akhir: getIdx("Stock Akhir"),
      harga: getIdx("Rp. Harga")
    };

    return rows.filter(row => {
      const sAwal = parseFloat(row[idx.awal]) || 0;
      const sMasuk = parseFloat(row[idx.masuk]) || 0;
      const sKeluar = parseFloat(row[idx.keluar]) || 0;
      const sKeUnit = parseFloat(row[idx.keUnit]) || 0;
      const sAkhir = parseFloat(row[idx.akhir]) || 0;
      return (sAwal !== 0 || sMasuk !== 0 || sKeluar !== 0 || sKeUnit !== 0 || sAkhir !== 0);
    }).map(row => {
      const stockAkhir = parseFloat(row[idx.akhir]) || 0;
      const hargaSatuan = parseFloat(row[idx.harga]) || 0;
      return {
        jenis: row[idx.jenis],
        itemNo: row[idx.itemNo],
        deskripsi: row[idx.desc],
        satuan: row[idx.satuan],
        awal: parseFloat(row[idx.awal]) || 0,
        masuk: parseFloat(row[idx.masuk]) || 0,
        keluar: parseFloat(row[idx.keluar]) || 0,
        keUnit: parseFloat(row[idx.keUnit]) || 0,
        akhir: stockAkhir,
        rpTotal: stockAkhir * hargaSatuan
      };
    });
  } catch (e) {
    return { error: e.toString() };
  }
}

function getUnitList() {
  try {
    const sh = SS.getSheetByName('User Manager'); // Ganti 'User Manager' jika nama sheet beda
    const data = sh.getDataRange().getValues();
    const headers = data[0];
    const idxGudang = headers.indexOf("Gudang");
    
    // Ambil semua nama gudang, buang yang kosong dan duplikat
    const units = data.slice(1)
      .map(row => row[idxGudang])
      .filter((unit, index, self) => unit && self.indexOf(unit) === index);
    
    return units;
  } catch (e) {
    return [];
  }
}

// ==========================================
// 8. RENCANA PENGADAAN
// ==========================================
function getRencanaPengadaan(namaUnit) {
  try {
    const sh = SS.getSheetByName(namaUnit);
    if (!sh) return { error: "Sheet '" + namaUnit + "' tidak ditemukan" };
    
    const data = sh.getDataRange().getValues();
    const headers = data[0];
    const rows = data.slice(1);

    const getIdx = (name) => headers.findIndex(h => h.trim() === name);
    const idx = {
      desc: getIdx("Item Description"),
      awal: getIdx("Stock Awal"),
      masuk: getIdx("Penerimaan"),
      keluar: getIdx("Pemakaian"),
      keUnit: getIdx("Ke Unit Lain"),
      akhir: getIdx("Stock Akhir"),
      rata2: getIdx("Rata- Rata Pemakaian Tiap bulan"),
      safety: getIdx("Safety Stock"),
      ket: getIdx("Keterangan"),
      pengajuan: getIdx("Pengajuan Pengadaan"),
      harga: getIdx("Rp. Harga")
    };

    return rows.filter(row => {
      // Filter: Hanya tampilkan jika salah satu kolom stok tidak 0
      const sAwal = parseFloat(row[idx.awal]) || 0;
      const sMasuk = parseFloat(row[idx.masuk]) || 0;
      const sKeluar = parseFloat(row[idx.keluar]) || 0;
      const sKeUnit = parseFloat(row[idx.keUnit]) || 0;
      const sAkhir = parseFloat(row[idx.akhir]) || 0;
      return (sAwal !== 0 || sMasuk !== 0 || sKeluar !== 0 || sKeUnit !== 0 || sAkhir !== 0);
    }).map(row => {
      const qtyPengajuan = parseFloat(row[idx.pengajuan]) || 0;
      const hargaSatuan = parseFloat(row[idx.harga]) || 0;
      return {
        deskripsi: row[idx.desc],
        akhir: parseFloat(row[idx.akhir]) || 0,
        rata2: parseFloat(row[idx.rata2]) || 0,
        safety: parseFloat(row[idx.safety]) || 0,
        ket: row[idx.ket],
        pengajuan: qtyPengajuan,
        rpPengajuan: qtyPengajuan * hargaSatuan // Hitung otomatis kolom ke-8
      };
    });
  } catch (e) {
    return { error: e.toString() };
  }
}

// ==========================================
// BACKEND ENGINE - ALAT KERJA & APD MONITORING
// ==========================================
function getAlatKerjaAPDDataMaster() {
  try {
    // Pastikan variabel SS (SpreadsheetApp.getActiveSpreadsheet()) sudah dideklarasikan global di project Anda
    const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
    
    const sheetKontrak = spreadsheet.getSheetByName("Kontrak Distribusi");
    const sheetLogistik = spreadsheet.getSheetByName("Alat Kerja & APD");
    
    if (!sheetKontrak) throw new Error("Sheet 'Kontrak Distribusi' tidak ditemukan!");
    if (!sheetLogistik) throw new Error("Sheet 'Alat Kerja & APD' tidak ditemukan!");
    
    // --- 1. PROSES DATA SHEET KONTRAK DISTRIBUSI ---
    const kontrakData = sheetKontrak.getDataRange().getValues();
    const kontrakHeaders = kontrakData[0].map(h => String(h).trim());
    const kontrakRowsRaw = kontrakData.slice(1);
    
    // Deteksi index header secara dinamis
    const getKtkIdx = (name) => kontrakHeaders.indexOf(name);
    
    const fieldsKontrak = {
      kategori: getKtkIdx("Kategori"),
      namaBarang: getKtkIdx("Nama Barang"),
      noItem: getKtkIdx("No Item"),
      lifetimeBulan: getKtkIdx("Lifetime (Bulan)"),
      unit: getKtkIdx("Unit"),
      tim: getKtkIdx("Tim-Armada"),
      // Header kriteria kuota volume kontrak
      r4OpdistUlp: getKtkIdx("R4 - OPDIST ULP"),
      r4OpdistKp: getKtkIdx("R4 - OPDIST KP"),
      r2UlpUrc: getKtkIdx("R2 - OPDIST ULP - URC"),
      r2KpUtama: getKtkIdx("R2 - OPDIST KP - Armada Utama"),
      r2KpPendukung: getKtkIdx("R2 - OPDIST KP - Armada Pendukung"),
      r2Inspeksi: getKtkIdx("R2 Inspeksi Tier 1 & 2"),
      r4RowRabas: getKtkIdx("R4 - ROW - Rabas"),
      r4RowPenebang: getKtkIdx("R4 - ROW - Penebangan Pohon"),
      r4Pemeliharaan: getKtkIdx("R4 - Pemeliharaan"),
      skylift: getKtkIdx("Skylift")
    };
    
    // Ekstrak daftar Unit unik untuk dropdown pertama
    const unitList = kontrakRowsRaw
      .map(r => r[fieldsKontrak.unit])
      .filter((val, idx, self) => val && self.indexOf(val) === idx)
      .sort();
      
    // Konversi baris kontrak ke Object Array berdasar mapping header
    const parsedKontrakRows = kontrakRowsRaw.map(row => {
      let obj = {
        kategori: row[fieldsKontrak.kategori],
        namaBarang: row[fieldsKontrak.namaBarang],
        noItem: row[fieldsKontrak.noItem],
        lifetimeBulan: row[fieldsKontrak.lifetimeBulan],
        unit: row[fieldsKontrak.unit],
        tim: row[fieldsKontrak.tim]
      };
      
      // Pasang nilai kriteria kuotanya
      const kriteriaHeaders = [
        "R4 - OPDIST ULP", "R4 - OPDIST KP", "R2 - OPDIST ULP - URC", 
        "R2 - OPDIST KP - Armada Utama", "R2 - OPDIST KP - Armada Pendukung", 
        "R2 Inspeksi Tier 1 & 2", "R4 - ROW - Rabas", "R4 - ROW - Penebangan Pohon", 
        "R4 - Pemeliharaan", "Skylift"
      ];
      
      kriteriaHeaders.forEach(h => {
        let idxHeader = kontrakHeaders.indexOf(h);
        obj[h] = idxHeader !== -1 ? row[idxHeader] : 0;
      });
      
      return obj;
    });

    // --- 2. PROSES DATA SHEET ALAT KERJA & APD (LOGISTIK) ---
    const logistikData = sheetLogistik.getDataRange().getValues();
    const logistikHeaders = logistikData[0].map(h => String(h).trim());
    const logistikRowsRaw = logistikData.slice(1);
    
    const getLogIdx = (name) => logistikHeaders.indexOf(name);
    const fieldsLog = {
      tanggal: getLogIdx("Tanggal Penyerahan"),
      unit: getLogIdx("Unit"),
      timArmada: getLogIdx("Tim/Armada"),
      noItem: getLogIdx("No Item"),
      namaBarang: getLogIdx("Nama Barang"), 
      jumlah: getLogIdx("Jumlah"),
      keterangan: getLogIdx("Keterangan"),
      penerima: getLogIdx("Penerima"),
      fotoBarang: getLogIdx("Foto Barang"),
      pdfBukti: getLogIdx("PDF")
    };

    const parsedLogistikRows = logistikRowsRaw.map(row => {
      // Olah format tanggal mentah agar aman diparsing di Client-Side JSON
      let tglRaw = row[fieldsLog.tanggal];
      let tglIsoStr = "";
      if (tglRaw instanceof Date) {
        tglIsoStr = tglRaw.toISOString();
      } else if (tglRaw) {
        tglIsoStr = new Date(tglRaw).toISOString();
      }

      return {
        tanggalRaw: tglIsoStr,
        unit: row[fieldsLog.unit],
        timArmada: row[fieldsLog.timArmada],
        noItem: row[fieldsLog.noItem],
        namaBarang: row[fieldsLog.namaBarang], 
        jumlah: row[fieldsLog.jumlah],
        keterangan: row[fieldsLog.keterangan],
        penerima: row[fieldsLog.penerima],
        fotoBarang: row[fieldsLog.fotoBarang],
        pdfBukti: row[fieldsLog.pdfBukti]
      };
    });

    // Satukan paket data respon ke FrontEnd
    return {
      unitList: unitList,
      kontrakRows: parsedKontrakRows,
      logistikRows: parsedLogistikRows
    };
    
  } catch (err) {
    return { error: err.toString() };
  }
}