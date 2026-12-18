/**************************************
 * KONFIGURASI GLOBAL
 **************************************/
const TEMPLATE_SPREADSHEET_ID_TUG10 = '1A196yy6b3fdV2gOV3ubMlIvvTvxQ9d_0CpMABcwMzaA'; 
const DEST_FOLDER_PDF_TUG10 = '1eUfftzLcZ5YFMuRoUAQm3s6CKyoA4Pjh'; 
const INPUT_SHEET_NAME_TUG10 = 'TUG10';
const TEMPLATE_SHEET_NAME_TUG10 = 'TUG-10';
const WA_DEVICE_ID_TUG10 = 'b4fe5446106e27f64816488fa45a6b08';

/**************************************
 * PROSES UTAMA
 **************************************/
function processDataTug10() {
  const lockTug10 = LockService.getScriptLock();
  
  // GANTI SATPAM: Tunggu sampai 20 detik (20000 ms) jika ada proses lain
  try {
    Logger.log("Mencoba masuk ke sistem TUG10, menunggu antrean (max 20 detik)...");
    lockTug10.waitLock(20000); 
    Logger.log("Akses diberikan. Memulai proses TUG10...");
  } catch (e) {
    Logger.log("Sudah menunggu 20 detik tapi antrean TUG10 masih penuh. Skip untuk keamanan data.");
    return;
  }

  const ssTug10 = SpreadsheetApp.getActiveSpreadsheet();
  const sheetTug10 = ssTug10.getSheetByName(INPUT_SHEET_NAME_TUG10);
  if (!sheetTug10) { 
    Logger.log("Error: Sheet '" + INPUT_SHEET_NAME_TUG10 + "' tidak ditemukan!");
    lockTug10.releaseLock(); 
    return; 
  }

  const dataTug10 = sheetTug10.getDataRange().getValues();
  const headersTug10 = dataTug10[0].map(h => h.toString().trim());
  
  const colLinkTug10 = headersTug10.indexOf("URL PDF TUG-10") + 1;
  const colStatusWATug10 = headersTug10.indexOf("Status Wa") + 1;
  const colNoTugTug10 = headersTug10.indexOf("NoTUG10");

  if (colLinkTug10 <= 0 || colNoTugTug10 < 0) {
    Logger.log("Error: Header TUG10 tidak ditemukan. Cek GSheet!");
    lockTug10.releaseLock();
    return;
  }

  const sudahDiprosesTug10 = new Set();
  let countProsesTug10 = 0;
  const MAX_BATCH_TUG10 = 3; 

  for (let i = 1; i < dataTug10.length; i++) {
    if (countProsesTug10 >= MAX_BATCH_TUG10) break;

    const checkCurrentLinkTug10 = sheetTug10.getRange(i + 1, colLinkTug10).getValue();
    const noTugAktifTug10 = dataTug10[i][colNoTugTug10];

    if (checkCurrentLinkTug10 || !noTugAktifTug10 || sudahDiprosesTug10.has(noTugAktifTug10.toString())) continue;

    const barisSamaTug10 = dataTug10.filter(r => r[colNoTugTug10].toString() === noTugAktifTug10.toString());
    const rowDataTug10 = {};
    headersTug10.forEach((h, j) => rowDataTug10[h] = dataTug10[i][j]);

    // Penyesuaian syarat kelengkapan sesuai header baru TUG10
    const syaratTerpenuhiTug10 = 
      rowDataTug10["Mengetahui"] && rowDataTug10["Jabatan"] && 
      rowDataTug10["TTD Pemeriksa"] && rowDataTug10["TTD Kepala Gudang"] && 
      rowDataTug10["TTD Approval"] && rowDataTug10["Foto Barang"];

    if (!syaratTerpenuhiTug10) {
      Logger.log(`NoTUG10 ${noTugAktifTug10} belum lengkap syaratnya.`);
      continue; 
    }

    try {
      // PROSES PDF
      const pdfUrlTug10 = generateTug10FromSheetTug10(rowDataTug10, barisSamaTug10, headersTug10);
      
      if (pdfUrlTug10) {
        for (let k = 1; k < dataTug10.length; k++) {
          if (dataTug10[k][colNoTugTug10].toString() === noTugAktifTug10.toString()) {
            sheetTug10.getRange(k + 1, colLinkTug10).setValue(pdfUrlTug10);
            sheetTug10.getRange(k + 1, colStatusWATug10).setValue("WA Terkirim " + Utilities.formatDate(new Date(), "GMT+8", "HH:mm"));
          }
        }
        
        // KIRIM WA DENGAN NOMOR FORMAT BARU
        sendWhatsAppTUG10WithGroupTug10(rowDataTug10, pdfUrlTug10);
        
        sudahDiprosesTug10.add(noTugAktifTug10.toString());
        countProsesTug10++;
        SpreadsheetApp.flush(); 
      }
    } catch (err) {
      Logger.log("Gagal proses NoTUG10 " + noTugAktifTug10 + " : " + err.message);
    }
  }

  lockTug10.releaseLock(); // Pastikan kunci dilepas agar antrean berikutnya bisa masuk
  Logger.log("Siklus TUG10 selesai.");
}

/**************************************
 * BUAT PDF TUG10
 **************************************/
function generateTug10FromSheetTug10(mainDataTug10, itemsTug10, headersTug10) {
  Logger.log("Menyalin template untuk PDF NoTUG10: " + mainDataTug10["NoTUG10"]);
  const tempFileTug10 = DriveApp.getFileById(TEMPLATE_SPREADSHEET_ID_TUG10).makeCopy("TEMP_TUG10_" + mainDataTug10["NoTUG10"]);
  const tempSSTug10 = SpreadsheetApp.openById(tempFileTug10.getId());
  const tempSheetTug10 = tempSSTug10.getSheetByName(TEMPLATE_SHEET_NAME_TUG10);

  // --- PEMETAAN HEADER TUG10 ---
  const tglRawTug10 = mainDataTug10["Tanggal Return"] || "-";
  const tglIndoTug10 = formatTanggalIndonesiaFullTug10(tglRawTug10); 

  let tahunTug10 = new Date().getFullYear();
  if (tglRawTug10 instanceof Date && !isNaN(tglRawTug10.getTime())) {
    tahunTug10 = tglRawTug10.getFullYear();
  } else if (tglRawTug10 && tglRawTug10.toString().includes("/")) {
    const parts = tglRawTug10.toString().split(" ")[0].split("/");
    if (parts.length === 3) tahunTug10 = parts[2];
  }

  const noFullTug10 = `Nomor : ${mainDataTug10["NoTUG10"].toString().padStart(3, '0')}/TUG-10/UPKAL2/PLNND/${tahunTug10}`;

  tempSheetTug10.getRange('A5').setValue(noFullTug10);
  tempSheetTug10.getRange('G116').setValue(tglIndoTug10); // <-- Sekarang sel G116 sudah berformat Indonesia penuh!
  tempSheetTug10.getRange('C7').setValue(mainDataTug10["Diterima Gudang"]);
  tempSheetTug10.getRange('C8').setValue(mainDataTug10["Pekerjaan"]);
  tempSheetTug10.getRange('G9').setValue(mainDataTug10["Fungsi"]);
  tempSheetTug10.getRange('G7').setValue(mainDataTug10["Unit"]);
  tempSheetTug10.getRange('F125').setValue(mainDataTug10["Diperiksa oleh"]);
  tempSheetTug10.getRange('A125').setValue(mainDataTug10["Mengetahui"]);
  tempSheetTug10.getRange('A119').setValue(mainDataTug10["Jabatan"]);

  // --- PEMETAAN LIST BARANG TUG10 ---
  let grandTotalTug10 = 0; 
  const idxNamaBarangTug10 = headersTug10.indexOf("Nama Barang");
  const idxNoItemTug10 = headersTug10.indexOf("No Item");
  const idxSatuanTug10 = headersTug10.indexOf("Satuan");
  const idxJumlahTug10 = headersTug10.indexOf("Jumlah");
  const idxKondisiTug10 = headersTug10.indexOf("Kondisi");

  Logger.log("Mengisi tabel barang TUG10...");
  itemsTug10.forEach((itemTug10, idxTug10) => {
    let rTug10 = 13 + idxTug10; // Baris dimulai dari baris 13 di template
    if (rTug10 <= 113) {
      tempSheetTug10.getRange('A' + rTug10).setValue(idxTug10 + 1);
      tempSheetTug10.getRange('D' + rTug10).setValue(itemTug10[idxNamaBarangTug10]);
      tempSheetTug10.getRange('F' + rTug10).setValue(itemTug10[idxNoItemTug10]);
      tempSheetTug10.getRange('C' + rTug10).setValue(itemTug10[idxSatuanTug10]);
      tempSheetTug10.getRange('B' + rTug10).setValue(itemTug10[idxJumlahTug10]);
      tempSheetTug10.getRange('G' + rTug10).setValue(itemTug10[idxKondisiTug10]);
    }
  });

  // --- OPTIMASI LOGIKA SEMBUNYIKAN BARIS ---
  Logger.log("Menyembunyikan baris barang yang kosong sekaligus...");
  const checkRangeTug10 = tempSheetTug10.getRange("D13:D113").getValues();
  let startHideRowTug10 = null;
  let rowCountToHideTug10 = 0;

  for (let i = 0; i < checkRangeTug10.length; i++) {
    const isRowEmptyTug10 = !checkRangeTug10[i][0];
    const currentRowTug10 = 13 + i;

    if (isRowEmptyTug10) {
      if (startHideRowTug10 === null) {
        startHideRowTug10 = currentRowTug10;
      }
      rowCountToHideTug10++;
    } else {
      if (startHideRowTug10 !== null) {
        tempSheetTug10.hideRows(startHideRowTug10, rowCountToHideTug10);
        startHideRowTug10 = null;
        rowCountToHideTug10 = 0;
      }
    }
  }
  if (startHideRowTug10 !== null) {
    tempSheetTug10.hideRows(startHideRowTug10, rowCountToHideTug10);
  }

  // --- TANDA TANGAN ---
  Logger.log("Menyisipkan tanda tangan TUG10...");
  insertImageToCellTug10(tempSheetTug10, mainDataTug10["TTD Pemeriksa"], 'F120:G120', 100);
  insertImageToCellTug10(tempSheetTug10, mainDataTug10["TTD Kepala Gudang"], 'E120:E120', 100);
  insertImageToCellTug10(tempSheetTug10, mainDataTug10["TTD Approval"], 'A120:D120', 100);

  // --- EXPORT ---
  Logger.log("Mengekspor file ke PDF TUG10...");
  const urlTug10 = exportSheetToPdfTug10(tempSSTug10, tempSheetTug10);
  
  tempFileTug10.setTrashed(true); // Hapus file temporary spreadsheet
  return urlTug10;
}

/**************************************
 * KIRIM WA TUG10
 **************************************/
function sendWhatsAppTUG10WithGroupTug10(dataTug10, pdfUrlTug10) {
  const ssTug10 = SpreadsheetApp.getActiveSpreadsheet();
  const picSheetTug10 = ssTug10.getSheetByName("Database PIC Gudang");
  
  if (!picSheetTug10) {
    Logger.log("Error: Sheet 'Database PIC Gudang' tidak ditemukan.");
    return;
  }

  const picValuesTug10 = picSheetTug10.getDataRange().getValues();
  const picHeaderTug10 = picValuesTug10[0];
  
  const colGudangDbTug10 = picHeaderTug10.indexOf("Gudang");
  const colNoHPTug10 = picHeaderTug10.indexOf("No HP");
  const colPICNameTug10 = picHeaderTug10.indexOf("PIC Gudang");
  const colWAGTug10 = picHeaderTug10.indexOf("WAG"); 
  const tglRawTug10 = new Date(dataTug10["Tanggal Return"]);
  const tahunTug10 = Utilities.formatDate(tglRawTug10, "GMT+8", "yyyy");
  const gudangDicariTug10 = dataTug10["Diterima Gudang"];
  let penerimaListTug10 = [];
  let grupListTug10 = []; 

  for (let i = 1; i < picValuesTug10.length; i++) {
    if (String(picValuesTug10[i][colGudangDbTug10]).trim() === String(gudangDicariTug10).trim()) {
      let namaGrupTug10 = picValuesTug10[i][colWAGTug10];

      if (namaGrupTug10 && namaGrupTug10.trim() !== "") {
        if (grupListTug10.indexOf(namaGrupTug10) === -1) {
          grupListTug10.push(namaGrupTug10);
        }
        Logger.log(`Gudang ${gudangDicariTug10}: Ada grup (${namaGrupTug10}), lewati kirim personal.`);
      } 
      else if (picValuesTug10[i][colNoHPTug10]) {
        penerimaListTug10.push({
          nomor: picValuesTug10[i][colNoHPTug10].toString(),
          picName: picValuesTug10[i][colPICNameTug10]
        });
      }
    }
  }

  if (penerimaListTug10.length === 0 && grupListTug10.length === 0) {
    Logger.log("Warning: Tidak ada PIC atau Grup ditemukan untuk: " + gudangDicariTug10);
    return; 
  }

  const nowTug10 = new Date();
  const hourTug10 = nowTug10.getHours();
  let salamTug10 = (hourTug10 < 11) ? "Selamat Pagi" : (hourTug10 < 15) ? "Selamat Siang" : (hourTug10 < 18) ? "Selamat Sore" : "Selamat Malam";

  let tanggalRawTug10 = dataTug10["Tanggal Return"] || "-";
  const tanggalKirimTug10 = formatTanggalIndonesiaFullTug10(tanggalRawTug10);
  const noFullPesanTug10 = `${dataTug10["NoTUG10"].toString().padStart(3, '0')}/TUG-10/UPKAL2/PLNND/${tahunTug10}`;
  
  const baseMessageTug10 = `*TUG-10 FORM RETURN BARANG*

${salamTug10} Bapak/Ibu, terlampir TUG-10 Return Barang dari *${gudangDicariTug10}*:
- Nomor : ${noFullPesanTug10}
- Unit : ${dataTug10["Unit"] || "-"}
- Diperiksa Oleh : ${dataTug10["Diperiksa oleh"] || "-"}
- Tanggal Return : ${tanggalKirimTug10}
- Link PDF : ${pdfUrlTug10}
- Foto Serah Terima : ${dataTug10["Foto Barang"] || "-"}

Terima Kasih.
TTD
*TIM LOGISTIK UPKAL2*`;

  // 2. EKSEKUSI KIRIM KE PERSONAL
  penerimaListTug10.forEach(penerimaTug10 => {
    const cleanNumberTug10 = penerimaTug10.nomor.replace(/\D/g, '');
    if (!cleanNumberTug10) return;

    const payloadTug10 = { 
      device_id: WA_DEVICE_ID_TUG10, 
      number: cleanNumberTug10, 
      message: baseMessageTug10.replace("Bapak/Ibu", "Bapak/Ibu " + penerimaTug10.picName) 
    };

    try {
      UrlFetchApp.fetch("https://app.whacenter.com/api/send", {
        method: 'post',
        contentType: 'application/json',
        payload: JSON.stringify(payloadTug10),
        muteHttpExceptions: true
      });
    } catch (err) {
      Logger.log(`Error Personal TUG10: ${err.message}`);
    }
  });

  // 3. EKSEKUSI KIRIM KE GRUP
  grupListTug10.forEach(namaGrupTug10 => {
    const groupPayloadTug10 = {
      device_id: WA_DEVICE_ID_TUG10,
      group: namaGrupTug10, 
      message: baseMessageTug10.replace("Bapak/Ibu", "Rekan-rekan " + namaGrupTug10)
    };

    try {
      const respTug10 = UrlFetchApp.fetch("https://app.whacenter.com/api/sendGroup", {
        method: 'post',
        contentType: 'application/json',
        payload: JSON.stringify(groupPayloadTug10),
        muteHttpExceptions: true
      });
      Logger.log(`WA Grup TUG10 Terkirim ke ${namaGrupTug10}: ` + respTug10.getContentText());
    } catch (err) {
      Logger.log(`Error Grup TUG10 ${namaGrupTug10}: ${err.message}`);
    }
  });
}

/**************************************
 * KIRIM WA Verifikasi & Approval TUG10
 **************************************/
function autoTriggerWATug10() {
  const ssTug10 = SpreadsheetApp.getActiveSpreadsheet();
  const sheetTug10 = ssTug10.getSheetByName("TUG10");
  
  const fullDataTug10 = sheetTug10.getDataRange().getValues();
  const headersTug10 = fullDataTug10[0];
  
  const totalBarisTug10 = fullDataTug10.length;
  const limitTug10 = 500;
  const startIndexTug10 = Math.max(1, totalBarisTug10 - limitTug10); 

  const colNoTugTug10 = headersTug10.indexOf("NoTUG10");
  const colStatusTug10 = headersTug10.indexOf("Status Wa");
  const processedTugsTug10 = new Set(); 

  for (let i = startIndexTug10; i < totalBarisTug10; i++) {
    const noTugTug10 = fullDataTug10[i][colNoTugTug10];
    const statusSekarangTug10 = fullDataTug10[i][colStatusTug10];

    if (!noTugTug10 || processedTugsTug10.has(noTugTug10) || statusSekarangTug10 === "Done / Selesai") {
      continue; 
    }
    
    const rowIndexTug10 = i + 1;
    prosesKirimWAByRowTug10(sheetTug10, headersTug10, rowIndexTug10, false, fullDataTug10); 
    processedTugsTug10.add(noTugTug10); 
  }
}

function triggerPesanApprovalTug10(rowIdTug10) {
  const ssTug10 = SpreadsheetApp.getActiveSpreadsheet();
  const sheetTug10 = ssTug10.getSheetByName("TUG10");
  const dataTug10 = sheetTug10.getDataRange().getValues();
  const headersTug10 = dataTug10[0];
  
  const rowIndexTug10 = parseInt(rowIdTug10);
  const colNoTugTug10 = headersTug10.indexOf("NoTUG10");
  const targetNoTugTug10 = dataTug10[rowIndexTug10 - 1][colNoTugTug10];

  let anchorRowIndexTug10 = rowIndexTug10; 
  for (let i = 1; i < dataTug10.length; i++) {
    if (dataTug10[i][colNoTugTug10] === targetNoTugTug10) {
      anchorRowIndexTug10 = i + 1;
      break; 
    }
  }

  return prosesKirimWAByRowTug10(sheetTug10, headersTug10, anchorRowIndexTug10, true, dataTug10);
}

function prosesKirimWAByRowTug10(sheetTug10, headersTug10, rowIndexTug10, isManualTug10 = false, allDataTug10 = null) {
  const dataTug10 = allDataTug10 || sheetTug10.getDataRange().getValues(); 
  const rowDataTug10 = dataTug10[rowIndexTug10 - 1];
  
  const colTug10 = {
    noTug: headersTug10.indexOf("NoTUG10"),
    namaBarang: headersTug10.indexOf("Nama Barang"),
    ttdPemeriksa: headersTug10.indexOf("TTD Pemeriksa"),
    ttdKepalaGudang: headersTug10.indexOf("TTD Kepala Gudang"),
    ttdApproval: headersTug10.indexOf("TTD Approval"),
    fotoBarang: headersTug10.indexOf("Foto Barang"),
    mengetahui: headersTug10.indexOf("Mengetahui"),
    statusWA: headersTug10.indexOf("Status Wa")
  };

  const noTugTargetTug10 = rowDataTug10[colTug10.noTug];
  if (!noTugTargetTug10) return "Nomor TUG10 tidak ditemukan.";

  const rowsWithSameTugTug10 = [];
  const daftarBarangTug10 = [];
  
  for (let i = 1; i < dataTug10.length; i++) {
    if (dataTug10[i][colTug10.noTug] === noTugTargetTug10) {
      rowsWithSameTugTug10.push(i + 1);
      daftarBarangTug10.push("- " + dataTug10[i][colTug10.namaBarang]);
    }
  }

  const listBarangTextTug10 = daftarBarangTug10.join("\n");
  const currentStatusTug10 = rowDataTug10[colTug10.statusWA] || "";

  // 1. Logika AUTO-DONE
  if (rowDataTug10[colTug10.ttdPemeriksa] && rowDataTug10[colTug10.ttdKepalaGudang] && rowDataTug10[colTug10.ttdApproval]) {
    if (currentStatusTug10 !== "Done / Selesai") {
      updateStatusGroupTug10(sheetTug10, rowsWithSameTugTug10, colTug10.statusWA + 1, "Done / Selesai");
    }
    return "Status Done / Selesai";
  }

  // 2. Logika VERIFIKATOR / PEMERIKSA (Kirim Notifikasi ke Kepala Gudang jika Pemeriksa sudah TTD)
  if (rowDataTug10[colTug10.ttdPemeriksa] && rowDataTug10[colTug10.fotoBarang] && !rowDataTug10[colTug10.ttdKepalaGudang]) {
    if (currentStatusTug10 !== "Sent to Verifikator" || isManualTug10) {
      const scriptUrlTug10 = getScriptUrl(); 
      const linkVerifTug10 = `${scriptUrlTug10}?action=externalTTD&id=${rowIndexTug10}&role=verifikasi&type=TUG10`;
      const pesanTug10 = `*NOTIFIKASI VERIFIKASI TUG10*\n\nHalo Kepala Gudang, mohon verifikasi dokumen return:\n\nNo TUG: *${noTugTargetTug10}*\nItem:\n${listBarangTextTug10}\n\nLink: ${linkVerifTug10}`;
      
      kirimWATug10("6282251492211", pesanTug10);
      updateStatusGroupTug10(sheetTug10, rowsWithSameTugTug10, colTug10.statusWA + 1, "Sent to Verifikator");
      return "Berhasil Terkirim ke Kepala Gudang (Verifikator)";
    }
  }

  // 3. Logika APPROVAL
  else if (rowDataTug10[colTug10.ttdPemeriksa] && rowDataTug10[colTug10.ttdKepalaGudang] && rowDataTug10[colTug10.fotoBarang] && !rowDataTug10[colTug10.ttdApproval]) {
    if (currentStatusTug10 !== "Sent to Approval" || isManualTug10) {
      const noHPManagerTug10 = cariNoHPManagerTug10(rowDataTug10[colTug10.mengetahui]);
      if (noHPManagerTug10) {
        const scriptUrlTug10 = getScriptUrl();
        const linkApproveTug10 = `${scriptUrlTug10}?action=externalTTD&id=${rowIndexTug10}&role=approval&type=TUG10`;
        const pesanTug10 = `*NOTIFIKASI APPROVAL TUG10*\n\nYth. ${rowDataTug10[colTug10.mengetahui]},\nMohon Approval dokumen return:\n\nNo TUG: *${noTugTargetTug10}*\nItem:\n${listBarangTextTug10}\n\nLink: ${linkApproveTug10}`;
        
        kirimWATug10(noHPManagerTug10, pesanTug10);
        updateStatusGroupTug10(sheetTug10, rowsWithSameTugTug10, colTug10.statusWA + 1, "Sent to Approval");
        return "Berhasil Terkirim ke Approval (" + rowDataTug10[colTug10.mengetahui] + ")";
      } else {
        if (isManualTug10) throw new Error("No HP Manager '" + rowDataTug10[colTug10.mengetahui] + "' tidak ditemukan!");
      }
    }
  }

  return "Sudah pernah dikirim / Syarat TTD belum lengkap.";
}

function updateStatusGroupTug10(sheetTug10, rowIndicesTug10, colIndexTug10, statusTextTug10) {
  rowIndicesTug10.forEach(idxTug10 => {
    sheetTug10.getRange(idxTug10, colIndexTug10).setValue(statusTextTug10);
  });
}

function cariNoHPManagerTug10(namaMengetahuiTug10) {
  const ssTug10 = SpreadsheetApp.getActiveSpreadsheet();
  const sheetManagerTug10 = ssTug10.getSheetByName("Database Manager");
  if (!sheetManagerTug10) return null;

  const dataTug10 = sheetManagerTug10.getDataRange().getValues();
  const headersTug10 = dataTug10[0];
  const colMengetahuiTug10 = headersTug10.indexOf("Mengetahui");
  const colNoHPTug10 = headersTug10.indexOf("No. HP");

  for (let i = 1; i < dataTug10.length; i++) {
    if (dataTug10[i][colMengetahuiTug10].toString().trim() === namaMengetahuiTug10.toString().trim()) {
      let noTug10 = dataTug10[i][colNoHPTug10].toString().replace(/\D/g, '');
      if (noTug10.startsWith('0')) noTug10 = '62' + noTug10.slice(1);
      return noTug10;
    }
  }
  return null;
}

function kirimWATug10(nomorTug10, pesanTug10) {
  const urlTug10 = "https://app.whacenter.com/api/send";
  const payloadTug10 = {
    device_id: WA_DEVICE_ID_TUG10, 
    number: nomorTug10,
    message: pesanTug10
  };

  const optionsTug10 = {
    method: "post",
    contentType: "application/json",
    payload: JSON.stringify(payloadTug10),
    muteHttpExceptions: true
  };

  try {
    UrlFetchApp.fetch(urlTug10, optionsTug10);
    Logger.log("WA TUG10 Terkirim ke: " + nomorTug10);
  } catch (e) {
    Logger.log("Gagal kirim WA TUG10: " + e.message);
  }
}

/**************************************
 * UTILITIES TUG10
 **************************************/
function insertImageToCellTug10(sheetTug10, urlTug10, rangeAddressTug10, heightTug10) {
  if (!urlTug10 || !urlTug10.toString().includes("http")) {
    Logger.log("Skip TTD TUG10: URL tidak valid atau kosong.");
    return;
  }
  
  try {
    let blobTug10 = null;
    const urlStringTug10 = urlTug10.toString();

    // 1. KONDISI JIKA SUMBER DARI SUPABASE
    if (urlStringTug10.includes("supabase.co") || urlStringTug10.includes("storage/v1/object")) {
      Logger.log(`Mengunduh TTD dari Supabase untuk cell ${rangeAddressTug10}...`);
      const responseTug10 = UrlFetchApp.fetch(urlStringTug10, { muteHttpExceptions: true });
      if (responseTug10.getResponseCode() === 200) {
        blobTug10 = responseTug10.getBlob();
      } else {
        Logger.log(`Gagal download dari Supabase. Kode Status: ${responseTug10.getResponseCode()}`);
        return;
      }
    } 
    // 2. KONDISI JIKA SUMBER DARI GOOGLE DRIVE
    else {
      Logger.log(`Mengambil TTD dari Google Drive untuk cell ${rangeAddressTug10}...`);
      const fileIdTug10 = urlStringTug10.match(/[-\w]{25,}/);
      if (!fileIdTug10) {
        Logger.log("Format ID Google Drive tidak ditemukan pada URL.");
        return;
      }
      blobTug10 = DriveApp.getFileById(fileIdTug10[0]).getBlob();
    }

    // 3. PROSES INSERSi & PENGATURAN POSISI (AUTO CENTER HORIZONTAL)
    if (blobTug10) {
      const rangeTug10 = sheetTug10.getRange(rangeAddressTug10);
      const startColumn = rangeTug10.getColumn();
      const startRow = rangeTug10.getRow();
      
      // Masukkan gambar ke sheet
      const imgTug10 = sheetTug10.insertImage(blobTug10, startColumn, startRow);
      
      // Pertahankan rasio asli agar gambar tidak penyet/mleot
      const originalWidth = imgTug10.getWidth();
      const originalHeight = imgTug10.getHeight();
      const ratio = originalWidth / originalHeight;
      
      // Tinggi dikunci 100, lebar menyesuaikan proporsi gambar asli
      const newHeight = heightTug10;
      const newWidth = newHeight * ratio;
      imgTug10.setHeight(newHeight).setWidth(newWidth);
      
      // LOGIKA CENTER HORIZONTAL: Hitung total lebar semua kolom yang di-merge
      let totalRangeWidth = 0;
      const numCols = rangeTug10.getNumColumns();
      for (let c = 0; c < numCols; c++) {
        totalRangeWidth += sheetTug10.getColumnWidth(startColumn + c);
      }
      
      // Geser jangkar gambar ke tengah kolom hasil gabungan
      if (totalRangeWidth > newWidth) {
        const leftOffsetX = Math.round((totalRangeWidth - newWidth) / 2);
        imgTug10.setAnchorCellXOffset(leftOffsetX);
      }
      
      // Beri sedikit margin 5 pixel dari top agar tidak menempel garis cell atas
      imgTug10.setAnchorCellYOffset(5);

      Logger.log(`Berhasil menyisipkan TTD PROPORSIONAL & CENTER HORIZONTAL di ${rangeAddressTug10}`);
    }

  } catch (e) { 
    Logger.log("Gagal insert gambar ke " + rangeAddressTug10 + ": " + e.message); 
  }
}

function exportSheetToPdfTug10(ssTug10, sheetTug10) {
  const tokenTug10 = ScriptApp.getOAuthToken();
  const urlTug10 = `https://docs.google.com/spreadsheets/d/${ssTug10.getId()}/export?` + 
                `format=pdf&size=A4&portrait=false&landscape=true&fitw=true` +
                `&sheetnames=false&printtitle=false&pagenumbers=false&gridlines=false` +
                `&fzr=false&gid=${sheetTug10.getSheetId()}` +
                `&top_margin=0.39&bottom_margin=0.3&left_margin=0.3&right_margin=0.3`;
              
  const resTug10 = UrlFetchApp.fetch(urlTug10, { headers: { 'Authorization': 'Bearer ' + tokenTug10 }, muteHttpExceptions: true });
  
  if (resTug10.getResponseCode() !== 200) {
    Logger.log("Gagal Export PDF TUG10. Error Code: " + resTug10.getResponseCode());
    return null;
  }

  const rawNameTug10 = sheetTug10.getRange('A5').getValue().toString().replace(/[/\\?%*:|"<>]/g, '-');
  const filenameTug10 = `TUG10_${rawNameTug10}.pdf`;
  
  const folderTug10 = DriveApp.getFolderById(DEST_FOLDER_PDF_TUG10);
  const pdfFileTug10 = folderTug10.createFile(resTug10.getBlob().setName(filenameTug10));
  return pdfFileTug10.getUrl();
}

function escapeRegExpTug10(stringTug10) {
  return String(stringTug10).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function escapeTextForReplaceTug10(strTug10) {
  return String(strTug10).replace(/\\/g, "\\\\").replace(/\$/g, "\\$");
}

function findKeyInsensitiveTug10(dataTug10, candidatesTug10) {
  for (let cTug10 of candidatesTug10) {
    for (let kTug10 in dataTug10) {
      if (kTug10 && kTug10.toString().toLowerCase().replace(/\s/g, '') === cTug10.toString().toLowerCase().replace(/\s/g, '')) {
        return kTug10;
      }
    }
  }
  return null;
}

function dataHasKeyTug10(dataTug10, keyTug10) {
  return Object.keys(dataTug10).some(kTug10 => kTug10.toString().toLowerCase().replace(/\s/g, '') === keyTug10.toString().toLowerCase().replace(/\s/g, ''));
}

// Fungsi format tanggal bawaan Boss yang disesuaikan
function formatTanggalIndonesiaFullTug10(tglTug10) {
  let dateObjTug10 = null;
  if (tglTug10 instanceof Date && !isNaN(tglTug10.getTime())) {
    dateObjTug10 = tglTug10;
  }
  else if (typeof tglTug10 === "string" && tglTug10.trim() !== "") {
    const trimmedTug10 = tglTug10.trim();
    const partsTug10 = trimmedTug10.split(" ");
    const datePartTug10 = partsTug10[0].split("/"); 
    if (datePartTug10.length === 3) {
      const ddTug10 = parseInt(datePartTug10[0], 10);
      const mmTug10 = parseInt(datePartTug10[1], 10) - 1;
      const yyyyTug10 = parseInt(datePartTug10[2], 10);

      if (!isNaN(ddTug10) && !isNaN(mmTug10) && !isNaN(yyyyTug10)) {
        if (partsTug10[1]) {
          const timePartsTug10 = partsTug10[1].split(":").map(x => parseInt(x, 10) || 0);
          dateObjTug10 = new Date(yyyyTug10, mmTug10, ddTug10, timePartsTug10[0] || 0, timePartsTug10[1] || 0, timePartsTug10[2] || 0);
        } else {
          dateObjTug10 = new Date(yyyyTug10, mmTug10, ddTug10);
        }
      }
    }
    if (!dateObjTug10) {
      const isoDateTug10 = new Date(trimmedTug10);
      if (!isNaN(isoDateTug10.getTime())) dateObjTug10 = isoDateTug10;
    }
  }

  if (!dateObjTug10 || isNaN(dateObjTug10.getTime())) return tglTug10 || "-";

  const hariTug10 = ["Minggu","Senin","Selasa","Rabu","Kamis","Jum'at","Sabtu"];
  const bulanTug10 = ["Januari","Februari","Maret","April","Mei","Juni","Juli","Agustus","September","Oktober","November","Desember"];

  return `${hariTug10[dateObjTug10.getDay()]} , ${dateObjTug10.getDate()} ${bulanTug10[dateObjTug10.getMonth()]} ${dateObjTug10.getFullYear()}`;
}

function extractFileIdTug10(urlOrIdTug10) {
  if (!urlOrIdTug10) return null;
  if (/^[a-zA-Z0-9_-]{20,}$/.test(urlOrIdTug10)) return urlOrIdTug10;
  let matchTug10 = urlOrIdTug10.match(/[-\w]{25,}/);
  return matchTug10 ? matchTug10[0] : null;
}