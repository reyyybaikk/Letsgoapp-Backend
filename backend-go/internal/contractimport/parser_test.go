package contractimport

import (
	"strings"
	"testing"
)

func TestParseCSVCarriesContractAcrossMaterialRowsAndSkipsFooter(t *testing.T) {
	input := "\uFEFFNo,Nomor KR,Area/UL,Kode Material,Nama Material,Satuan,Jumlah,Harga Satuan,Total Harga\n" +
		"1,123.KR/2026,UNIT A,MAT-1,Material Satu,-,2,Rp. 1.250,Rp. 2.500\n" +
		",,,MAT-2,Material Dua,pcs,1,1.500,1.500\n" +
		"Keterangan:,,,,,,,\n" +
		"- Total Kontrak Rinci (KR): 1 KR,,,,,,,\n"

	result, err := ParseCSV(strings.NewReader(input), "KR", "DATABASE_KR_2026")
	if err != nil {
		t.Fatalf("ParseCSV() error = %v", err)
	}
	rows := result.Rows
	if len(rows) != 2 {
		t.Fatalf("ParseCSV() returned %d rows, want 2", len(rows))
	}
	if rows[1].ContractNumber != rows[0].ContractNumber {
		t.Fatalf("continuation row contract = %q, want %q", rows[1].ContractNumber, rows[0].ContractNumber)
	}
	if rows[0].UnitOfMeasure != "" {
		t.Fatalf("dash UOM = %q, want empty", rows[0].UnitOfMeasure)
	}
	if rows[0].UnitPrice != 1250 || rows[0].TotalAmount != 2500 {
		t.Fatalf("localized currency parsed as unit price %v total %v", rows[0].UnitPrice, rows[0].TotalAmount)
	}
	if rows[1].SourceRowNumber != 3 {
		t.Fatalf("source row number = %d, want 3", rows[1].SourceRowNumber)
	}
}

func TestParseCSVParsesDecimalComma(t *testing.T) {
	input := "No,Nomor SPK,Kode Material,Nama Material,Satuan,Jumlah,Harga Satuan,Total Harga\n" +
		"1,SPK-1,MAT-1,Material,unit,\"1,5\",\"Rp. 1.250,50\",\"Rp. 1.875,75\"\n" +
		",,MAT-2,Material Dua,unit,1,5,5\n"

	result, err := ParseCSV(strings.NewReader(input), "SPK", "DATABASE_SPK_2026")
	if err != nil {
		t.Fatalf("ParseCSV() error = %v", err)
	}
	rows := result.Rows
	if len(rows) != 2 || rows[1].ContractNumber != "SPK-1" {
		t.Fatalf("continuation rows not parsed: %#v", rows)
	}
	if rows[0].Quantity != 1.5 || rows[0].UnitPrice != 1250.5 || rows[0].TotalAmount != 1875.75 {
		t.Fatalf("decimal comma parsed as quantity %v, unit price %v, total %v", rows[0].Quantity, rows[0].UnitPrice, rows[0].TotalAmount)
	}
}

func TestParseCSVRejectsMaterialWithoutContractHeader(t *testing.T) {
	input := "No,Nomor KR,Kode Material,Nama Material,Satuan,Jumlah,Harga Satuan,Total Harga\n" +
		",,MAT-1,Material,unit,1,5,5\n"

	if _, err := ParseCSV(strings.NewReader(input), "KR", "DATABASE_KR_2026"); err == nil {
		t.Fatal("ParseCSV() error = nil, want missing contract error")
	}
}

func TestParseCSVDeduplicatesAnIdenticalRepeatedContractBlock(t *testing.T) {
	input := "No,Nomor KR,Kode Material,Nama Material,Satuan,Jumlah,Harga Satuan,Total Harga\n" +
		"1,KR-1,MAT-1,Material,unit,2,100,200\n" +
		"2,KR-1,MAT-1,Material,unit,2,100,200\n"

	result, err := ParseCSV(strings.NewReader(input), "KR", "DATABASE_KR_2026")
	if err != nil {
		t.Fatalf("ParseCSV() error = %v", err)
	}
	if len(result.Rows) != 1 || result.DuplicateBlocksSkipped != 1 {
		t.Fatalf("ParseCSV() = %d rows, %d duplicates; want 1 row and 1 duplicate", len(result.Rows), result.DuplicateBlocksSkipped)
	}
}

func TestParseCSVRejectsRepeatedContractWithDifferentMaterialBlock(t *testing.T) {
	input := "No,Nomor KR,Kode Material,Nama Material,Satuan,Jumlah,Harga Satuan,Total Harga\n" +
		"1,KR-1,MAT-1,Material,unit,2,100,200\n" +
		"2,KR-1,MAT-2,Material Dua,unit,2,100,200\n"

	if _, err := ParseCSV(strings.NewReader(input), "KR", "DATABASE_KR_2026"); err == nil {
		t.Fatal("ParseCSV() error = nil, want conflicting repeated contract error")
	}
}

func TestParseCSVDeduplicatesRepeatedMaterialLinesDespiteHeaderMetadataChanges(t *testing.T) {
	input := "No,Nomor KR,Vendor,Kode Material,Nama Material,Satuan,Jumlah,Harga Satuan,Total Harga\n" +
		"1,KR-1,Vendor A,MAT-1,Material,unit,2,100,200\n" +
		"2,KR-1,Vendor B,MAT-1,Material,unit,2,100,200\n"

	result, err := ParseCSV(strings.NewReader(input), "KR", "DATABASE_KR_2026")
	if err != nil {
		t.Fatalf("ParseCSV() error = %v", err)
	}
	if len(result.Rows) != 1 || result.DuplicateBlocksSkipped != 1 {
		t.Fatalf("ParseCSV() = %d rows, %d duplicates; want 1 row and 1 duplicate", len(result.Rows), result.DuplicateBlocksSkipped)
	}
}

func TestParseCSVExtractsContractHeaderMetadata(t *testing.T) {
	input := "No,Nomor SPK,Area/UL,Vendor,Bidang,Kategori Kontrak,Tgl SPK,Status,Kode Material,Nama Material,Satuan,Jumlah,Harga Satuan,Total Harga\n" +
		"1,0001.SPK/2026,UP KALIMANTAN 2,\"VENDOR, PT\",PEMBANGKITAN,Rutin,2026-12-04,Menunggu Verifikasi Manager Region,MAT-1,Material,-,2,100,200\n" +
		",,,,,,,,MAT-2,Material Dua,-,1,50,50\n"

	result, err := ParseCSV(strings.NewReader(input), "SPK", "DATABASE_SPK_2026")
	if err != nil {
		t.Fatalf("ParseCSV() error = %v", err)
	}
	if len(result.Contracts) != 1 {
		t.Fatalf("ParseCSV() returned %d contract headers, want 1", len(result.Contracts))
	}
	header := result.Contracts[0]
	if header.ContractNumber != "0001.SPK/2026" ||
		header.AreaOrUnit != "UP KALIMANTAN 2" ||
		header.VendorName != "VENDOR, PT" ||
		header.Division != "PEMBANGKITAN" ||
		header.ContractCategory != "Rutin" ||
		header.ContractDate != "2026-12-04" ||
		header.Status != "Menunggu Verifikasi Manager Region" {
		t.Fatalf("unexpected contract header metadata: %#v", header)
	}
	if len(result.Rows) != 2 || result.Rows[0].UnitOfMeasure != "" {
		t.Fatalf("expected two material rows and normalized empty unit, got rows %#v", result.Rows)
	}
}
