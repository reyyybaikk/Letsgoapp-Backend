/**************************************
 * KONFIGURASI GLOBAL
 **************************************/
const TEMPLATE_SPREADSHEET_IDTUG8 = '1zrPZOdRUWdq4nYo2_MWtjpxgpfIpYayhVXop6FbROCE'; 
const TAB_TEMPLATE_NAME_TUG8 = 'TUG-8'; 
const DEST_FOLDER_ID_TUG8 = '1ap-Zuco0owY5PFPsZ3pcHEcplBeYEyYC'; 
const INPUT_SHEETTUG8_NAME = 'TUG8';
const WA_DEVICE_IDTUG8 = 'b4fe5446106e27f64816488fa45a6b08';

/**************************************
 * PROSES UTAMA
 **************************************/
function processDataTUG8() {
  const lock = LockService.getScriptLock();
  
  // GANTI SATPAM: Tunggu sampai 50 detik (50000 ms) jika ada proses lain
  try {
    Logger.log("Mencoba masuk ke sistem, menunggu antrean (max 50 detik)...");
    lock.waitLock(20000); 
    Logger.log("Akses diberikan. Memulai proses...");
  } catch (e) {
    Logger.log("Sudah menunggu 50 detik tapi antrean masih penuh. Skip untuk keamanan data.");
    return;
  }

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(INPUT_SHEETTUG8_NAME);
  if (!sheet) { 
    Logger.log("Error: Sheet '" + INPUT_SHEETTUG8_NAME + "' tidak ditemukan!");
    lock.releaseLock(); 
    return; 
  }

  const data = sheet.getDataRange().getValues();
  const headers = data[0].map(h => h.toString().trim());
  
  const colLink = headers.indexOf("Link PDF") + 1;
  const colStatusWA = headers.indexOf("Status WA") + 1;
  const colNoTug = headers.indexOf("NoTUG8");

  if (colLink <= 0 || colNoTug < 0) {
    Logger.log("Error: Header tidak ditemukan. Cek GSheet!");
    lock.releaseLock();
    return;
  }

  const sudahDiproses = new Set();
  let countProses = 0;
  const MAX_BATCH = 3; 

  for (let i = 1; i < data.length; i++) {
    if (countProses >= MAX_BATCH) break;

    const checkCurrentLink = sheet.getRange(i + 1, colLink).getValue();
    const noTugAktif = data[i][colNoTug];

    if (checkCurrentLink || !noTugAktif || sudahDiproses.has(noTugAktif.toString())) continue;

    const barisSama = data.filter(r => r[colNoTug].toString() === noTugAktif.toString());
    const rowData = {};
    headers.forEach((h, j) => rowData[h] = data[i][j]);

    const syaratTerpenuhi = 
      rowData["Mengetahui"] && rowData["Jabatan"] && 
      rowData["TTD Pemeriksa"] && rowData["TTD Penerima"] && 
      rowData["TTD Verifikasi"] && rowData["TTD Approval"] && 
      rowData["Foto Barang"];

    if (!syaratTerpenuhi) {
      Logger.log(`NoTUG ${noTugAktif} belum lengkap syaratnya.`);
      continue; 
    }

    try {
      // PROSES PDF
      const pdfUrl = generateTug8FromSheet(rowData, barisSama, headers);
      
      if (pdfUrl) {
        for (let k = 1; k < data.length; k++) {
          if (data[k][colNoTug].toString() === noTugAktif.toString()) {
            sheet.getRange(k + 1, colLink).setValue(pdfUrl);
            sheet.getRange(k + 1, colStatusWA).setValue("Terkirim " + Utilities.formatDate(new Date(), "GMT+8", "HH:mm"));
          }
        }
        
        // KIRIM WA DENGAN NOMOR FORMAT BARU
        sendWhatsAppTUG8WithGroup(rowData, pdfUrl);
        
        sudahDiproses.add(noTugAktif.toString());
        countProses++;
        SpreadsheetApp.flush(); 
      }
    } catch (err) {
      Logger.log("Gagal proses NoTUG " + noTugAktif + " : " + err.message);
    }
  }

  lock.releaseLock(); // Pastikan kunci dilepas agar antrean berikutnya bisa masuk
  Logger.log("Siklus selesai.");
}

/**************************************
 * BUAT PDF
 **************************************/
function generateTug8FromSheet(mainData, items, headers) {
  Logger.log("Menyalin template untuk PDF NoTUG: " + mainData["NoTUG8"]);
  const tempFile = DriveApp.getFileById(TEMPLATE_SPREADSHEET_IDTUG8).makeCopy("TEMP_TUG8_" + mainData["NoTUG8"]);
  const tempSS = SpreadsheetApp.openById(tempFile.getId());
  const tempSheet = tempSS.getSheetByName(TAB_TEMPLATE_NAME_TUG8);

  // --- PEMETAAN HEADER ---
  const tglRaw = new Date(mainData["Tanggal Transfer"]);
  const tglIndo = Utilities.formatDate(tglRaw, "GMT+8", "dd MMMM yyyy");
  const tahun = Utilities.formatDate(tglRaw, "GMT+8", "yyyy");
  const noFull = `Nomor : ${mainData["NoTUG8"].toString().padStart(3, '0')}/TUG-8/UPKAL2/PLNND/${tahun}`;

  tempSheet.getRange('A5').setValue(noFull);
  tempSheet.getRange('I116').setValue(tglIndo);
  tempSheet.getRange('C7').setValue(mainData["Dari Gudang"]);
  tempSheet.getRange('K8').setValue(mainData["Dasar Permintaan"]);
  tempSheet.getRange('K7').setValue(mainData["Dikeluarkan Ke"]);
  tempSheet.getRange('J119').setValue(mainData["Dikeluarkan Ke"]);
  tempSheet.getRange('C8').setValue(mainData["Pekerjaan"]);
  tempSheet.getRange('K9').setValue(mainData["Fungsi"]);
  tempSheet.getRange('H125').setValue(mainData["Diserahkan oleh"]);
  tempSheet.getRange('C9').setValue(mainData["Penerima"]);
  tempSheet.getRange('J125').setValue(mainData["Penerima"]);
  tempSheet.getRange('A125').setValue(mainData["Mengetahui"]);
  tempSheet.getRange('A119').setValue(mainData["Jabatan"]);

  // --- PEMETAAN LIST BARANG ---
  let grandTotal = 0; 
  const idxTotalHarga = headers.indexOf("Total Harga");
  const idxNamaBarang = headers.indexOf("Nama Barang");
  const idxNoItem = headers.indexOf("No Item");
  const idxSatuan = headers.indexOf("Satuan");
  const idxJumlah = headers.indexOf("Jumlah");
  const idxKet = headers.indexOf("Keterangan");

  Logger.log("Mengisi tabel barang...");
  items.forEach((item, idx) => {
    let r = 13 + idx; // Baris dimulai dari baris 13 di template
    if (r <= 113) {
      const nilaiTotalHarga = parseFloat(item[idxTotalHarga]) || 0;
      grandTotal += nilaiTotalHarga;
      
      tempSheet.getRange('A' + r).setValue(idx + 1);
      tempSheet.getRange('D' + r).setValue(item[idxNamaBarang]);
      tempSheet.getRange('H' + r).setValue(item[idxNoItem]);
      tempSheet.getRange('C' + r).setValue(item[idxSatuan]);
      tempSheet.getRange('B' + r).setValue(item[idxJumlah]);
      tempSheet.getRange('I' + r).setValue(nilaiTotalHarga); 
      tempSheet.getRange('K' + r).setValue(item[idxKet]);
    }
  });

  // Set Grand Total Harga
  tempSheet.getRange('I114').setValue(grandTotal).setNumberFormat('"Rp"#,##0.00');

  // --- LOGIKA SEMBUNYIKAN BARIS (HIDE ROWS) ---
  Logger.log("Menyembunyikan baris barang yang kosong...");
  const checkRange = tempSheet.getRange("D13:D113").getValues();
  for (let i = 0; i < checkRange.length; i++) {
    // Jika kolom Nama Barang (D) kosong, sembunyikan barisnya
    if (!checkRange[i][0]) {
      tempSheet.hideRows(13 + i);
    }
  }

  // --- TANDA TANGAN ---
  Logger.log("Menyisipkan tanda tangan...");
  insertImageTUG8ToCell(tempSheet, mainData["TTD Pemeriksa"], 'H120:I120', 100);
  insertImageTUG8ToCell(tempSheet, mainData["TTD Penerima"], 'J120:K120', 100);
  insertImageTUG8ToCell(tempSheet, mainData["TTD Verifikasi"], 'E120:G120', 100);
  insertImageTUG8ToCell(tempSheet, mainData["TTD Approval"], 'A120:D120', 100);

  // --- EXPORT ---
  Logger.log("Mengekspor file ke PDF...");
  const url = exportSheetTUG8ToPdf(tempSS, tempSheet);
  
  tempFile.setTrashed(true); // Hapus file temporary spreadsheet
  return url;
}

function insertImageTUG8ToCell(sheet, url, rangeAddress, height) {
  if (!url || !url.includes("http")) {
    Logger.log("Skip TTD: URL tidak valid.");
    return;
  }
  try {
    const fileId = url.match(/[-\w]{25,}/);
    if (!fileId) return;
    const blob = DriveApp.getFileById(fileId[0]).getBlob();
    const range = sheet.getRange(rangeAddress);
    sheet.insertImage(blob, range.getColumn(), range.getRow())
         .setHeight(height)
         .setWidth(height * 1.5);
  } catch (e) { Logger.log("Gagal insert gambar ke " + rangeAddress + ": " + e.message); }
}

function exportSheetTUG8ToPdf(ss, sheet) {
  const token = ScriptApp.getOAuthToken();
  const url = `https://docs.google.com/spreadsheets/d/${ss.getId()}/export?` + 
              `format=pdf&size=A4&portrait=false&landscape=true&fitw=true` +
              `&sheetnames=false&printtitle=false&pagenumbers=false&gridlines=false` +
              `&fzr=false&gid=${sheet.getSheetId()}` +
              `&top_margin=0.39&bottom_margin=0.3&left_margin=0.3&right_margin=0.3`;
              
  const res = UrlFetchApp.fetch(url, { headers: { 'Authorization': 'Bearer ' + token }, muteHttpExceptions: true });
  
  if (res.getResponseCode() !== 200) {
    Logger.log("Gagal Export PDF. Error Code: " + res.getResponseCode());
    return null;
  }

  const rawName = sheet.getRange('A5').getValue().toString().replace(/[/\\?%*:|"<>]/g, '-');
  const filename = `TUG8_${rawName}.pdf`;
  
  const folder = DriveApp.getFolderById(DEST_FOLDER_ID_TUG8);
  const pdfFile = folder.createFile(res.getBlob().setName(filename));
  return pdfFile.getUrl();
}

/**************************************
 * KIRIM WA (Dinamis berdasarkan Gudang ke personal & Group)
 **************************************/
function sendWhatsAppTUG8WithGroup(data, pdfUrl) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const picSheet = ss.getSheetByName("Database PIC Gudang");
  
  if (!picSheet) {
    Logger.log("Error: Sheet 'Database PIC Gudang' tidak ditemukan.");
    return;
  }

  const picValues = picSheet.getDataRange().getValues();
  const picHeader = picValues[0];
  
  // Ambil Index Kolom
  const colGudangDb = picHeader.indexOf("Gudang");
  const colNoHP = picHeader.indexOf("No HP");
  const colPICName = picHeader.indexOf("PIC Gudang");
  const colWAG = picHeader.indexOf("WAG"); // Kolom D di gambar Boss
  const tglRaw = new Date(data["Tanggal Transfer"]);
  const tahun = Utilities.formatDate(tglRaw, "GMT+8", "yyyy");
  const gudangDicari = data["Dari Gudang"];
  let penerimaList = [];
  let grupList = []; // Untuk menampung nama grup unik

  // 1. SCAN DATABASE UNTUK MENCARI PIC DAN GRUP
  for (let i = 1; i < picValues.length; i++) {
    if (String(picValues[i][colGudangDb]).trim() === String(gudangDicari).trim()) {
      
      let namaGrup = picValues[i][colWAG];

      // LOGIKA BARU:
      // Jika kolom WAG ada isinya, kita prioritaskan grup
      if (namaGrup && namaGrup.trim() !== "") {
        if (grupList.indexOf(namaGrup) === -1) {
          grupList.push(namaGrup);
        }
        // Skip kirim personal untuk baris ini karena sudah masuk grup
        Logger.log(`Gudang ${gudangDicari}: Ada grup (${namaGrup}), lewati kirim personal.`);
      } 
      // Jika WAG KOSONG, baru masukkan ke daftar personal
      else if (picValues[i][colNoHP]) {
        penerimaList.push({
          nomor: picValues[i][colNoHP].toString(),
          picName: picValues[i][colPICName]
        });
      }
    }
  }

  if (penerimaList.length === 0 && grupList.length === 0) {
    Logger.log("Warning: Tidak ada PIC atau Grup ditemukan untuk: " + gudangDicari);
    return; 
  }

  // --- Persiapan Pesan ---
  const now = new Date();
  const hour = now.getHours();
  let salam = (hour < 11) ? "Selamat Pagi" : (hour < 15) ? "Selamat Siang" : (hour < 18) ? "Selamat Sore" : "Selamat Malam";

  // Ambil data tanggal dari rowData
  let tanggalRaw = data["Tanggal Transfer"] || data["Tanggal"] || "-";
  
  // PANGGIL FUNGSI UTILITY MILIK BOSS
  // Ini akan menghasilkan: "Jumat, 15 Mei 2026" (Sesuai tgl yang diinput)
  const tanggalKirim = formatTanggalIndonesiaFull(tanggalRaw);
  const noFullPesan = `${data["NoTUG8"].toString().padStart(3, '0')}/TUG-8/UPKAL2/PLNND/${tahun}`;
  const baseMessage = `*TUG-8 FORM PEMAKAIAN BARANG*

${salam} Bapak/Ibu, terlampir TUG-8 Transfer Barang dari *${gudangDicari}*:
- Nomor : ${noFullPesan}
- Unit : ${data["Dikeluarkan Ke"] || "-"}
- Penerima : ${data["Penerima"] || "-"}
- Tanggal : ${tanggalKirim}
- Link PDF : ${pdfUrl}
- Foto Serah Terima : ${data["Foto Barang"] || "-"}

Terima Kasih.
TTD
*TIM LOGISTIK UPKAL2*`;

  // 2. EKSEKUSI KIRIM KE PERSONAL (API SEND)
  penerimaList.forEach(penerima => {
    const cleanNumber = penerima.nomor.replace(/\D/g, '');
    if (!cleanNumber) return;

    const payload = { 
      device_id: WA_DEVICE_IDTUG8, // Pastikan variabel global ini sudah ada
      number: cleanNumber, 
      message: baseMessage.replace("Bapak/Ibu", "Bapak/Ibu " + penerima.picName) 
    };

    try {
      UrlFetchApp.fetch("https://app.whacenter.com/api/send", {
        method: 'post',
        contentType: 'application/json',
        payload: JSON.stringify(payload),
        muteHttpExceptions: true
      });
    } catch (err) {
      Logger.log(`Error Personal: ${err.message}`);
    }
  });

  // 3. EKSEKUSI KIRIM KE GRUP (API SENDGROUP)
  grupList.forEach(namaGrup => {
    const groupPayload = {
      device_id: WA_DEVICE_IDTUG8,
      group: namaGrup, // Menggunakan key 'group' sesuai YouTube
      message: baseMessage.replace("Bapak/Ibu", "Rekan-rekan " + namaGrup)
    };

    try {
      const resp = UrlFetchApp.fetch("https://app.whacenter.com/api/sendGroup", {
        method: 'post',
        contentType: 'application/json',
        payload: JSON.stringify(groupPayload),
        muteHttpExceptions: true
      });
      Logger.log(`WA Grup Terkirim ke ${namaGrup}: ` + resp.getContentText());
    } catch (err) {
      Logger.log(`Error Grup ${namaGrup}: ${err.message}`);
    }
  });
}

/**************************************
 * KIRIM WA Verifikasi & Approval
 **************************************/
function autoTriggerWATUG8() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName("TUG8");
  
  // 1. Ambil seluruh data sekaligus
  const fullData = sheet.getDataRange().getValues();
  const headers = fullData[0];
  
  // 2. Tentukan batasan baris (500 baris terakhir)
  const totalBaris = fullData.length;
  const limit = 500;
  // Start index: Total baris dikurangi limit, tapi jangan sampai kurang dari 1 (header)
  const startIndex = Math.max(1, totalBaris - limit); 

  const colNoTug = headers.indexOf("NoTUG8");
  const colStatus = headers.indexOf("Status WA");
  const processedTugs = new Set(); 

  // 3. Loop dimulai dari startIndex (500 baris terakhir)
  for (let i = startIndex; i < totalBaris; i++) {
    const noTug = fullData[i][colNoTug];
    const statusSekarang = fullData[i][colStatus];

    // SKIP CEPAT: Jika NoTug kosong, sudah diproses, atau sudah Selesai
    if (!noTug || processedTugs.has(noTug) || statusSekarang === "Done / Selesai") {
      continue; 
    }
    
    const rowIndex = i + 1;
    
    // Oper 'fullData' agar fungsi pemroses tidak perlu baca sheet lagi
    prosesKirimWAByRowTUG8(sheet, headers, rowIndex, false, fullData); 
    
    processedTugs.add(noTug); 
  }
}

function triggerPesanApprovalTUG8(rowId) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName("TUG8");
  const data = sheet.getDataRange().getValues();
  const headers = data[0];
  
  const rowIndex = parseInt(rowId);
  const colNoTug = headers.indexOf("NoTUG8");
  const targetNoTug = data[rowIndex - 1][colNoTug];

  // Cari baris pertama (Anchor)
  let anchorRowIndex = rowIndex; 
  for (let i = 1; i < data.length; i++) {
    if (data[i][colNoTug] === targetNoTug) {
      anchorRowIndex = i + 1;
      break; 
    }
  }

  // Gunakan anchorRowIndex di sini
  return prosesKirimWAByRowTUG8(sheet, headers, anchorRowIndex, true, data);
}

function prosesKirimWAByRowTUG8(sheet, headers, rowIndex, isManual = false, allData = null) {
  const data = allData || sheet.getDataRange().getValues(); 
  const rowData = data[rowIndex - 1];
  
  const col = {
    noTug: headers.indexOf("NoTUG8"),
    namaBarang: headers.indexOf("Nama Barang"),
    ttdPemeriksa: headers.indexOf("TTD Pemeriksa"),
    ttdPenerima: headers.indexOf("TTD Penerima"),
    ttdVerifikasi: headers.indexOf("TTD Verifikasi"),
    ttdApproval: headers.indexOf("TTD Approval"),
    fotoBarang: headers.indexOf("Foto Barang"),
    mengetahui: headers.indexOf("Mengetahui"),
    statusWA: headers.indexOf("Status WA")
  };

  const noTugTarget = rowData[col.noTug];
  if (!noTugTarget) return "Nomor TUG tidak ditemukan.";

  const rowsWithSameTug = [];
  const daftarBarang = [];
  
  // Looping ini sekarang cepat karena data sudah ada di variabel (memori), bukan ambil dari sheet lagi
  for (let i = 1; i < data.length; i++) {
    if (data[i][col.noTug] === noTugTarget) {
      rowsWithSameTug.push(i + 1);
      daftarBarang.push("- " + data[i][col.namaBarang]);
    }
  }

  const listBarangText = daftarBarang.join("\n");
  const currentStatus = rowData[col.statusWA] || "";

  // 1. Logika AUTO-DONE
  if (rowData[col.ttdPenerima] && rowData[col.ttdVerifikasi] && rowData[col.ttdApproval]) {
    if (currentStatus !== "Done / Selesai") {
      updateStatusGroup(sheet, rowsWithSameTug, col.statusWA + 1, "Done / Selesai");
    }
    return "Status Done / Selesai";
  }

  // 2. Logika VERIFIKATOR
  if (rowData[col.ttdPemeriksa] && rowData[col.ttdPenerima] && rowData[col.fotoBarang] && !rowData[col.ttdVerifikasi]) {
    if (currentStatus !== "Sent to Verifikator" || isManual) {
      const scriptUrl = getScriptUrl(); 
      // Link tetap mengarah ke baris pertama/utama sebagai referensi
      const linkVerif = `${scriptUrl}?action=externalTTD&id=${rowIndex}&role=verifikasi&type=TUG8`;
      const pesan = `*NOTIFIKASI VERIFIKASI TUG8*\n\nHalo Verifikator, mohon verifikasi dokumen:\n\nNo TUG: *${noTugTarget}*\nItem:\n${listBarangText}\n\nLink: ${linkVerif}`;
      
      kirimWATUG8("6282251492211", pesan);
      updateStatusGroup(sheet, rowsWithSameTug, col.statusWA + 1, "Sent to Verifikator");
      return "Berhasil Terkirim ke Verifikator (Group)";
    }
  }

  // 3. Logika APPROVAL
  else if (rowData[col.ttdPenerima] && rowData[col.ttdVerifikasi] && rowData[col.fotoBarang] && !rowData[col.ttdApproval]) {
    if (currentStatus !== "Sent to Approval" || isManual) {
      const noHPManager = cariNoHPManagerTUG8(rowData[col.mengetahui]);
      if (noHPManager) {
        const scriptUrl = getScriptUrl();
        const linkApprove = `${scriptUrl}?action=externalTTD&id=${rowIndex}&role=approval&type=TUG8`;
        const pesan = `*NOTIFIKASI APPROVAL TUG8*\n\nYth. ${rowData[col.mengetahui]},\nMohon Approval dokumen:\n\nNo TUG: *${noTugTarget}*\nItem:\n${listBarangText}\n\nLink: ${linkApprove}`;
        
        kirimWATUG8(noHPManager, pesan);
        updateStatusGroup(sheet, rowsWithSameTug, col.statusWA + 1, "Sent to Approval");
        return "Berhasil Terkirim ke Approval (" + rowData[col.mengetahui] + ")";
      } else {
        if (isManual) throw new Error("No HP Manager '" + rowData[col.mengetahui] + "' tidak ditemukan!");
      }
    }
  }

  return "Sudah pernah dikirim / Syarat TTD belum lengkap.";
}

// Fungsi pembantu untuk update status ke semua baris yang satu No TUG
function updateStatusGroup(sheet, rowIndices, colIndex, statusText) {
  rowIndices.forEach(idx => {
    sheet.getRange(idx, colIndex).setValue(statusText);
  });
}

function cariNoHPManagerTUG8(namaMengetahui) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheetManager = ss.getSheetByName("Database Manager");
  if (!sheetManager) return null;

  const data = sheetManager.getDataRange().getValues();
  const headers = data[0];
  const colMengetahui = headers.indexOf("Mengetahui");
  const colNoHP = headers.indexOf("No. HP");

  for (let i = 1; i < data.length; i++) {
    if (data[i][colMengetahui].toString().trim() === namaMengetahui.toString().trim()) {
      let no = data[i][colNoHP].toString().replace(/\D/g, '');
      if (no.startsWith('0')) no = '62' + no.slice(1);
      return no;
    }
  }
  return null;
}

function kirimWATUG8(nomor, pesan) {
  const url = "https://app.whacenter.com/api/send";
  const payload = {
    device_id: "b4fe5446106e27f64816488fa45a6b08", // Device ID Boss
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
    UrlFetchApp.fetch(url, options);
    Logger.log("WA Terkirim ke: " + nomor);
  } catch (e) {
    Logger.log("Gagal kirim WA: " + e.message);
  }
}