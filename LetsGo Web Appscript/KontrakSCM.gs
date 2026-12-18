function doPost(e) {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    if (!e || !e.postData || !e.postData.contents) throw new Error("Payload kosong.");

    var content = JSON.parse(e.postData.contents);
    var rows = content.rows;
    var target = content.target || "Database KR";
    if (["Database KR", "Database SPK"].indexOf(target) === -1) throw new Error("Target sheet tidak diizinkan: " + target);
    if (!Array.isArray(rows) || rows.length === 0 || !Array.isArray(rows[0]) || rows[0].length === 0) {
      throw new Error("Data kosong/tidak valid; sheet lama tidak dihapus.");
    }

    var sheet = ss.getSheetByName(target);
    if (!sheet) throw new Error("Sheet " + target + " tidak ditemukan!");
    var width = rows[0].length;
    if (rows.some(function(row) { return !Array.isArray(row) || row.length !== width; })) {
      throw new Error("Jumlah kolom tidak konsisten; sheet lama tidak dihapus.");
    }

    var values = rows.map(function(row) {
      return row.map(function(cell) {
        if (typeof cell !== "string" || cell.toLowerCase().indexOf("http") === -1) return cell;
        var urls = cell.match(/https?:\/\/[^\s]+/g);
        if (!urls || !urls.length) return cell;
        var label = cell.replace(/https?:\/\/[^\s]+/g, "").trim() || "Lihat File";
        label = label.replace(/[\r\n]+/g, " ").replace(/"/g, '""');
        return '=HYPERLINK("' + urls[urls.length - 1] + '"; "' + label + '")';
      });
    });

    // Validasi selesai sebelum data lama dibersihkan.
    if (sheet.getLastRow() > 1) {
      var clearRange = sheet.getRange(2, 1, sheet.getLastRow() - 1, sheet.getLastColumn());
      clearRange.breakApart();
      clearRange.clearContent();
    }
    sheet.getRange(2, 1, values.length, width).setValues(values);
    SpreadsheetApp.flush();
    Utilities.sleep(10000);
    if (typeof sinkronisasiDataSCM === "function") sinkronisasiDataSCM();

    return ContentService.createTextOutput("Sukses! Sheet telah direset & data baru masuk ke: " + target);
  } catch (err) {
    return ContentService.createTextOutput("Error: " + err.message);
  }
}