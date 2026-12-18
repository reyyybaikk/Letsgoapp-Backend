function generateQRCodePenerimaan1() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName("Penerimaan");
  const folderId = "1gPvUWfd10lghHGwLB5_GPT77KfReeIYn";
  const folder = DriveApp.getFolderById(folderId);
  
  const data = sheet.getDataRange().getValues();
  const header = data[0];
  
  // Ambil index kolom secara dinamis biar gak salah kamar
  const idxNoTUG = header.indexOf("NoTUG4");
  const idxQR = header.indexOf("QR Code");
  
  // Index pendukung untuk isi QR
  const idx = {
    gudang: header.indexOf("Diterima Gudang"),
    tanggal: header.indexOf("Tanggal Terima"),
    mitra: header.indexOf("Mitra"),
    pemeriksa: header.indexOf("Diperiksa oleh"),
    namaBarang: header.indexOf("Nama Barang"),
    noItem: header.indexOf("No Item"),
    satuan: header.indexOf("Satuan"),
    jumlah: header.indexOf("Jumlah")
  };

  console.log("Memulai proses scan kilat...");

  for (let i = 1; i < data.length; i++) {
    let row = data[i];
    let noTugVal = row[idxNoTUG];
    let qrVal = row[idxQR];

    // --- LOGIKA BOSSKU: CEK SYARAT GENERATE ---
    // 1. NoTUG4 harus ada isinya
    // 2. Kolom QR Code harus kosong
    if (noTugVal && (!qrVal || qrVal.toString().trim() === "")) {
      
      try {
        // Proses Generate (Bagian ini yang makan waktu ±1-2 detik)
        let tgl = row[idx.tanggal] instanceof Date ? row[idx.tanggal] : new Date(row[idx.tanggal]);
        let tglStr = (tgl && !isNaN(tgl.getTime())) ? Utilities.formatDate(tgl, "GMT+7", "dd-MM-yyyy") : "-";

        let content = `Penerimaan Barang.\n` +
                      `Nama Barang : ${row[idx.namaBarang]}\n` +
                      `No Item : ${row[idx.noItem]}\n` +
                      `Jumlah : ${row[idx.jumlah]} ${row[idx.satuan]}\n` +
                      `Mitra : ${row[idx.mitra]}\n` +
                      `Tanggal : ${tglStr}`;

        let fileName = `QR Terima ${noTugVal} - ${row[idx.noItem]}`;
        let qrUrl = `https://quickchart.io/qr?text=${encodeURIComponent(content)}&size=300`;
        
        let response = UrlFetchApp.fetch(qrUrl);
        let blob = response.getBlob().setName(fileName + ".png");
        let file = folder.createFile(blob);
        
        // Langsung tembak ke cell biar data tersimpan real-time
        sheet.getRange(i + 1, idxQR + 1).setValue(file.getUrl());
        
        console.log("Berhasil Generate: " + fileName);
        
        // Jeda tipis biar Google gak kaget
        Utilities.sleep(100); 

      } catch (err) {
        console.error("Gagal di baris " + (i + 1) + ": " + err.toString());
      }
      
    } else {
      // Baris ini di-SKIP (entah karena NoTUG kosong atau QR sudah ada)
      // Proses skip ini kecepatannya milidetik, jadi 1000 baris kerasa instan
      continue;
    }
  }
  
  console.log("Selesai Boss! Data baru sudah ber-QR.");
}

function generateQRCodePemakaian1() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheetKeluar = ss.getSheetByName("Pemakaian");
  const sheetDB = ss.getSheetByName("Database Barang");
  const folderId = "1gPvUWfd10lghHGwLB5_GPT77KfReeIYn"; 
  const folder = DriveApp.getFolderById(folderId);
  
  // 1. Ambil DB Barang (Mapping Jenis)
  const dbData = sheetDB.getDataRange().getValues();
  const dbMap = {};
  for (let d = 1; d < dbData.length; d++) {
    const kode = dbData[d][1] ? dbData[d][1].toString().trim() : "";
    const jenis = dbData[d][0] ? dbData[d][0].toString().trim() : "";
    if (kode) dbMap[kode] = jenis;
  }

  // 2. Ambil Data Pemakaian
  const dataKeluar = sheetKeluar.getDataRange().getValues();
  const header = dataKeluar[0];
  
  // Cari index secara dinamis agar tidak salah kolom
  const idxQR = header.indexOf("QR Code");
  const idxNoItem = header.indexOf("No Item");
  const idxNoTUG = header.indexOf("No TUG9");
  
  const idx = {
    tanggal: header.indexOf("Tanggal Pemakaian"),
    gudang: header.indexOf("Dari Gudang"),
    pekerjaan: header.indexOf("Pekerjaan"),
    penerima: header.indexOf("Penerima"),
    namaBarang: header.indexOf("Nama Barang"),
    satuan: header.indexOf("Satuan"),
    jumlah: header.indexOf("Jumlah")
  };

  console.log("Memulai scan kilat data Pemakaian...");

  for (let i = 1; i < dataKeluar.length; i++) {
    let qrValue = dataKeluar[i][idxQR];
    let noItemInput = dataKeluar[i][idxNoItem] ? dataKeluar[i][idxNoItem].toString().trim() : "";
    let noTug = dataKeluar[i][idxNoTUG];

    // --- FILTER 1: Lewati jika QR sudah ada atau No TUG kosong ---
    if ((qrValue && qrValue.toString().trim() !== "") || !noTug) continue;
    if (!noItemInput) continue;

    // Ambil Jenis dari Database
    let jenisBarang = dbMap[noItemInput];

    // --- FILTER 2: Hanya proses APD/Alat Kerja ---
    if (jenisBarang === "Alat Kerja/APD") {
      try {
        let row = dataKeluar[i];
        let tglStr = row[idx.tanggal] instanceof Date 
          ? Utilities.formatDate(row[idx.tanggal], "GMT+7", "dd-MM-yyyy") 
          : row[idx.tanggal];

        let content = `Pemakaian APD/ALAT KERJA\n` +
                      `No TUG9 : ${noTug}\n` +
                      `Nama : ${row[idx.namaBarang]}\n` +
                      `Item : ${noItemInput}\n` +
                      `Qty : ${row[idx.jumlah]} ${row[idx.satuan]}\n` +
                      `Penerima : ${row[idx.penerima]}\n` +
                      `Tanggal : ${tglStr}`;

        let fileName = `QR Keluar ${noTug} - ${noItemInput}`;
        let qrUrl = `https://quickchart.io/qr?text=${encodeURIComponent(content)}&size=300`;
        
        let response = UrlFetchApp.fetch(qrUrl);
        let blob = response.getBlob().setName(fileName + ".png");
        let file = folder.createFile(blob);
        
        // Simpan URL ke kolom QR Code
        sheetKeluar.getRange(i + 1, idxQR + 1).setValue(file.getUrl());
        console.log("Generated APD: " + fileName);

      } catch (err) {
        console.error("Gagal Generate baris " + (i + 1) + ": " + err.toString());
      }
    } 
    else if (jenisBarang === "Material Distribusi" || jenisBarang === "Spare Parts Pembangkit") {
      // Jika bukan APD, langsung tulis jenisnya saja (Tanpa Generate QR)
      sheetKeluar.getRange(i + 1, idxQR + 1).setValue(jenisBarang);
      console.log("Non-APD Skip: " + noItemInput);
    } 
    else {
      // Jika tidak ada di DB
      sheetKeluar.getRange(i + 1, idxQR + 1).setValue("No Item Tidak Terdaftar");
    }

    // Jeda sangat singkat (optional)
    Utilities.sleep(100);
  }

  console.log("Scan Selesai!");
}

function restoreQRLinksCustom() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const folderId = "1gPvUWfd10lghHGwLB5_GPT77KfReeIYn";
  const folder = DriveApp.getFolderById(folderId);
  const files = folder.getFiles();
  
  // 1. Petakan semua file di Drive ke dalam Map
  let fileMap = {};
  while (files.hasNext()) {
    let file = files.next();
    fileMap[file.getName()] = file.getUrl();
  }

  // --- PROSES PENERIMAAN ---
  const shPn = ss.getSheetByName("Penerimaan");
  if (shPn) {
    const dataPn = shPn.getDataRange().getValues();
    const headerPn = dataPn[0];
    const idxQR = headerPn.indexOf("QR Code"); // Cari kolom QR Code otomatis
    const idxNoTUG = headerPn.indexOf("NoTUG4");
    const idxNoItem = headerPn.indexOf("No Item");

    if (idxQR !== -1) {
      let updatesPn = [];
      for (let i = 1; i < dataPn.length; i++) {
        let fileName = "QR Terima " + dataPn[i][idxNoTUG] + " - " + dataPn[i][idxNoItem] + ".png";
        updatesPn.push([fileMap[fileName] || ""]);
      }
      shPn.getRange(2, idxQR + 1, updatesPn.length, 1).setValues(updatesPn);
    }
  }

  // --- PROSES Pemakaian ---
  const shPg = ss.getSheetByName("Pemakaian");
  if (shPg) {
    const dataPg = shPg.getDataRange().getValues();
    const headerPg = dataPg[0];
    const idxQR = headerPg.indexOf("QR Code"); // Cari kolom QR Code otomatis
    const idxNoTUG = headerPg.indexOf("No TUG9");
    const idxNoItem = headerPg.indexOf("No Item");

    if (idxQR !== -1) {
      let updatesPg = [];
      for (let i = 1; i < dataPg.length; i++) {
        let fileName = "QR Keluar " + dataPg[i][idxNoTUG] + " - " + dataPg[i][idxNoItem] + ".png";
        updatesPg.push([fileMap[fileName] || ""]);
      }
      shPg.getRange(2, idxQR + 1, updatesPg.length, 1).setValues(updatesPg);
    }
  }

  SpreadsheetApp.getUi().alert("Restorasi Selesai! Link sudah masuk ke kolom 'QR Code' yang tepat.");
}

function PULIHKAN_TOTAL_DATA_TUG9_DARI_TUG81() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet9 = ss.getSheetByName("TUG9");
  const sheet81 = ss.getSheetByName("TUG81");
  
  if (!sheet9 || !sheet81) {
    return Browser.msgBox("❌ Error: Sheet TUG9 atau TUG81 tidak ditemukan!");
  }
  
  const data9 = sheet9.getDataRange().getValues();
  const data81 = sheet81.getDataRange().getValues();
  
  const headers9 = data9[0].map(h => h.toString().trim());
  const headers81 = data81[0].map(h => h.toString().trim());
  
  // Index Kolom Utama TUG9
  const idxNoTug9 = headers9.indexOf("NoTUG9");
  const idxDasar9 = headers9.indexOf("Dasar Permintaan");
  const idxTgl9 = headers9.indexOf("Tanggal Pemakaian");
  const idxGudang9 = headers9.indexOf("Dari Gudang");
  const idxPic9 = headers9.indexOf("Diserahkan oleh");
  const idxNamaBrg9 = headers9.indexOf("Nama Barang");
  const idxNoItem9 = headers9.indexOf("No Item");
  const idxSatuan9 = headers9.indexOf("Satuan");
  const idxJumlah9 = headers9.indexOf("Jumlah");
  
  // Index Kolom Utama TUG81
  const idxNoTug81 = headers81.indexOf("NoTUG8");
  const idxDasar81 = headers81.indexOf("Dasar Permintaan"); // Kolom Dasar Permintaan asli TUG81
  const idxTgl81 = headers81.indexOf("Tanggal Pemakaian");
  const idxGudang81 = headers81.indexOf("Dari Gudang");
  const idxPic81 = headers81.indexOf("Diserahkan oleh");
  
  // 1. Bangun Database Mapping dari TUG81
  let mapDb81 = {};
  
  for (let r = 1; r < data81.length; r++) {
    const row81 = data81[r];
    if (!row81[idxNoTug81]) continue;
    
    // Ambil nomor urut asli dari NoTUG8 (bersihkan ke 3 digit)
    let noTugRaw = row81[idxNoTug81].toString().trim();
    let matchAngka = noTugRaw.match(/^(\d+)/);
    let noUrutMurni = matchAngka ? matchAngka[1].padStart(3, '0') : noTugRaw.padStart(3, '0');
    
    // AMBIL DATA ASLI: Dasar Permintaan apa adanya dari TUG81
    let dasarAsliTug81 = row81[idxDasar81] ? row81[idxDasar81].toString().trim() : "";
    
    const tglStr = row81[idxTgl81] ? new Date(row81[idxTgl81]).getTime() : "";
    const gudangStr = row81[idxGudang81].toString().trim().toLowerCase().replace(/\s+/g, "");
    const picStr = row81[idxPic81].toString().trim().toLowerCase().replace(/\s+/g, "");
    
    // Looping horizontal untuk barang 1 sampai 20 di TUG81
    for (let b = 1; b <= 20; b++) {
      const idxNamaBrg81 = headers81.indexOf("Nama Barang" + b);
      const idxNoItem81 = headers81.indexOf("No Item" + b);
      const idxSatuan81 = headers81.indexOf("Satuan" + b);
      const idxJumlah81 = headers81.indexOf("Jumlah" + b);
      
      if (idxNamaBrg81 !== -1 && row81[idxNamaBrg81] && row81[idxNamaBrg81].toString().trim() !== "") {
        const namaBrg81 = row81[idxNamaBrg81].toString().trim().toLowerCase().replace(/\s+/g, "");
        const noItem81 = idxNoItem81 !== -1 ? row81[idxNoItem81].toString().trim().toLowerCase().replace(/\s+/g, "") : "";
        const satuan81 = idxSatuan81 !== -1 ? row81[idxSatuan81].toString().trim().toLowerCase().replace(/\s+/g, "") : "";
        const jumlah81 = idxJumlah81 !== -1 ? parseFloat(row81[idxJumlah81]) || 0 : 0;
        
        // Kunci unik pencocokan barang ketat
        const unikKey = `${tglStr}_${gudangStr}_${picStr}_${namaBrg81}_${noItem81}_${satuan81}_${jumlah81}`;
        
        mapDb81[unikKey] = {
          murni: noUrutMurni,
          dasar: dasarAsliTug81 // Merekam data asli tanpa modifikasi skrip
        };
      }
    }
  }
  
  // 2. Tempel balik data ke Sheet TUG9
  let countSuccess = 0;
  
  for (let i = 1; i < data9.length; i++) {
    const row9 = data9[i];
    
    const tgl9Str = row9[idxTgl9] ? new Date(row9[idxTgl9]).getTime() : "";
    const gudang9Str = row9[idxGudang9].toString().trim().toLowerCase().replace(/\s+/g, "");
    const pic9Str = row9[idxPic9].toString().trim().toLowerCase().replace(/\s+/g, "");
    const namaBrg9Str = row9[idxNamaBrg9].toString().trim().toLowerCase().replace(/\s+/g, "");
    const noItem9Str = row9[idxNoItem9].toString().trim().toLowerCase().replace(/\s+/g, "");
    const satuan9Str = row9[idxSatuan9].toString().trim().toLowerCase().replace(/\s+/g, "");
    const jumlah9Num = parseFloat(row9[idxJumlah9]) || 0;
    
    const cariKey = `${tgl9Str}_${gudang9Str}_${pic9Str}_${namaBrg9Str}_${noItem9Str}_${satuan9Str}_${jumlah9Num}`;
    
    if (mapDb81[cariKey]) {
      const rowNum = i + 1;
      
      // 1. Kembalikan NoTUG9 ke format murni 3 digit (001, 002, dst)
      sheet9.getRange(rowNum, idxNoTug9 + 1).setValue(mapDb81[cariKey].murni).setNumberFormat("@");
      
      // 2. Kembalikan isi Dasar Permintaan murni sesuai data awal dari TUG81
      if (idxDasar9 !== -1) {
        sheet9.getRange(rowNum, idxDasar9 + 1).setValue(mapDb81[cariKey].dasar).setNumberFormat("@");
      }
      
      countSuccess++;
    }
  }
  
  Browser.msgBox(`🎉 RECOVERY SELESAI, BOSS!\\n\\nBerhasil memulihkan ${countSuccess} baris data TUG9 sesuai isi asli TUG81.`);
}