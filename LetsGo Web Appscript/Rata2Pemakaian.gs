function hitungRataRataPemakaian() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const shPemakaian = ss.getSheetByName("Pemakaian");
  const dataPemakaian = shPemakaian.getDataRange().getValues();
  
  // Daftar sheet unit yang akan diupdate
  const daftarSheetUnit = [
    "Unit Pelaksana Kalimantan 2",
    "Unit Layanan Banjarmasin",
    "Unit Layanan Kuala Kapuas",
    "Unit Layanan Palangka Raya",
    "Unit Layanan Pangkalan Bun",
    "Unit Layanan Barabai"
  ];

  // Ambil data header untuk cari indeks kolom
  const header = dataPemakaian[0];
  const colTanggal = header.indexOf("Tanggal Pemakaian"); // Kolom B
  const colUnit = header.indexOf("Dari Gudang"); // Kolom C
  const colNoItem = header.indexOf("No Item"); // Kolom K
  const colJumlah = header.indexOf("Jumlah"); // Kolom M

  // Objek untuk menampung total per NoItem + Unit
  // Struktur: { "Banjarmasin|A001": {total: 500, bulan: Set(1, 2)} }
  let rekap = {};

  // 1. Proses Data Pemakaian
  for (let i = 1; i < dataPemakaian.length; i++) {
    let row = dataPemakaian[i];
    let tanggal = new Date(row[colTanggal]);
    let unit = row[colUnit];
    let noItem = row[colNoItem];
    let jumlah = parseFloat(row[colJumlah]) || 0;

    if (noItem && unit && !isNaN(tanggal.getTime())) {
      let bulanTahun = tanggal.getMonth() + "-" + tanggal.getFullYear();
      let key = unit + "|" + noItem;

      if (!rekap[key]) {
        rekap[key] = { total: 0, daftarBulan: new Set() };
      }
      rekap[key].total += jumlah;
      rekap[key].daftarBulan.add(bulanTahun);
    }
  }

  // 2. Terapkan ke 6 Sheet Unit
  daftarSheetUnit.forEach(namaSheet => {
    let shUnit = ss.getSheetByName(namaSheet);
    if (!shUnit) return; // Skip jika sheet tidak ada

    let dataUnit = shUnit.getDataRange().getValues();
    let hasilUpdate = [];

    // Looping baris di tiap sheet unit (Mulai baris ke-2)
    for (let j = 1; j < dataUnit.length; j++) {
      let noItemUnit = dataUnit[j][2]; // Kolom C adalah indeks 2
      let keyLookup = namaSheet + "|" + noItemUnit;
      
      if (rekap[keyLookup]) {
        let rataRata = rekap[keyLookup].total / rekap[keyLookup].daftarBulan.size;
        hasilUpdate.push([rataRata]);
      } else {
        hasilUpdate.push([0]);
      }
    }

    // Tulis hasil ke Kolom M (Kolom ke-13) mulai baris ke-2
    if (hasilUpdate.length > 0) {
      shUnit.getRange(2, 13, hasilUpdate.length, 1).setValues(hasilUpdate);
    }
  });
  
  Logger.log("Selesai, Boss! Rata-rata di 6 Unit sudah diupdate.");
}