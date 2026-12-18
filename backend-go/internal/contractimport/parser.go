package contractimport

import (
	"encoding/csv"
	"fmt"
	"io"
	"strconv"
	"strings"
)

type Row struct {
	ContractType            string
	ContractNumber          string
	ContractHeaderRowNumber int
	AreaOrUnit              string
	VendorName              string
	Division                string
	ContractCategory        string
	ContractDate            string
	ContractStatus          string
	ItemCode                string
	ItemName                string
	UnitOfMeasure           string
	ForRequirement          string
	Quantity                float64
	UnitPrice               float64
	TotalAmount             float64
	SourceSystem            string
	SourceRowNumber         int
}

type ContractHeader struct {
	ContractType     string
	ContractNumber   string
	AreaOrUnit       string
	VendorName       string
	Division         string
	ContractCategory string
	ContractDate     string
	Status           string
}

type ParseResult struct {
	Contracts              []ContractHeader
	Rows                   []Row
	DuplicateBlocksSkipped int
}

func ParseCSV(reader io.Reader, contractType, sourceSystem string) (ParseResult, error) {
	contractType = strings.ToUpper(strings.TrimSpace(contractType))
	if contractType != "KR" && contractType != "SPK" {
		return ParseResult{}, fmt.Errorf("jenis kontrak harus KR atau SPK")
	}
	if strings.TrimSpace(sourceSystem) == "" {
		return ParseResult{}, fmt.Errorf("sumber data wajib diisi")
	}

	csvReader := csv.NewReader(reader)
	csvReader.FieldsPerRecord = -1
	csvReader.TrimLeadingSpace = true

	header, err := csvReader.Read()
	if err != nil {
		return ParseResult{}, fmt.Errorf("membaca header CSV: %w", err)
	}
	if len(header) > 0 {
		header[0] = strings.TrimPrefix(header[0], "\uFEFF")
	}

	columns := make(map[string]int, len(header))
	for index, name := range header {
		columns[strings.ToLower(strings.TrimSpace(name))] = index
	}
	contractColumn := "nomor " + strings.ToLower(contractType)
	requiredColumns := []string{
		contractColumn,
		"kode material",
		"nama material",
		"satuan",
		"jumlah",
		"harga satuan",
		"total harga",
	}
	for _, name := range requiredColumns {
		if _, ok := columns[name]; !ok {
			return ParseResult{}, fmt.Errorf("kolom %q tidak ditemukan", name)
		}
	}
	get := func(record []string, name string) string {
		index, ok := columns[name]
		if !ok || index >= len(record) {
			return ""
		}
		return strings.TrimSpace(record[index])
	}
	cleanOptional := func(value string) string {
		if value == "-" || value == "—" {
			return ""
		}
		return value
	}

	var rows []Row
	currentContractNumber := ""
	currentContractHeaderRowNumber := 0
	currentHeader := ContractHeader{ContractType: contractType}
	contractDateColumn := "tgl spk"
	if contractType == "KR" {
		contractDateColumn = "tgl acc vendor"
	}
	recordNumber := 1
	for {
		record, err := csvReader.Read()
		if err == io.EOF {
			break
		}
		recordNumber++
		if err != nil {
			return ParseResult{}, fmt.Errorf("membaca record CSV %d: %w", recordNumber, err)
		}

		if contractNumber := get(record, contractColumn); contractNumber != "" {
			currentContractNumber = contractNumber
			currentContractHeaderRowNumber = recordNumber
			currentHeader = ContractHeader{
				ContractType:     contractType,
				ContractNumber:   contractNumber,
				AreaOrUnit:       cleanOptional(get(record, "area/ul")),
				VendorName:       cleanOptional(get(record, "vendor")),
				Division:         cleanOptional(get(record, "bidang")),
				ContractCategory: cleanOptional(get(record, "kategori kontrak")),
				ContractDate:     cleanOptional(get(record, contractDateColumn)),
				Status:           cleanOptional(get(record, "status")),
			}
		}
		itemCode := get(record, "kode material")
		if itemCode == "" {
			continue
		}
		if currentContractNumber == "" {
			return ParseResult{}, fmt.Errorf("record CSV %d memiliki material tanpa nomor kontrak sebelumnya", recordNumber)
		}

		itemName := get(record, "nama material")
		if itemName == "" {
			return ParseResult{}, fmt.Errorf("record CSV %d tidak memiliki nama material", recordNumber)
		}
		quantity, err := parseIndonesianNumber(get(record, "jumlah"))
		if err != nil || quantity <= 0 {
			if err == nil {
				err = fmt.Errorf("jumlah harus lebih dari nol")
			}
			return ParseResult{}, fmt.Errorf("record CSV %d: %w", recordNumber, err)
		}
		unitPrice, err := parseIndonesianNumber(get(record, "harga satuan"))
		if err != nil {
			return ParseResult{}, fmt.Errorf("harga satuan pada record CSV %d: %w", recordNumber, err)
		}
		totalAmount, err := parseIndonesianNumber(get(record, "total harga"))
		if err != nil {
			return ParseResult{}, fmt.Errorf("total harga pada record CSV %d: %w", recordNumber, err)
		}

		rows = append(rows, Row{
			ContractType:            contractType,
			ContractNumber:          currentContractNumber,
			ContractHeaderRowNumber: currentContractHeaderRowNumber,
			AreaOrUnit:              currentHeader.AreaOrUnit,
			VendorName:              currentHeader.VendorName,
			Division:                currentHeader.Division,
			ContractCategory:        currentHeader.ContractCategory,
			ContractDate:            currentHeader.ContractDate,
			ContractStatus:          currentHeader.Status,
			ItemCode:                itemCode,
			ItemName:                itemName,
			UnitOfMeasure:           cleanOptional(get(record, "satuan")),
			ForRequirement:          cleanOptional(get(record, "untuk kebutuhan")),
			Quantity:                quantity,
			UnitPrice:               unitPrice,
			TotalAmount:             totalAmount,
			SourceSystem:            sourceSystem,
			SourceRowNumber:         recordNumber,
		})
	}

	result, err := deduplicateRepeatedSections(rows)
	if err != nil {
		return ParseResult{}, err
	}
	result.Contracts = uniqueContractHeaders(result.Rows)
	return result, nil
}

func uniqueContractHeaders(rows []Row) []ContractHeader {
	headers := make([]ContractHeader, 0)
	seen := make(map[string]struct{})
	for _, row := range rows {
		key := strings.ToUpper(strings.TrimSpace(row.ContractType)) + "\x00" + strings.TrimSpace(row.ContractNumber)
		if _, ok := seen[key]; ok {
			continue
		}
		seen[key] = struct{}{}
		headers = append(headers, ContractHeader{
			ContractType:     row.ContractType,
			ContractNumber:   row.ContractNumber,
			AreaOrUnit:       row.AreaOrUnit,
			VendorName:       row.VendorName,
			Division:         row.Division,
			ContractCategory: row.ContractCategory,
			ContractDate:     row.ContractDate,
			Status:           row.ContractStatus,
		})
	}
	return headers
}

type contractSection struct {
	contractNumber string
	rows           []Row
}

func deduplicateRepeatedSections(rows []Row) (ParseResult, error) {
	sections := make([]contractSection, 0)
	sectionIndexes := make(map[int]int)
	for _, row := range rows {
		index, ok := sectionIndexes[row.ContractHeaderRowNumber]
		if !ok {
			index = len(sections)
			sectionIndexes[row.ContractHeaderRowNumber] = index
			sections = append(sections, contractSection{contractNumber: row.ContractNumber})
		}
		sections[index].rows = append(sections[index].rows, row)
	}

	var result ParseResult
	seen := make(map[string][]contractSection)
	for _, section := range sections {
		key := strings.ToUpper(strings.TrimSpace(section.contractNumber))
		previousSections := seen[key]
		duplicate := false
		for _, previous := range previousSections {
			if sameMaterialLines(previous.rows, section.rows) {
				duplicate = true
				break
			}
		}
		if duplicate {
			result.DuplicateBlocksSkipped++
			continue
		}
		if len(previousSections) > 0 {
			return ParseResult{}, fmt.Errorf(
				"nomor kontrak %q memiliki blok material berulang dengan daftar yang berbeda",
				section.contractNumber,
			)
		}
		seen[key] = append(previousSections, section)
		result.Rows = append(result.Rows, section.rows...)
	}
	return result, nil
}

func sameMaterialLines(left, right []Row) bool {
	if len(left) != len(right) {
		return false
	}
	for index := range left {
		a, b := left[index], right[index]
		if a.ItemCode != b.ItemCode ||
			a.ItemName != b.ItemName ||
			a.UnitOfMeasure != b.UnitOfMeasure ||
			a.ForRequirement != b.ForRequirement ||
			a.Quantity != b.Quantity ||
			a.UnitPrice != b.UnitPrice ||
			a.TotalAmount != b.TotalAmount {
			return false
		}
	}
	return true
}

func parseIndonesianNumber(raw string) (float64, error) {
	value := strings.TrimSpace(raw)
	if value == "" || value == "-" {
		return 0, nil
	}
	value = strings.ReplaceAll(value, "Rp", "")
	value = strings.ReplaceAll(value, "rp", "")
	value = strings.ReplaceAll(value, " ", "")

	if strings.Contains(value, ",") {
		value = strings.ReplaceAll(value, ".", "")
		value = strings.ReplaceAll(value, ",", ".")
	} else if dot := strings.LastIndex(value, "."); dot >= 0 {
		trailingDigits := len(value) - dot - 1
		if strings.Count(value, ".") > 1 || trailingDigits == 3 {
			value = strings.ReplaceAll(value, ".", "")
		}
	}

	parsed, err := strconv.ParseFloat(value, 64)
	if err != nil {
		return 0, fmt.Errorf("format angka %q tidak valid", raw)
	}
	return parsed, nil
}
