package handler

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"

	"letsgo-backend-go/internal/model"
	"letsgo-backend-go/pkg/utils"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

func TestParseStatusFilters(t *testing.T) {
	tests := []struct {
		name    string
		input   string
		want    []string
		wantErr bool
	}{
		{name: "empty", input: "", want: nil},
		{name: "multiple statuses", input: "DRAFT,SUBMITTED", want: []string{"DRAFT", "SUBMITTED"}},
		{name: "normalizes and deduplicates", input: " approved,APPROVED ", want: []string{"APPROVED"}},
		{name: "rejects empty entry", input: "DRAFT,", wantErr: true},
		{name: "rejects unknown status", input: "DRAFT,UNKNOWN", wantErr: true},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			got, err := parseStatusFilters(test.input)
			if (err != nil) != test.wantErr {
				t.Fatalf("parseStatusFilters() error = %v; wantErr %v", err, test.wantErr)
			}
			if !reflect.DeepEqual(got, test.want) {
				t.Fatalf("parseStatusFilters() = %v; want %v", got, test.want)
			}
		})
	}
}

func TestWorkflowErrorDoesNotTreatMissingExecutableAsConflict(t *testing.T) {
	recorder := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(recorder)

	workflowError(context, errors.New(`LibreOffice tidak ditemukan: exec: "soffice": executable file not found in %PATH%`), "Dokumen belum dapat dipublikasikan.")

	if recorder.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d; ingin %d", recorder.Code, http.StatusInternalServerError)
	}
	if len(context.Errors) != 1 {
		t.Fatalf("jumlah error yang dicatat = %d; ingin 1", len(context.Errors))
	}
}

func TestWorkflowErrorMapsInvalidTUG8DateToBadRequest(t *testing.T) {
	recorder := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(recorder)

	workflowError(context, errors.New(`tanggal transaksi TUG-8 "invalid" tidak valid`), "Dokumen belum dapat dipublikasikan.")

	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("status = %d; ingin %d", recorder.Code, http.StatusBadRequest)
	}
	var response map[string]interface{}
	if err := json.Unmarshal(recorder.Body.Bytes(), &response); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if response["message"] != "Tanggal transaksi TUG-8 tidak valid. Periksa kembali tanggal transaksi." {
		t.Fatalf("pesan = %v; tidak sesuai pesan validasi tanggal", response["message"])
	}
}

func TestWorkflowErrorExplainsMissingDigitalSignatureAudit(t *testing.T) {
	recorder := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(recorder)

	workflowError(context, errors.New("catatan tanda tangan warehouse_head tidak ditemukan"), "Dokumen belum dapat dipublikasikan.")

	if recorder.Code != http.StatusConflict {
		t.Fatalf("status = %d; ingin %d", recorder.Code, http.StatusConflict)
	}
	var response map[string]interface{}
	if err := json.Unmarshal(recorder.Body.Bytes(), &response); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	want := "Riwayat audit tanda tangan digital belum lengkap. Minta administrator memeriksa tahap tanda tangan yang belum tercatat sebelum menerbitkan dokumen."
	if response["message"] != want {
		t.Fatalf("pesan = %v; ingin %q", response["message"], want)
	}
}

func TestWorkflowErrorExplainsMissingTUG8InspectorAssignment(t *testing.T) {
	recorder := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(recorder)

	workflowError(
		context,
		errors.New("Account is not an active inspector for the source warehouse (SQLSTATE P0001)"),
		"Konfirmasi tanda tangan belum dapat disimpan.",
	)

	if recorder.Code != http.StatusConflict {
		t.Fatalf("status = %d; ingin %d", recorder.Code, http.StatusConflict)
	}
	var response map[string]interface{}
	if err := json.Unmarshal(recorder.Body.Bytes(), &response); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	want := "Akun belum memenuhi role Pemeriksa dan cakupan gudang asal yang diwajibkan. Minta administrator memeriksa role, gudang utama, dan penugasan Pemeriksa."
	if response["message"] != want {
		t.Fatalf("pesan = %v; ingin %q", response["message"], want)
	}
	precheckMessage := "Tanda tangan Kepala Gudang TUG-8 hanya dapat dilakukan akun sofyan.hartopo dengan role PIC Gudang dan cakupan gudang asal yang aktif."
	if got := tug8SignerAssignmentMessage("warehouse_head"); got != precheckMessage {
		t.Fatalf("pesan precheck = %q; ingin %q", got, precheckMessage)
	}
}

func TestWorkflowErrorExplainsTUG8ReceivingPICRequirement(t *testing.T) {
	recorder := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(recorder)

	workflowError(
		context,
		errors.New("Account is not an active receiving warehouse PIC (SQLSTATE P0001)"),
		"Konfirmasi tanda tangan belum dapat disimpan.",
	)

	if recorder.Code != http.StatusConflict {
		t.Fatalf("status = %d; ingin %d", recorder.Code, http.StatusConflict)
	}
	var response map[string]interface{}
	if err := json.Unmarshal(recorder.Body.Bytes(), &response); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	want := "Tahap penerimaan hanya dapat ditandatangani PIC Gudang tujuan dengan cakupan aktif, atau PIC global yang ditetapkan."
	if response["message"] != want {
		t.Fatalf("pesan = %v; ingin %q", response["message"], want)
	}
}

func TestCanSignTUG9StageWithSecondaryRoleAndGlobalWarehouseAccess(t *testing.T) {
	gin.SetMode(gin.TestMode)
	recorder := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(recorder)
	context.Set("user", &utils.JWTClaims{
		Role:                  "pic_gudang",
		Roles:                 []string{"pic_gudang", "pemeriksa"},
		GlobalWarehouseAccess: true,
	})

	version := int16(2)
	stage := "inspector"
	tx := &model.Transaction{
		DocType:             "TUG9_PEMAKAIAN",
		Tug9WorkflowVersion: &version,
		Tug9WorkflowStage:   &stage,
		Status:              "DRAFT",
	}

	got := NewTransactionHandler(nil).canSignStage(context, tx)
	if got == nil || *got != stage {
		t.Fatalf("stage yang dapat ditandatangani = %v; ingin %q", got, stage)
	}
	if !isUserWarehouseAuthorized(currentClaims(context), tx) {
		t.Fatal("akun dengan cakupan global seharusnya berwenang pada transaksi unit mana pun")
	}
}

func TestCanSignTUG10OnlyAssignedDistinctSigner(t *testing.T) {
	gin.SetMode(gin.TestMode)
	inspectorName := "Ayu Pemeriksa"
	recipientName := "Norman"
	inspectorSignature := "inspector.png"
	tests := []struct {
		name             string
		fullName         string
		roles            []string
		status           string
		correctionStage  *string
		inspectorSignURL *string
		wantStage        string
	}{
		{
			name:      "recipient with inspector role cannot sign as inspector",
			fullName:  recipientName,
			roles:     []string{"pic_gudang", "pemeriksa"},
			wantStage: "",
		},
		{
			name:      "assigned inspector can sign inspector stage",
			fullName:  inspectorName,
			roles:     []string{"pemeriksa"},
			wantStage: "inspector",
		},
		{
			name:      "recipient with inspector role cannot sign verification",
			fullName:  recipientName,
			roles:     []string{"pic_gudang", "pemeriksa"},
			status:    "SUBMITTED",
			wantStage: "",
		},
		{
			name:      "assigned inspector can sign verification",
			fullName:  inspectorName,
			roles:     []string{"pemeriksa"},
			status:    "SUBMITTED",
			wantStage: "verification",
		},
		{
			name:            "recipient cannot sign correction verification",
			fullName:        recipientName,
			roles:           []string{"pic_gudang", "pemeriksa"},
			status:          "NEEDS_CORRECTION",
			correctionStage: tug10TestStringPointer("verification"),
			wantStage:       "",
		},
		{
			name:             "assigned recipient signs only after inspector",
			fullName:         recipientName,
			roles:            []string{"pic_gudang", "pemeriksa"},
			inspectorSignURL: &inspectorSignature,
			wantStage:        "recipient",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			recorder := httptest.NewRecorder()
			context, _ := gin.CreateTestContext(recorder)
			status := tt.status
			if status == "" {
				status = "DRAFT"
			}
			context.Set("user", &utils.JWTClaims{
				Role:                  tt.roles[0],
				Roles:                 tt.roles,
				FullName:              tt.fullName,
				GlobalWarehouseAccess: true,
			})
			tx := &model.Transaction{
				DocType:         "TUG10_RETURN",
				Status:          status,
				InspectorName:   &inspectorName,
				RecipientName:   &recipientName,
				SigInspectorURL: tt.inspectorSignURL,
				CorrectionStage: tt.correctionStage,
			}

			got := NewTransactionHandler(nil).canSignStage(context, tx)
			if tt.wantStage == "" {
				if got != nil {
					t.Fatalf("stage yang dapat ditandatangani = %q; ingin tidak ada", *got)
				}
				return
			}
			if got == nil || *got != tt.wantStage {
				t.Fatalf("stage yang dapat ditandatangani = %v; ingin %q", got, tt.wantStage)
			}
		})
	}
}

func TestCanSignTUG10ThreeSignerWorkflow(t *testing.T) {
	gin.SetMode(gin.TestMode)
	version := int16(2)
	inspectorName := "Norman"
	recipientName := inspectorName
	inspectorSignature := "inspector.png"
	warehouseSignature := "warehouse.png"
	tests := []struct {
		name      string
		fullName  string
		username  string
		role      string
		status    string
		inspector *string
		warehouse *string
		wantStage string
	}{
		{
			name:      "assigned inspector signs first",
			fullName:  inspectorName,
			username:  "norman",
			role:      "pemeriksa",
			status:    "DRAFT",
			wantStage: "inspector",
		},
		{
			name:      "assigned PIC Gudang can sign the combined first stage",
			fullName:  inspectorName,
			username:  "norman.pic",
			role:      "pic_gudang",
			status:    "DRAFT",
			wantStage: "inspector",
		},
		{
			name:      "only Sofyan signs warehouse head after inspector",
			fullName:  "Sofyan Hartopo",
			username:  "sofyan.hartopo",
			role:      "pic_gudang",
			status:    "DRAFT",
			inspector: &inspectorSignature,
			wantStage: "warehouse_head",
		},
		{
			name:      "other warehouse head cannot sign TUG10",
			fullName:  "Warehouse User",
			username:  "warehouse.user",
			role:      "pic_gudang",
			status:    "DRAFT",
			inspector: &inspectorSignature,
		},
		{
			name:      "manager signs approval after both prior signers",
			fullName:  "Unit Manager",
			username:  "manager",
			role:      "manager",
			status:    "VERIFIED",
			inspector: &inspectorSignature,
			warehouse: &warehouseSignature,
			wantStage: "approval",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			recorder := httptest.NewRecorder()
			context, _ := gin.CreateTestContext(recorder)
			context.Set("user", &utils.JWTClaims{
				Role:                  tt.role,
				Roles:                 []string{tt.role},
				FullName:              tt.fullName,
				Username:              tt.username,
				GlobalWarehouseAccess: true,
			})
			tx := &model.Transaction{
				DocType:              "TUG10_RETURN",
				Tug10WorkflowVersion: &version,
				Status:               tt.status,
				InspectorName:        &inspectorName,
				RecipientName:        &recipientName,
				SigInspectorURL:      tt.inspector,
				SigWarehouseHeadURL:  tt.warehouse,
			}

			got := NewTransactionHandler(nil).canSignStage(context, tx)
			if tt.wantStage == "" {
				if got != nil {
					t.Fatalf("stage yang dapat ditandatangani = %q; ingin tidak ada", *got)
				}
				return
			}
			if got == nil || *got != tt.wantStage {
				t.Fatalf("stage yang dapat ditandatangani = %v; ingin %q", got, tt.wantStage)
			}
		})
	}
}

func TestValidateTUG10SignerNamesRequiresSamePerson(t *testing.T) {
	tests := []struct {
		name          string
		inspectorName *string
		recipientName *string
		wantErr       bool
	}{
		{
			name:          "same name ignoring case and whitespace is accepted",
			inspectorName: tug10TestStringPointer(" Norman  Hartopo "),
			recipientName: tug10TestStringPointer("norman hartopo"),
		},
		{
			name:          "different names are rejected",
			inspectorName: tug10TestStringPointer("Ayu Pemeriksa"),
			recipientName: tug10TestStringPointer("Norman"),
			wantErr:       true,
		},
		{
			name:    "missing assignment is rejected",
			wantErr: true,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			err := validateTUG10SignerNames(tt.inspectorName, tt.recipientName)
			if (err != nil) != tt.wantErr {
				t.Fatalf("validateTUG10SignerNames() error = %v; wantErr %v", err, tt.wantErr)
			}
		})
	}
}
func TestSupportsDigitalSignatureIncludesTUG10(t *testing.T) {
	tests := []struct {
		docType string
		want    bool
	}{
		{docType: "TUG10_RETURN", want: true},
		{docType: "TUG9_PEMAKAIAN", want: true},
		{docType: "TUG5_PERMINTAAN", want: false},
	}

	for _, tt := range tests {
		t.Run(tt.docType, func(t *testing.T) {
			if got := supportsDigitalSignature(&model.Transaction{DocType: tt.docType}); got != tt.want {
				t.Fatalf("supportsDigitalSignature(%q) = %t; want %t", tt.docType, got, tt.want)
			}
		})
	}
}

func TestWorkflowErrorExplainsTUG8WarehouseHeadRestriction(t *testing.T) {
	recorder := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(recorder)

	workflowError(
		context,
		errors.New("Account is not the designated TUG-8 warehouse head (SQLSTATE P0001)"),
		"Konfirmasi tanda tangan belum dapat disimpan.",
	)

	if recorder.Code != http.StatusConflict {
		t.Fatalf("status = %d; ingin %d", recorder.Code, http.StatusConflict)
	}
	var response map[string]interface{}
	if err := json.Unmarshal(recorder.Body.Bytes(), &response); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	want := "Tanda tangan Kepala Gudang TUG-8 hanya dapat dilakukan akun sofyan.hartopo."
	if response["message"] != want {
		t.Fatalf("pesan = %v; ingin %q", response["message"], want)
	}
}

func tug10TestStringPointer(value string) *string {
	return &value
}

func TestCanSignTUG8VersionTwoFailsClosedWithoutAssignmentDatabase(t *testing.T) {
	gin.SetMode(gin.TestMode)
	version := int16(2)
	tests := []struct {
		stage string
		role  string
	}{
		{stage: "warehouse_head", role: "pic_gudang"},
		{stage: "inspector", role: "pemeriksa"},
		{stage: "recipient", role: "pic_gudang"},
		{stage: "approval", role: "manager"},
	}

	for _, tt := range tests {
		t.Run(tt.stage+"/"+tt.role, func(t *testing.T) {
			recorder := httptest.NewRecorder()
			context, _ := gin.CreateTestContext(recorder)
			context.Set("user", &utils.JWTClaims{
				ID:                    "ba7d25eb-c49d-4c8a-88b0-6ba45f9cacbd",
				Role:                  tt.role,
				GlobalWarehouseAccess: true,
			})

			stage := tt.stage
			sourceID := uuid.New()
			targetID := uuid.New()
			tx := &model.Transaction{
				DocType:             "TUG8_MUTASI_KELUAR",
				Tug8WorkflowVersion: &version,
				Tug8WorkflowStage:   &stage,
				Status:              "DRAFT",
				SourceWarehouseID:   &sourceID,
				TargetWarehouseID:   &targetID,
			}

			got := NewTransactionHandler(nil).canSignStage(context, tx)
			if got != nil {
				t.Fatalf("role saja tidak cukup untuk mengaktifkan tombol; stage = %q", *got)
			}
		})
	}
}

func TestGlobalWarehouseVisibilityDoesNotAuthorizeTransactionWorkflow(t *testing.T) {
	userWarehouseID := uuid.NewString()
	sourceID := uuid.New()
	targetID := uuid.New()
	claims := &utils.JWTClaims{
		Role:                      "manager",
		ManagerUnit:               true,
		WarehouseID:               &userWarehouseID,
		GlobalWarehouseVisibility: true,
	}
	tx := &model.Transaction{
		SourceWarehouseID: &sourceID,
		TargetWarehouseID: &targetID,
	}

	if isUserWarehouseAuthorized(claims, tx) {
		t.Fatal("visibility-only access must not authorize workflow on another warehouse's transaction")
	}
}
