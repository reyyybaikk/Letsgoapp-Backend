package main

import (
	"flag"
	"fmt"
	"log"
	"os"
	"sort"
	"strings"

	"letsgo-backend-go/internal/config"
	"letsgo-backend-go/internal/contractimport"
	"letsgo-backend-go/internal/database"
	"letsgo-backend-go/internal/model"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

type sourceFile struct {
	path         string
	contractType string
	sourceSystem string
}

type contractResolution struct {
	ids             map[string]uuid.UUID
	newContracts    []model.Contract
	unmappedVendors []string
	unmappedAreas   []string
}

func main() {
	var krPath string
	var spkPath string
	var apply bool
	var parseOnly bool
	flag.StringVar(&krPath, "kr", "", "Path CSV Database KR")
	flag.StringVar(&spkPath, "spk", "", "Path CSV Database SPK")
	flag.BoolVar(&apply, "apply", false, "Simpan data; tanpa flag ini hanya validasi/dry-run")
	flag.BoolVar(&parseOnly, "parse-only", false, "Validasi format CSV tanpa terhubung ke database")
	flag.Parse()

	files := make([]sourceFile, 0, 2)
	if krPath != "" {
		files = append(files, sourceFile{path: krPath, contractType: "KR", sourceSystem: "DATABASE_KR_2026"})
	}
	if spkPath != "" {
		files = append(files, sourceFile{path: spkPath, contractType: "SPK", sourceSystem: "DATABASE_SPK_2026"})
	}
	if len(files) == 0 {
		log.Fatal("Tentukan minimal satu file dengan -kr atau -spk.")
	}

	var importRows []contractimport.Row
	var contractHeaders []contractimport.ContractHeader
	for _, file := range files {
		input, err := os.Open(file.path)
		if err != nil {
			log.Fatalf("Membuka %s: %v", file.path, err)
		}
		result, parseErr := contractimport.ParseCSV(input, file.contractType, file.sourceSystem)
		closeErr := input.Close()
		if parseErr != nil {
			log.Fatalf("Membaca %s: %v", file.path, parseErr)
		}
		if closeErr != nil {
			log.Fatalf("Menutup %s: %v", file.path, closeErr)
		}
		importRows = append(importRows, result.Rows...)
		contractHeaders = append(contractHeaders, result.Contracts...)
		contracts := make(map[string]struct{})
		for _, row := range result.Rows {
			contracts[row.ContractNumber] = struct{}{}
		}
		fmt.Printf(
			"%s: %d kontrak dan %d baris material siap diproses; %d blok identik diabaikan.\n",
			file.contractType,
			len(contracts),
			len(result.Rows),
			result.DuplicateBlocksSkipped,
		)
	}
	if parseOnly {
		fmt.Println("Format CSV valid; database tidak diakses.")
		return
	}

	cfg := config.LoadConfig()
	db := database.InitDB(cfg)
	if db == nil {
		log.Fatal("Database tidak tersedia. Periksa DATABASE_URL.")
	}

	contractResult, err := resolveContractIDs(db, contractHeaders, importRows)
	if err != nil {
		log.Fatal(err)
	}
	contractIDs := contractResult.ids
	newContracts := contractResult.newContracts
	itemIDs, err := resolveItemIDs(db, importRows)
	if err != nil {
		log.Fatal(err)
	}

	rows := make([]model.ContractItem, 0, len(importRows))
	unmappedCodes := make(map[string]struct{})
	sourceSystems := make(map[string]struct{})
	contractKeys := make(map[string]struct{})
	for _, row := range importRows {
		item := model.ContractItem{
			ID:                    uuid.New(),
			ContractID:            contractIDs[contractKey(row.ContractType, row.ContractNumber)],
			SourceItemCode:        row.ItemCode,
			ItemNameSnapshot:      row.ItemName,
			UnitOfMeasureSnapshot: row.UnitOfMeasure,
			ContractQuantity:      row.Quantity,
			UnitPrice:             row.UnitPrice,
			TotalAmount:           row.TotalAmount,
			SourceSystem:          row.SourceSystem,
			SourceRowNumber:       row.SourceRowNumber,
		}
		if itemID, ok := itemIDs[strings.ToUpper(row.ItemCode)]; ok {
			item.ItemID = &itemID
		} else {
			unmappedCodes[row.ItemCode] = struct{}{}
		}
		rows = append(rows, item)
		sourceSystems[row.SourceSystem] = struct{}{}
		contractKeys[contractKey(row.ContractType, row.ContractNumber)] = struct{}{}
	}

	fmt.Printf("Kontrak sudah ada: %d; kontrak yang akan ditambahkan: %d; baris material: %d; kode material belum cocok ke public.items: %d.\n",
		len(contractKeys)-len(newContracts), len(newContracts), len(rows), len(unmappedCodes))
	if len(contractResult.unmappedVendors) > 0 {
		fmt.Printf("Vendor baru tidak ditambahkan; kontrak berikut tidak terhubung ke vendor katalog: %s\n", strings.Join(contractResult.unmappedVendors, ", "))
	}
	if len(contractResult.unmappedAreas) > 0 {
		fmt.Printf("Area/UL tidak cocok secara unik dengan nama gudang; kontrak berikut tidak terhubung ke gudang: %s\n", strings.Join(contractResult.unmappedAreas, ", "))
	}
	if len(unmappedCodes) > 0 {
		codes := make([]string, 0, len(unmappedCodes))
		for code := range unmappedCodes {
			codes = append(codes, code)
		}
		sort.Strings(codes)
		fmt.Printf("Kode belum cocok: %s\n", strings.Join(codes, ", "))
	}

	if !apply {
		fmt.Println("Dry-run: database tidak diubah. Jalankan ulang dengan -apply setelah meninjau hasil.")
		return
	}

	systems := make([]string, 0, len(sourceSystems))
	for system := range sourceSystems {
		systems = append(systems, system)
	}
	sort.Strings(systems)
	if err := db.Transaction(func(tx *gorm.DB) error {
		if len(newContracts) > 0 {
			if err := tx.CreateInBatches(&newContracts, 100).Error; err != nil {
				return fmt.Errorf("menambahkan kontrak yang belum ada: %w", err)
			}
		}
		if err := tx.Where("source_system IN ?", systems).Delete(&model.ContractItem{}).Error; err != nil {
			return fmt.Errorf("menghapus snapshot impor sebelumnya: %w", err)
		}
		if err := tx.CreateInBatches(&rows, 200).Error; err != nil {
			return fmt.Errorf("menyimpan material kontrak: %w", err)
		}
		return nil
	}); err != nil {
		log.Fatal(err)
	}

	fmt.Printf("Berhasil menyimpan %d baris material kontrak.\n", len(rows))
}

func resolveContractIDs(db *gorm.DB, headers []contractimport.ContractHeader, rows []contractimport.Row) (contractResolution, error) {
	numbers := make(map[string]struct{})
	for _, row := range rows {
		numbers[row.ContractNumber] = struct{}{}
	}
	contractNumbers := make([]string, 0, len(numbers))
	for number := range numbers {
		contractNumbers = append(contractNumbers, number)
	}

	var contracts []model.Contract
	if err := db.Where("contract_number IN ?", contractNumbers).Find(&contracts).Error; err != nil {
		return contractResolution{}, fmt.Errorf("membaca public.contracts: %w", err)
	}
	ids := make(map[string]uuid.UUID, len(contracts))
	typesByNumber := make(map[string]map[string]struct{}, len(contracts))
	for _, contract := range contracts {
		number := strings.TrimSpace(contract.ContractNumber)
		contractType := strings.ToUpper(strings.TrimSpace(contract.ContractType))
		ids[contractKey(contractType, number)] = contract.ID
		if typesByNumber[number] == nil {
			typesByNumber[number] = make(map[string]struct{})
		}
		typesByNumber[number][contractType] = struct{}{}
	}

	totalsByKey := make(map[string]float64, len(rows))
	for _, row := range rows {
		key := contractKey(row.ContractType, row.ContractNumber)
		totalsByKey[key] += row.TotalAmount
	}

	typeMismatches := make(map[string]string)
	newContractHeaders := make(map[string]contractimport.ContractHeader)
	for _, header := range headers {
		key := contractKey(header.ContractType, header.ContractNumber)
		if _, ok := ids[key]; ok {
			continue
		}
		if foundTypes := typesByNumber[strings.TrimSpace(header.ContractNumber)]; len(foundTypes) > 0 {
			actualTypes := make([]string, 0, len(foundTypes))
			for foundType := range foundTypes {
				actualTypes = append(actualTypes, foundType)
			}
			sort.Strings(actualTypes)
			typeMismatches[key] = fmt.Sprintf("%s | %s (tersimpan dengan tipe: %s)",
				strings.ToUpper(strings.TrimSpace(header.ContractType)),
				strings.TrimSpace(header.ContractNumber),
				strings.Join(actualTypes, ", "),
			)
			continue
		}
		newContractHeaders[key] = header
	}

	if len(typeMismatches) > 0 {
		keys := make([]string, 0, len(typeMismatches))
		for key := range typeMismatches {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		lines := make([]string, 0, len(keys))
		for _, key := range keys {
			lines = append(lines, " - "+typeMismatches[key])
		}
		return contractResolution{}, fmt.Errorf("%d nomor kontrak sudah ada tetapi tipenya berbeda:\n%s", len(typeMismatches), strings.Join(lines, "\n"))
	}

	vendorNames := make(map[string]struct{})
	areaNames := make(map[string]struct{})
	for _, header := range newContractHeaders {
		if name := normalizeName(header.VendorName); name != "" {
			vendorNames[name] = struct{}{}
		}
		if name := normalizeName(header.AreaOrUnit); name != "" {
			areaNames[name] = struct{}{}
		}
	}
	vendorNameList := make([]string, 0, len(vendorNames))
	for name := range vendorNames {
		vendorNameList = append(vendorNameList, strings.ToLower(name))
	}
	areaNameList := make([]string, 0, len(areaNames))
	for name := range areaNames {
		areaNameList = append(areaNameList, strings.ToLower(name))
	}

	vendorIDs := make(map[string]uuid.UUID, len(vendorNameList))
	if len(vendorNameList) > 0 {
		var vendors []model.Vendor
		if err := db.Select("id", "name").Where("LOWER(TRIM(name)) IN ?", vendorNameList).Find(&vendors).Error; err != nil {
			return contractResolution{}, fmt.Errorf("membaca public.vendors: %w", err)
		}
		for _, vendor := range vendors {
			vendorIDs[normalizeName(vendor.Name)] = vendor.ID
		}
	}

	warehouseIDs := make(map[string]uuid.UUID, len(areaNameList))
	ambiguousAreas := make(map[string]struct{})
	if len(areaNameList) > 0 {
		var warehouses []model.Warehouse
		if err := db.Select("id", "name").Where("LOWER(TRIM(name)) IN ?", areaNameList).Find(&warehouses).Error; err != nil {
			return contractResolution{}, fmt.Errorf("membaca public.warehouses: %w", err)
		}
		for _, warehouse := range warehouses {
			key := normalizeName(warehouse.Name)
			if _, exists := warehouseIDs[key]; exists {
				delete(warehouseIDs, key)
				ambiguousAreas[key] = struct{}{}
				continue
			}
			if _, ambiguous := ambiguousAreas[key]; !ambiguous {
				warehouseIDs[key] = warehouse.ID
			}
		}
	}

	keys := make([]string, 0, len(newContractHeaders))
	for key := range newContractHeaders {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	newContracts := make([]model.Contract, 0, len(keys))
	unmappedVendors := make(map[string]struct{})
	unmappedAreas := make(map[string]struct{})
	for _, key := range keys {
		header := newContractHeaders[key]
		contract := model.Contract{
			ID:               uuid.New(),
			ContractNumber:   strings.TrimSpace(header.ContractNumber),
			ContractType:     strings.ToUpper(strings.TrimSpace(header.ContractType)),
			Division:         optionalString(header.Division),
			ContractCategory: optionalString(header.ContractCategory),
			ContractDate:     optionalString(header.ContractDate),
			Status:           optionalString(header.Status),
			TotalAmount:      totalsByKey[key],
		}
		if vendorID, ok := vendorIDs[normalizeName(header.VendorName)]; ok {
			contract.VendorID = &vendorID
		} else if name := strings.TrimSpace(header.VendorName); name != "" {
			unmappedVendors[name] = struct{}{}
		}
		if warehouseID, ok := warehouseIDs[normalizeName(header.AreaOrUnit)]; ok {
			contract.WarehouseID = &warehouseID
		} else if name := strings.TrimSpace(header.AreaOrUnit); name != "" {
			unmappedAreas[name] = struct{}{}
		}
		ids[key] = contract.ID
		newContracts = append(newContracts, contract)
	}

	unmappedVendorList := make([]string, 0, len(unmappedVendors))
	for name := range unmappedVendors {
		unmappedVendorList = append(unmappedVendorList, name)
	}
	sort.Strings(unmappedVendorList)

	unmappedAreaList := make([]string, 0, len(unmappedAreas))
	for name := range unmappedAreas {
		unmappedAreaList = append(unmappedAreaList, name)
	}
	sort.Strings(unmappedAreaList)

	return contractResolution{
		ids:             ids,
		newContracts:    newContracts,
		unmappedVendors: unmappedVendorList,
		unmappedAreas:   unmappedAreaList,
	}, nil
}

func resolveItemIDs(db *gorm.DB, rows []contractimport.Row) (map[string]uuid.UUID, error) {
	codes := make(map[string]struct{})
	for _, row := range rows {
		codes[strings.ToLower(row.ItemCode)] = struct{}{}
	}
	itemCodes := make([]string, 0, len(codes))
	for code := range codes {
		itemCodes = append(itemCodes, code)
	}

	var items []model.Item
	if err := db.Select("id, item_code").Where("LOWER(item_code) IN ?", itemCodes).Find(&items).Error; err != nil {
		return nil, fmt.Errorf("membaca public.items: %w", err)
	}
	ids := make(map[string]uuid.UUID, len(items))
	for _, item := range items {
		ids[strings.ToUpper(strings.TrimSpace(item.ItemCode))] = item.ID
	}
	return ids, nil
}

func contractKey(contractType, contractNumber string) string {
	return strings.ToUpper(strings.TrimSpace(contractType)) + "\x00" + strings.TrimSpace(contractNumber)
}

func normalizeName(value string) string {
	return strings.ToUpper(strings.TrimSpace(value))
}

func optionalString(value string) *string {
	value = strings.TrimSpace(value)
	if value == "" {
		return nil
	}
	return &value
}
