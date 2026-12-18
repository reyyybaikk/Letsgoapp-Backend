/**
 * JALANKAN INI SATU KALI SAJA LEWAT EDITOR
 * Membuat 2 trigger mandiri yang berjalan setiap 1 menit ke gerbang masing-masing.
 */
function AKTIFKAN_SISTEM_TRIGGER() {
  // Bersihkan trigger lama terlebih dahulu agar tidak double
  MATIKAN_SISTEM_TRIGGER();
  
  // Trigger untuk kelompok 2 menit (Notifikasi WA)
  ScriptApp.newTrigger('gerbangFilter2Menit')
           .timeBased()
           .everyMinutes(1)
           .create();

  // Trigger untuk kelompok 3 menit (Proses Data)
  ScriptApp.newTrigger('gerbangFilter3Menit')
           .timeBased()
           .everyMinutes(1)
           .create();
           
  console.log("✅ SUKSES: 2 Trigger penyaring (2 menit & 3 menit) berhasil diaktifkan!");
}

/**
 * JALANKAN INI JIKA BOS INGIN MENGHENTIKAN SEMUA OTOMATISASI.
 */
function MATIKAN_SISTEM_TRIGGER() {
  var allTriggers = ScriptApp.getProjectTriggers();
  var targets = ['gerbangFilter2Menit', 'gerbangFilter3Menit'];
  var count = 0;
  
  for (var i = 0; i < allTriggers.length; i++) {
    if (targets.indexOf(allTriggers[i].getHandlerFunction()) !== -1) {
      ScriptApp.deleteTrigger(allTriggers[i]);
      count++;
    }
  }
  console.log("🗑️ BERSIH: Berhasil menghapus " + count + " trigger aktif.");
}


/**
 * =========================================================================
 * 2. GERBANG PENYARING (TERPISAH)
 * =========================================================================
 */

/**
 * Gerbang khusus untuk menyaring eksekusi TIAP 2 MENIT
 */
function gerbangFilter2Menit() {
  var menit = new Date().getMinutes();
  
  // Jika menit saat ini habis dibagi 2 (genap), jalankan proses WA
  if (menit % 2 === 0) {
    console.log("⏱️ [Gerbang 2 Menit] Menit " + menit + " cocok. Menjalankan Otomatisasi WA...");
    jalankanSemuaOtomatis();
  }
}

/**
 * Gerbang khusus untuk menyaring eksekusi TIAP 3 MENIT
 */
function gerbangFilter3Menit() {
  var menit = new Date().getMinutes();
  
  // Jika menit saat ini kelipatan 3, jalankan proses data
  if (menit % 3 === 0) {
    console.log("⏱️ [Gerbang 3 Menit] Menit " + menit + " cocok. Menjalankan Proses Data TUG...");
    jalankanSemuaProsesTrigger();
  }
}


/**
 * =========================================================================
 * 3. KELOMPOK PROSES DATA (JALAN TIAP 3 MENIT)
 * =========================================================================
 */
function jalankanSemuaProsesTrigger() {
  try {
    console.log("--- Memulai Kelompok Proses Data TUG ---");

    console.log("Menjalankan jalankanProsesTUG4...");
    jalankanProsesTUG4();

    console.log("Menjalankan processData...");
    processData();

    console.log("Menjalankan processMergerTUG10...");
    processDataTug10();

    console.log("Menjalankan processDataTUG8...");
    processDataTUG8();

    console.log("Menjalankan syncTUG5toRumusPermintaan...");
    syncTUG5toRumusPermintaan();

    console.log("Menjalankan Scan Data Barang Baru...");
    autoRegisterBarangBaru();

    console.log("✔ Semua proses data selesai.");
  } catch (error) {
    console.error("❌ Error pada kelompok proses data: " + error.message);
  }
}


/**
 * =========================================================================
 * 4. KELOMPOK NOTIFIKASI WA (JALAN TIAP 2 MENIT)
 * =========================================================================
 */
function jalankanSemuaOtomatis() {
  console.log("--- Memulai Kelompok Otomatisasi WhatsApp ---");

  // --- 1. PROSES TUG9 (Verifikasi & Approval) ---
  try {
    console.log("Menjalankan Trigger WA TUG9...");
    autoTriggerWA(); 
  } catch (e) {
    console.error("Error pada proses WA TUG9: " + e.message);
  }

  // --- 2. PROSES TUG4 (Penerimaan Barang) ---
  try {
    console.log("Menjalankan Trigger WA TUG4...");
    autoScanAndSendTUG4(); 
  } catch (e) {
    console.error("Error pada autoScanAndSendTUG4: " + e.message);
  }

  // --- 3. PROSES TUG8 ---
  try {
    console.log("Menjalankan Trigger WA TUG8...");
    autoTriggerWATUG8(); 
  } catch (e) {
    console.error("Error pada autoTriggerWATUG8: " + e.message);
  }

  // --- 4. PROSES TUG10 ---
  try {
    console.log("Menjalankan Trigger WA TUG10...");
    autoTriggerWATug10(); 
  } catch (e) {
    console.error("Error pada autoTriggerWATug10: " + e.message);
  }

  console.log("✔ Semua proses otomatisasi WA selesai.");
}