package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"letsgo-backend-go/internal/documentverification"
	"letsgo-backend-go/internal/model"
	"letsgo-backend-go/pkg/pdf"
	"letsgo-backend-go/pkg/storage"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

// jsonMarshal dan jsonUnmarshal dibungkus agar mudah diganti bila perlu.
func jsonMarshal(value interface{}) (string, error) {
	raw, err := json.Marshal(value)
	if err != nil {
		return "", err
	}
	return string(raw), nil
}

func jsonUnmarshal(raw string, out interface{}) error {
	return json.Unmarshal([]byte(raw), out)
}

// ---------------------------------------------------------------------------
// POST /api/transactions/create
// ---------------------------------------------------------------------------

type createTransactionItem struct {
	ItemID       string  `json:"item_id" binding:"required"`
	Quantity     float64 `json:"quantity" binding:"required"`
	UnitPrice    float64 `json:"unit_price"`
	Condition    string  `json:"condition"`
	Remarks      string  `json:"remarks"`
	ItemPhotoURL *string `json:"item_photo_url"`
}

type createTransactionRequest struct {
	DocType               string                  `json:"doc_type" binding:"required"`
	TransactionDate       *string                 `json:"transaction_date"`
	SourceWarehouseID     *string                 `json:"source_warehouse_id"`
	TargetWarehouseID     *string                 `json:"target_warehouse_id"`
	TargetUnitID          *string                 `json:"target_unit_id"`
	VendorID              *string                 `json:"vendor_id"`
	ContractID            *string                 `json:"contract_id"`
	RequestReference      *string                 `json:"request_reference"`
	WorkName              *string                 `json:"work_name"`
	FunctionName          *string                 `json:"function_name"`
	HandedOverBy          *string                 `json:"handed_over_by"`
	RecipientName         *string                 `json:"recipient_name"`
	InspectorName         *string                 `json:"inspector_name"`
	ProjectCategory       *string                 `json:"project_category"`
	PhotoDeliveryOrderURL *string                 `json:"photo_delivery_order_url"`
	PhotoItemURL          *string                 `json:"photo_item_url"`
	SigInspectorURL       *string                 `json:"sig_inspector_url"`
	SigRecipientURL       *string                 `json:"sig_recipient_url"`
	Items                 []createTransactionItem `json:"items" binding:"required"`
}

func validateTUG10SignerNames(inspectorName, recipientName *string) error {
	inspector := trimmedPtr(inspectorName)
	recipient := trimmedPtr(recipientName)
	if inspector == nil || recipient == nil {
		return errors.New("Nama Pemeriksa dan Penerima TUG 10 wajib diisi.")
	}
	if normalizeSignerName(*inspector) != normalizeSignerName(*recipient) {
		return errors.New("Penerima dan Pemeriksa TUG 10 harus merupakan petugas yang sama.")
	}
	return nil
}

// CreateTransaction menangani POST /api/transactions/create.
//
// Seluruh penulisan dilakukan oleh fungsi PostgreSQL
// (create_transaction_draft_with_items atau create_transaction_with_items) agar
// penomoran dokumen atomik dan tidak pernah bertabrakan.
//
// Stok penerimaan TUG 3/4 diposting oleh trigger setelah kedua foto bukti
// tersedia. Jenis transaksi lain tetap mengikuti trigger status yang berlaku.
func (h *TransactionHandler) CreateTransaction(c *gin.Context) {
	var req createTransactionRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Input transaksi tidak valid: " + err.Error()})
		return
	}

	docType := strings.ToUpper(strings.TrimSpace(req.DocType))
	if !validDocTypes[docType] {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Jenis dokumen transaksi tidak valid."})
		return
	}
	if docType == "TUG10_RETURN" {
		if err := validateTUG10SignerNames(req.InspectorName, req.RecipientName); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": err.Error()})
			return
		}
	}
	if docType == "TUG3_4_PENERIMAAN" &&
		(trimmedPtr(req.PhotoItemURL) != nil || trimmedPtr(req.PhotoDeliveryOrderURL) != nil) {
		c.JSON(http.StatusBadRequest, gin.H{
			"success": false,
			"message": "Foto TUG 3/4 harus diunggah setelah draft dibuat.",
		})
		return
	}
	if docType == "TUG8_MUTASI_KELUAR" &&
		(trimmedPtr(req.SigInspectorURL) != nil || trimmedPtr(req.SigRecipientURL) != nil) {
		c.JSON(http.StatusBadRequest, gin.H{
			"success": false,
			"message": "Tanda tangan TUG-8 harus dicatat pada tahap workflow, bukan saat pembuatan draft.",
		})
		return
	}
	if (docType == "TUG3_4_PENERIMAAN" || docType == "TUG9_PEMAKAIAN" || docType == "TUG10_RETURN") &&
		(trimmedPtr(req.SigInspectorURL) != nil || trimmedPtr(req.SigRecipientURL) != nil) {
		c.JSON(http.StatusBadRequest, gin.H{
			"success": false,
			"message": "Tanda tangan dokumen harus dicatat server berdasarkan akun yang terautentikasi.",
		})
		return
	}

	if len(req.Items) == 0 || len(req.Items) > 100 {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Transaksi harus memuat 1 sampai 100 item."})
		return
	}

	transactionDate := time.Now().Format("2006-01-02")
	if req.TransactionDate != nil && strings.TrimSpace(*req.TransactionDate) != "" {
		transactionDate = strings.TrimSpace(*req.TransactionDate)
	}

	itemPayload := make([]map[string]interface{}, 0, len(req.Items))
	for _, item := range req.Items {
		if _, err := uuid.Parse(strings.TrimSpace(item.ItemID)); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "ID material pada rincian item tidak valid."})
			return
		}
		if item.Quantity <= 0 {
			c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Jumlah pada rincian item harus lebih besar dari nol."})
			return
		}

		condition := strings.ToUpper(strings.TrimSpace(item.Condition))
		if condition == "" {
			condition = "BAIK"
		}
		entry := map[string]interface{}{
			"item_id":    strings.TrimSpace(item.ItemID),
			"quantity":   item.Quantity,
			"unit_price": item.UnitPrice,
			"condition":  condition,
		}
		if item.Remarks != "" {
			entry["remarks"] = item.Remarks
		}
		if item.ItemPhotoURL != nil && *item.ItemPhotoURL != "" {
			entry["item_photo_url"] = *item.ItemPhotoURL
		}
		itemPayload = append(itemPayload, entry)
	}

	if docType == "TUG3_4_PENERIMAAN" && req.ContractID != nil {
		contractID, err := uuid.Parse(strings.TrimSpace(*req.ContractID))
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "ID kontrak tidak valid."})
			return
		}
		var allowedItemIDs []uuid.UUID
		if err := h.db.Model(&model.ContractItem{}).
			Where("contract_id = ? AND item_id IS NOT NULL", contractID).
			Pluck("item_id", &allowedItemIDs).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Material kontrak belum dapat divalidasi."})
			return
		}
		allowed := make(map[string]struct{}, len(allowedItemIDs))
		for _, itemID := range allowedItemIDs {
			allowed[itemID.String()] = struct{}{}
		}
		for _, item := range req.Items {
			itemID := strings.TrimSpace(item.ItemID)
			if _, exists := allowed[itemID]; !exists {
				c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Material pada pengadaan kontrak hanya boleh berasal dari daftar kontrak."})
				return
			}
		}
	}

	payload := map[string]interface{}{
		"doc_type":         docType,
		"transaction_date": transactionDate,
		"items":            itemPayload,
	}
	if id := actorID(c); id != nil {
		payload["submitted_by"] = id.String()
	}
	assignUUID := func(key string, value *string) {
		if parsed := uuidPtr(value); parsed != nil {
			payload[key] = parsed.String()
		}
	}
	assignUUID("source_warehouse_id", req.SourceWarehouseID)
	assignUUID("target_warehouse_id", req.TargetWarehouseID)
	assignUUID("target_unit_id", req.TargetUnitID)
	assignUUID("vendor_id", req.VendorID)
	assignUUID("contract_id", req.ContractID)

	assignText := func(key string, value *string) {
		if trimmed := trimmedPtr(value); trimmed != nil {
			payload[key] = *trimmed
		}
	}
	assignText("request_reference", req.RequestReference)
	assignText("work_name", req.WorkName)
	assignText("function_name", req.FunctionName)
	assignText("handed_over_by", req.HandedOverBy)
	assignText("recipient_name", req.RecipientName)
	assignText("inspector_name", req.InspectorName)
	if docType != "TUG3_4_PENERIMAAN" {
		assignText("photo_delivery_order_url", req.PhotoDeliveryOrderURL)
		assignText("photo_item_url", req.PhotoItemURL)
	}
	assignText("sig_inspector_url", req.SigInspectorURL)
	assignText("sig_recipient_url", req.SigRecipientURL)

	if docType == "TUG3_4_PENERIMAAN" {
		projectCategory := ""
		if req.ProjectCategory != nil {
			projectCategory = strings.ToUpper(strings.TrimSpace(*req.ProjectCategory))
		}
		if !validTUG34ProjectCategory(projectCategory) {
			c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Jenis proyek TUG 3/4 wajib dipilih."})
			return
		}
		payload["project_category"] = projectCategory
		payload["tug9_workflow_version"] = 2
		payload["tug9_workflow_stage"] = "warehouse_head"
	}
	if docType == "TUG9_PEMAKAIAN" {
		payload["tug9_workflow_version"] = 2
		payload["tug9_workflow_stage"] = "warehouse_head"
	}

	// Dokumen bertahap dibuat sebagai DRAFT tanpa nomor; nomor dokumen baru
	// dialokasikan saat publikasi. Dokumen lain langsung memperoleh nomor.
	function := "create_transaction_with_items"
	if stagedDocTypes[docType] {
		function = "create_transaction_draft_with_items"
	}

	var result map[string]interface{}
	var err error
	var autoSignatureReference string
	var autoSignedStages []string
	err = h.db.Transaction(func(dbTx *gorm.DB) error {
		var rpcErr error
		result, rpcErr = callRPC(dbTx, function, payload)
		if rpcErr != nil {
			return rpcErr
		}
		rawID, ok := result["id"].(string)
		if !ok || strings.TrimSpace(rawID) == "" {
			return fmt.Errorf("create transaction RPC did not return an ID")
		}
		transactionID, parseErr := uuid.Parse(rawID)
		if parseErr != nil {
			return fmt.Errorf("create transaction RPC returned an invalid ID: %w", parseErr)
		}
		if docType == "TUG3_4_PENERIMAAN" {
			update := dbTx.Model(&model.Transaction{}).
				Where("id = ?", transactionID).
				Update("project_category", payload["project_category"])
			if update.Error != nil {
				return fmt.Errorf("failed to persist TUG 3/4 project category: %w", update.Error)
			}
			if update.RowsAffected != 1 {
				return fmt.Errorf("transaction was created but project category was not persisted")
			}
		}
		if docType == "TUG10_RETURN" {
			update := dbTx.Model(&model.Transaction{}).
				Where("id = ?", transactionID).
				Updates(map[string]interface{}{
					"tug10_workflow_version": int16(2),
					"tug10_workflow_stage":   "inspector",
				})
			if update.Error != nil {
				return fmt.Errorf("gagal mengaktifkan workflow TUG 10 tiga penanda tangan: %w", update.Error)
			}
			if update.RowsAffected != 1 {
				return fmt.Errorf("transaksi dibuat tetapi workflow TUG 10 tidak berhasil diaktifkan")
			}
		}

		var transaction model.Transaction
		if err := dbTx.First(&transaction, "id = ?", transactionID).Error; err != nil {
			return fmt.Errorf("load newly created transaction: %w", err)
		}
		autoSignedStages, autoSignatureReference, err = h.autoSignCreatorAtCreation(
			c.Request.Context(), c, dbTx, &transaction,
		)
		if err != nil {
			return err
		}
		result["status"] = transaction.Status
		if transaction.DocNumber != nil {
			result["doc_number"] = *transaction.DocNumber
		}
		if transaction.Tug9WorkflowStage != nil {
			result["tug9_workflow_stage"] = *transaction.Tug9WorkflowStage
		}
		if transaction.Tug8WorkflowStage != nil {
			result["tug8_workflow_stage"] = *transaction.Tug8WorkflowStage
		}
		if transaction.Tug10WorkflowStage != nil {
			result["tug10_workflow_stage"] = *transaction.Tug10WorkflowStage
		}
		if len(autoSignedStages) > 0 {
			result["auto_signed_stages"] = autoSignedStages
		}
		return nil
	})
	if err != nil {
		if autoSignatureReference != "" {
			_ = os.Remove(storage.LocalPath(autoSignatureReference))
			if deleteErr := storage.DeleteReference(context.Background(), autoSignatureReference); deleteErr != nil {
				_ = c.Error(deleteErr)
			}
		}
		workflowError(c, err, "Transaksi belum dapat disimpan.")
		return
	}
	if autoSignatureReference != "" && storage.CloudStorageEnabled() {
		_ = os.Remove(storage.LocalPath(autoSignatureReference))
	}

	invalidateAfterWrite()
	if rawID, ok := result["id"].(string); ok {
		if transactionID, parseErr := uuid.Parse(rawID); parseErr == nil {
			if docType == "TUG5_PERMINTAAN" && h.notifications != nil {
				h.notifications.NotifyNewTUG5Request(c.Request.Context(), transactionID)
			}
			h.reconcileSignerNotifications(transactionID)
		}
	}

	status, _ := result["status"].(string)
	message := "Dokumen berhasil dibuat"
	if status == "DRAFT" {
		message = "Draft transaksi berhasil disimpan. Dokumen belum terbit."
	} else if docNumber, ok := result["doc_number"].(string); ok && docNumber != "" {
		message = "Dokumen " + docNumber + " berhasil dibuat"
	}

	c.JSON(http.StatusCreated, gin.H{
		"success":     true,
		"message":     message,
		"transaction": result,
	})
}

// ---------------------------------------------------------------------------
// POST /api/transactions/:id/workflow
// ---------------------------------------------------------------------------

type workflowActionRequest struct {
	Action string  `json:"action" binding:"required"`
	Reason *string `json:"reason"`
}

// WorkflowAction menangani POST /api/transactions/:id/workflow.
func (h *TransactionHandler) WorkflowAction(c *gin.Context) {
	txUUID, err := uuid.Parse(c.Param("id"))
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "ID transaksi tidak valid."})
		return
	}

	var req workflowActionRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Aksi workflow wajib diisi."})
		return
	}

	action := strings.ToUpper(strings.TrimSpace(req.Action))
	actor := ""
	if id := actorID(c); id != nil {
		actor = id.String()
	}

	var tx model.Transaction
	if err := h.db.First(&tx, "id = ?", txUUID).Error; err != nil {
		c.JSON(http.StatusNotFound, gin.H{"success": false, "message": "Transaksi tidak ditemukan."})
		return
	}

	claims := currentClaims(c)
	if claims == nil {
		c.JSON(http.StatusUnauthorized, gin.H{"success": false, "message": "Sesi tidak valid."})
		return
	}

	if claims.HasRole("admin") {
		c.JSON(http.StatusForbidden, gin.H{
			"success": false,
			"message": "Role Administrator hanya bertugas memantau dan tidak dapat mengubah alur workflow dokumen.",
		})
		return
	}

	if !isUserWarehouseAuthorized(claims, &tx) {
		c.JSON(http.StatusForbidden, gin.H{
			"success": false,
			"message": "Akses ditolak: Anda tidak memiliki wewenang pada unit kerja transaksi ini.",
		})
		return
	}

	// Validasi Hak Akses Role terhadap Aksi Workflow
	switch action {
	case "SUBMIT":
		if !claims.HasRole("pic_gudang") && !claims.HasRole("lapangan") {
			c.JSON(http.StatusForbidden, gin.H{
				"success": false,
				"message": "Hanya PIC Gudang atau Petugas Lapangan yang berhak mengajukan dokumen ke tahap Verifikasi.",
			})
			return
		}
	case "VERIFY":
		if !claims.HasRole("pemeriksa") {
			c.JSON(http.StatusForbidden, gin.H{
				"success": false,
				"message": "Hanya Tim Pemeriksa yang berhak memverifikasi dokumen.",
			})
			return
		}
	case "APPROVE":
		if !claims.HasRole("manager") {
			c.JSON(http.StatusForbidden, gin.H{
				"success": false,
				"message": "Hanya Manager Unit yang berhak menyetujui dokumen.",
			})
			return
		}
	case "RETURN_FOR_CORRECTION":
		if !claims.HasRole("manager") {
			c.JSON(http.StatusForbidden, gin.H{
				"success": false,
				"message": "Hanya Manager Unit yang berhak mengembalikan dokumen untuk koreksi.",
			})
			return
		}
	case "PUBLISH":
		if !claims.HasRole("manager") {
			c.JSON(http.StatusForbidden, gin.H{
				"success": false,
				"message": "Hanya Manager Unit yang berhak menerbitkan nomor dan dokumen PDF resmi.",
			})
			return
		}
	}

	reason := ""
	if req.Reason != nil {
		reason = strings.TrimSpace(*req.Reason)
	}

	basePayload := map[string]interface{}{
		"transaction_id": tx.ID.String(),
		"actor_id":       actor,
	}

	var result map[string]interface{}
	var rpcErr error
	var message string

	switch action {
	case "SUBMIT", "VERIFY", "APPROVE":
		if isTUG10VersionTwo(&tx) && action == "SUBMIT" {
			result, rpcErr = callRPC(h.db, "submit_tug10_transaction", basePayload)
		} else {
			basePayload["action"] = action
			result, rpcErr = callRPC(h.db, "advance_transaction_workflow", basePayload)
		}
		message = "Tahap workflow berhasil diubah."

	case "RETURN_FOR_CORRECTION":
		if len(reason) < 3 || len(reason) > 1000 {
			c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Alasan koreksi harus 3 sampai 1000 karakter."})
			return
		}
		basePayload["reason"] = reason
		if isTUG9VersionTwo(&tx) {
			result, rpcErr = callRPC(h.db, "return_tug9_transaction_for_correction", basePayload)
		} else if isTUG8VersionTwo(&tx) {
			result, rpcErr = callRPC(h.db, "return_tug8_transaction_for_correction_v2", basePayload)
		} else if isTUG34VersionTwo(&tx) {
			result, rpcErr = callRPC(h.db, "return_tug34_transaction_for_correction_v2", basePayload)
		} else {
			result, rpcErr = callRPC(h.db, "return_approved_transaction_for_correction", basePayload)
		}
		message = "Dokumen dikembalikan untuk koreksi."

	case "RESUME_CORRECTION":
		result, rpcErr = callRPC(h.db, "resume_transaction_correction", basePayload)
		message = "Koreksi dilanjutkan ke tahap berikutnya."

	case "PUBLISH":
		if tx.Status == "COMPLETED" {
			c.JSON(http.StatusOK, gin.H{
				"success": true,
				"message": "Dokumen sudah diterbitkan.",
				"transaction": gin.H{
					"id":             tx.ID.String(),
					"doc_number":     tx.DocNumber,
					"status":         tx.Status,
					"pdf_signed_url": storage.SignedURLPtr(tx.PdfTugDocURL, requestBaseURL(c)),
				},
			})
			return
		}
		var published map[string]interface{}
		var err error
		if isTUG34VersionTwo(&tx) &&
			(tx.PdfTug3URL == nil || strings.TrimSpace(*tx.PdfTug3URL) == "") {
			published, err = h.publishTUG34TUG3(c, &tx)
		} else {
			published, err = h.publishTransaction(c, &tx)
		}
		if err != nil {
			workflowError(c, err, "Dokumen belum dapat dipublikasikan.")
			return
		}
		invalidateAfterWrite()
		h.reconcileSignerNotifications(txUUID)
		c.JSON(http.StatusOK, gin.H{
			"success":     true,
			"message":     "Dokumen resmi berhasil diterbitkan.",
			"transaction": published,
		})
		return

	default:
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Aksi workflow tidak dikenali."})
		return
	}

	if rpcErr != nil {
		workflowError(c, rpcErr, "Workflow transaksi gagal diproses.")
		return
	}

	invalidateAfterWrite()
	h.reconcileSignerNotifications(txUUID)

	// Kembalikan detail terbaru agar antarmuka langsung tersinkron.
	var refreshed model.Transaction
	if err := h.baseTransactionQuery().First(&refreshed, "id = ?", txUUID).Error; err == nil {
		c.JSON(http.StatusOK, gin.H{
			"success":     true,
			"message":     message,
			"transaction": h.buildDetailPayload(c, &refreshed),
		})
		return
	}

	c.JSON(http.StatusOK, gin.H{"success": true, "message": message, "transaction": result})
}

// publishTransaction menjalankan alur publikasi: alokasi nomor dokumen,
// pembuatan berkas PDF resmi, lalu penandaan COMPLETED.
type tug9SignatureVerification struct {
	Stage    string
	ActorID  *uuid.UUID
	Name     string
	Title    string
	SignedAt time.Time
	Token    string
	QRCode   []byte
}

func generateSignatureVerificationQR() (string, []byte, error) {
	token, err := documentverification.GenerateToken()
	if err != nil {
		return "", nil, err
	}
	verificationURL, err := documentverification.VerificationURL(os.Getenv("PUBLIC_VERIFICATION_BASE_URL"), token)
	if err != nil {
		return "", nil, err
	}
	qrCode, err := documentverification.GenerateQRCode(verificationURL)
	if err != nil {
		return "", nil, err
	}
	return token, qrCode, nil
}

func renewSignatureVerificationQR(signer *tug9SignatureVerification) error {
	token, qrCode, err := generateSignatureVerificationQR()
	if err != nil {
		return err
	}
	signer.Token = token
	signer.QRCode = qrCode
	return nil
}

func (s tug9SignatureVerification) snapshot() verificationSigner {
	signedAt := s.SignedAt
	return verificationSigner{
		Stage:    s.Stage,
		Name:     s.Name,
		Title:    s.Title,
		SignedAt: &signedAt,
	}
}

func isTUG9VersionTwo(tx *model.Transaction) bool {
	return tx != nil &&
		tx.DocType == "TUG9_PEMAKAIAN" &&
		tx.Tug9WorkflowVersion != nil &&
		*tx.Tug9WorkflowVersion == 2
}

func isTUG10VersionTwo(tx *model.Transaction) bool {
	return tx != nil &&
		tx.DocType == "TUG10_RETURN" &&
		tx.Tug10WorkflowVersion != nil &&
		*tx.Tug10WorkflowVersion == 2
}

func isTUG8VersionTwo(tx *model.Transaction) bool {
	return tx != nil &&
		tx.DocType == "TUG8_MUTASI_KELUAR" &&
		tx.Tug8WorkflowVersion != nil &&
		*tx.Tug8WorkflowVersion == 2
}

// isTUG34VersionTwo mengembalikan true jika transaksi TUG3_4_PENERIMAAN
// menggunakan alur tiga tanda tangan V2 (warehouse_head → inspector → approval).
// Field tug9_workflow_version digunakan bersama untuk TUG3_4 agar tidak memerlukan
// kolom database baru; nilai 2 mengaktifkan alur V2.
func isTUG34VersionTwo(tx *model.Transaction) bool {
	return tx != nil &&
		tx.DocType == "TUG3_4_PENERIMAAN" &&
		tx.Tug9WorkflowVersion != nil &&
		*tx.Tug9WorkflowVersion == 2
}

func validTUG34ProjectCategory(category string) bool {
	switch category {
	case "KIT_AMC", "DISTRIBUSI", "GI", "GP", "GI_GP":
		return true
	default:
		return false
	}
}

func tug34CommitteeForProject(category string) ([]pdf.TUG4CommitteeMember, error) {
	var names [5]pdf.TUG4CommitteeMember
	switch category {
	case "KIT_AMC":
		names = [5]pdf.TUG4CommitteeMember{
			{Role: "Anggota1", Name: "Gusti M. Noor Arifin", Position: "Asisten Manager Operasi Pembangkit"},
			{Role: "Anggota2", Name: "Sofyan Hartopo", Position: "Team Leader Logistik"},
			{Role: "Anggota3", Name: "Agus Tego Santoso", Position: "Manager Unit Layanan Pembangkit Tersebar Kalselteng"},
			{Role: "Anggota4", Name: "Muchlis Aditya", Position: "Admin Logistik Pembangkit"},
			{Role: "Anggota5", Name: "Maolana Ikhwani", Position: "Team Leader Pusat Listrik Kotabaru"},
		}
	case "DISTRIBUSI":
		names = [5]pdf.TUG4CommitteeMember{
			{Role: "Anggota1", Name: "Akbar Kurnia Octavianto", Position: "Manager Unit Layanan Banjarmasin"},
			{Role: "Anggota2", Name: "Sofyan Hartopo", Position: "Team Leader Logistik"},
			{Role: "Anggota3", Name: "Suharji", Position: "Team Leader Operasi Unit Layanan Banjarmasin"},
			{Role: "Anggota4", Name: "Norman", Position: "PIC Gudang"},
			{Role: "Anggota5", Name: "Siti Syeva", Position: "Operator Beyond KWH"},
		}
	case "GI_GP":
		names = [5]pdf.TUG4CommitteeMember{
			{Role: "Anggota1", Name: "Albar Ma'rifat", Position: "Asman Ops Distribusi, Transmisi & Pelayanan Pelanggan"},
			{Role: "Anggota2", Name: "Sofyan Hartopo", Position: "TL Adm. Log"},
			{Role: "Anggota3", Name: "Septiana Dewi Lestari", Position: "TL Keuangan & Adm."},
			{Role: "Anggota4", Name: "M. Iqbal Rizkyawan", Position: "Koord. GI 20 kV KSKT"},
			{Role: "Anggota5", Name: "Rizki Sesario", Position: "Koord. PGP Transmisi KSKT"},
		}
	case "GI":
		names = [5]pdf.TUG4CommitteeMember{
			{Role: "Anggota1", Name: "Albar Ma'rifat", Position: "Asisten Manager Operasi Distribusi, Transmisi & Pelayanan Pelanggan"},
			{Role: "Anggota2", Name: "Sofyan Hartopo", Position: "Team Leader Logistik"},
			{Role: "Anggota3", Name: "Septiana Dewi Lestari", Position: "Team Leader Keuangan & Administrasi"},
			{Role: "Anggota4", Name: "M. Iqbal Rizkyawan", Position: "Koordinator Gardu Induk 20kV Kalselteng"},
		}
	case "GP":
		names = [5]pdf.TUG4CommitteeMember{
			{Role: "Anggota1", Name: "Albar Ma'rifat", Position: "Asisten Manager Operasi Distribusi, Transmisi & Pelayanan Pelanggan"},
			{Role: "Anggota2", Name: "Sofyan Hartopo", Position: "Team Leader Logistik"},
			{Role: "Anggota3", Name: "Septiana Dewi Lestari", Position: "Team Leader Keuangan & Administrasi"},
			{Role: "Anggota4", Name: "Rizki Sesario", Position: "Koordinator Petugas Ground Patrol Transmisi Kalselteng"},
		}
	default:
		return nil, fmt.Errorf("jenis proyek TUG 3/4 tidak dikenal: %q", category)
	}
	if category == "GI" || category == "GP" {
		return names[:4], nil
	}
	return names[:], nil
}

func (h *TransactionHandler) prepareTUG9SignatureVerifications(tx *model.Transaction) ([]tug9SignatureVerification, error) {
	type signedEvent struct {
		Stage     string     `gorm:"column:stage"`
		ActorID   *uuid.UUID `gorm:"column:actor_id"`
		Name      string     `gorm:"column:signer_name"`
		RoleTitle string     `gorm:"column:role_title"`
		SignedAt  time.Time  `gorm:"column:signed_at"`
	}
	var events []signedEvent
	if err := h.db.Raw(`
		SELECT audit.reason AS stage,
		       audit.actor_id,
		       COALESCE(NULLIF(btrim(signer.full_name), ''), '') AS signer_name,
		       COALESCE(NULLIF(btrim(officer.role_title), ''), '') AS role_title,
		       audit.created_at AS signed_at
		FROM transaction_audit_events AS audit
		JOIN transactions AS tx ON tx.id = audit.transaction_id
		LEFT JOIN users AS signer ON signer.id = audit.actor_id
		LEFT JOIN operational_units AS target_unit ON target_unit.id = tx.target_unit_id
		LEFT JOIN warehouses AS destination ON destination.id = COALESCE(target_unit.warehouse_id, tx.target_warehouse_id)
		LEFT JOIN LATERAL (
		    SELECT assigned_officer.role_title
		    FROM warehouse_officers AS assigned_officer
		    WHERE assigned_officer.user_id = audit.actor_id
		      AND NULLIF(btrim(assigned_officer.role_title), '') IS NOT NULL
		      AND (
		            (audit.reason = 'approval'
		             AND assigned_officer.position_type = 'MANAGER'
		             AND assigned_officer.warehouse_id = destination.id)
		         OR (audit.reason = 'warehouse_head'
		             AND assigned_officer.position_type = 'PIC_GUDANG'
		             AND assigned_officer.warehouse_id = CASE
		                 WHEN tx.doc_type IN ('TUG3_4_PENERIMAAN', 'TUG10_RETURN') THEN destination.id
		                 ELSE tx.source_warehouse_id
		             END)
		         OR (audit.reason = 'inspector'
		             AND assigned_officer.position_type = 'PEMERIKSA'
		             AND assigned_officer.warehouse_id = CASE
		                 WHEN tx.doc_type = 'TUG3_4_PENERIMAAN' THEN destination.id
		                 ELSE tx.source_warehouse_id
		             END)
		         OR (audit.reason = 'verification'
		             AND assigned_officer.position_type = 'PEMERIKSA'
		             AND assigned_officer.warehouse_id = CASE
		                 WHEN tx.doc_type = 'TUG3_4_PENERIMAAN' THEN destination.id
		                 ELSE tx.source_warehouse_id
		             END)
		         OR (audit.reason = 'recipient'
		             AND (
		                 (tx.doc_type = 'TUG8_MUTASI_KELUAR'
		                  AND assigned_officer.warehouse_id = destination.id)
		                 OR (tx.doc_type <> 'TUG8_MUTASI_KELUAR'
		                     AND assigned_officer.warehouse_id IN (tx.source_warehouse_id, destination.id))
		             ))
		      )
		    ORDER BY assigned_officer.id
		    LIMIT 1
		) AS officer ON TRUE
		WHERE audit.transaction_id = ?
		  AND audit.event_type = 'SIGNED'
		  AND audit.reason IN ('warehouse_head', 'inspector', 'verification', 'recipient', 'approval')
		  AND NOT (
		      tx.doc_type = 'TUG3_4_PENERIMAAN'
		      AND tx.tug9_workflow_version = 2
		      AND audit.reason = 'recipient'
		  )
		ORDER BY audit.created_at DESC
	`, tx.ID).Scan(&events).Error; err != nil {
		return nil, fmt.Errorf("gagal membaca catatan tanda tangan transaksi: %w", err)
	}

	latest := make(map[string]signedEvent, 5)
	for _, event := range events {
		if _, exists := latest[event.Stage]; !exists {
			latest[event.Stage] = event
		}
	}
	if tx.SigRecipientURL != nil && !isTUG34VersionTwo(tx) {
		var external struct {
			Name      string    `gorm:"column:signer_name_snapshot"`
			RoleTitle string    `gorm:"column:signer_role_title_snapshot"`
			SignedAt  time.Time `gorm:"column:signed_at"`
		}
		result := h.db.Table("transaction_recipient_signatures").
			Select("signer_name_snapshot, signer_role_title_snapshot, signed_at").
			Where("transaction_id = ? AND signature_reference = ?", tx.ID, *tx.SigRecipientURL).
			Limit(1).
			Find(&external)
		if result.Error != nil {
			return nil, fmt.Errorf("gagal membaca snapshot penerima eksternal: %w", result.Error)
		}
		if result.RowsAffected > 0 {
			latest["recipient"] = signedEvent{
				Stage: "recipient", Name: external.Name,
				RoleTitle: external.RoleTitle, SignedAt: external.SignedAt,
			}
		}
	}
	unit := ""
	if tx.TargetUnit != nil {
		unit = tx.TargetUnit.UnitName
	}
	if unit == "" && tx.TargetWarehouse != nil {
		unit = tx.TargetWarehouse.Name
	}
	knownByTitle, knownByName := "", ""
	if tx.KnownByTitle != nil {
		knownByTitle = *tx.KnownByTitle
	}
	if tx.KnownByName != nil {
		knownByName = *tx.KnownByName
	}
	titles := map[string]string{
		"warehouse_head": "Kepala Gudang",
		"inspector":      "Petugas Pemeriksa",
		"verification":   "Verifikator",
		"recipient":      "Petugas Lapangan",
		"approval":       tug9ApprovalTitle(knownByTitle, unit),
	}
	if isTUG10VersionTwo(tx) {
		titles["inspector"] = "Pemeriksa"
		titles["warehouse_head"] = "Kepala Gudang"
		titles["approval"] = "Manager Unit"
	}
	if tx.DocType == "TUG8_MUTASI_KELUAR" {
		titles["recipient"] = "PIC Gudang Tujuan"
	}
	stages := signatureVerificationStages(tx)
	signers := make([]tug9SignatureVerification, 0, len(stages))
	for _, stage := range stages {
		event, exists := latest[stage]
		externalRecipient := stage == "recipient" && event.ActorID == nil
		if !exists || (!externalRecipient && (event.ActorID == nil || *event.ActorID == uuid.Nil)) || event.SignedAt.IsZero() {
			return nil, fmt.Errorf("catatan tanda tangan %s tidak ditemukan", stage)
		}
		name := strings.TrimSpace(event.Name)
		if name == "" && stage == "approval" {
			name = strings.TrimSpace(knownByName)
		}
		if name == "" {
			return nil, fmt.Errorf("nama penanda tangan %s tidak tersedia", stage)
		}
		title := strings.TrimSpace(event.RoleTitle)
		if title == "" {
			title = titles[stage]
		}
		token, qrCode, err := generateSignatureVerificationQR()
		if err != nil {
			return nil, err
		}
		signers = append(signers, tug9SignatureVerification{
			Stage:    stage,
			ActorID:  event.ActorID,
			Name:     name,
			Title:    title,
			SignedAt: event.SignedAt,
			Token:    token,
			QRCode:   qrCode,
		})
	}
	return signers, nil
}

func signatureVerificationStages(tx *model.Transaction) []string {
	if tx == nil {
		return nil
	}
	switch tx.DocType {
	case "TUG3_4_PENERIMAAN":
		if isTUG34VersionTwo(tx) {
			return []string{"warehouse_head", "inspector", "approval"}
		}
		return []string{"inspector", "recipient", "verification", "approval"}
	case "TUG8_MUTASI_KELUAR":
		if isTUG8VersionTwo(tx) {
			return []string{"warehouse_head", "inspector", "recipient", "approval"}
		}
		return []string{"inspector", "recipient", "verification", "approval"}
	case "TUG9_PEMAKAIAN":
		if isTUG9VersionTwo(tx) {
			return []string{"warehouse_head", "inspector", "recipient", "approval"}
		}
		return []string{"inspector", "recipient", "verification", "approval"}
	case "TUG10_RETURN":
		if isTUG10VersionTwo(tx) {
			return []string{"inspector", "warehouse_head", "approval"}
		}
		return []string{"inspector", "recipient", "verification", "approval"}
	default:
		return nil
	}
}

func (h *TransactionHandler) publishTransaction(c *gin.Context, tx *model.Transaction) (map[string]interface{}, error) {
	if missing := missingPublicationSignatures(tx); len(missing) > 0 {
		return nil, fmt.Errorf("incomplete signatures: %s", strings.Join(missing, ", "))
	}
	if isTUG34VersionTwo(tx) {
		if tx.PhotoItemURL == nil || strings.TrimSpace(*tx.PhotoItemURL) == "" ||
			tx.PhotoDeliveryOrderURL == nil || strings.TrimSpace(*tx.PhotoDeliveryOrderURL) == "" {
			return nil, fmt.Errorf("foto barang dan surat jalan wajib diunggah sebelum PDF TUG-4 diterbitkan")
		}
		if tx.PdfTug3URL == nil || strings.TrimSpace(*tx.PdfTug3URL) == "" {
			return nil, fmt.Errorf("PDF TUG-3 harus diterbitkan sebelum PDF TUG-4")
		}
		complete, err := h.tug34SecondarySignaturesComplete(tx.ID)
		if err != nil {
			return nil, err
		}
		if !complete {
			return nil, fmt.Errorf("tanda tangan empat anggota TUG-4 yang belum memakai tanda tangan Kepala Gudang belum lengkap")
		}
	}

	prepareFunction := "prepare_transaction_publication"
	if isTUG10VersionTwo(tx) {
		prepareFunction = "prepare_tug10_publication"
	}
	prepared, err := callRPC(h.db, prepareFunction, map[string]interface{}{
		"transaction_id": tx.ID.String(),
		"actor_id":       safeActorString(c),
	})
	if err != nil {
		return nil, err
	}

	var updated model.Transaction
	if err := h.baseTransactionQuery().First(&updated, "id = ?", tx.ID).Error; err != nil {
		return nil, err
	}

	var signerVerifications []tug9SignatureVerification
	if len(signatureVerificationStages(&updated)) > 0 {
		if isTUG34VersionTwo(&updated) &&
			updated.PdfTug3URL != nil &&
			strings.TrimSpace(*updated.PdfTug3URL) != "" {
			signerVerifications, err = h.prepareTUG34TUG4SignatureVerifications(&updated)
		} else {
			signerVerifications, err = h.prepareTUG9SignatureVerifications(&updated)
		}
		if err != nil {
			return nil, err
		}
	}
	var tug3SignerVerifications []tug9SignatureVerification
	if updated.DocType == "TUG3_4_PENERIMAAN" &&
		(updated.PdfTug3URL == nil || strings.TrimSpace(*updated.PdfTug3URL) == "") {
		tug3SignerVerifications, err = h.prepareTUG9SignatureVerifications(&updated)
		if err != nil {
			return nil, err
		}
	}

	token, err := documentverification.GenerateToken()
	if err != nil {
		return nil, err
	}
	verificationURL, err := documentverification.VerificationURL(os.Getenv("PUBLIC_VERIFICATION_BASE_URL"), token)
	if err != nil {
		return nil, err
	}
	var tug3Token string
	var tug3VerificationURL string
	if updated.DocType == "TUG3_4_PENERIMAAN" &&
		(updated.PdfTug3URL == nil || strings.TrimSpace(*updated.PdfTug3URL) == "") {
		tug3Token, err = documentverification.GenerateToken()
		if err != nil {
			return nil, fmt.Errorf("gagal membuat token verifikasi PDF TUG-3: %w", err)
		}
		tug3VerificationURL, err = documentverification.VerificationURL(os.Getenv("PUBLIC_VERIFICATION_BASE_URL"), tug3Token)
		if err != nil {
			return nil, fmt.Errorf("gagal membuat URL verifikasi PDF TUG-3: %w", err)
		}
	}

	// TUG 3/4 menghasilkan dua dokumen dengan nomor transaksi yang sama.
	pdfBytes, err := h.renderTransactionPdf(c, &updated, signerVerifications)
	if err != nil {
		return nil, err
	}
	var tug3PDFBytes []byte
	if updated.DocType == "TUG3_4_PENERIMAAN" &&
		(!isTUG34VersionTwo(&updated) || updated.PdfTug3URL == nil || strings.TrimSpace(*updated.PdfTug3URL) == "") {
		ctx := context.Background()
		if c != nil && c.Request != nil {
			ctx = c.Request.Context()
		}
		docNumber := ""
		if updated.DocNumber != nil {
			docNumber = strings.TrimSpace(*updated.DocNumber)
		}
		tug3PDFBytes, err = renderTUG3TransactionPdf(ctx, &updated, docNumber, tug3SignerVerifications)
		if err != nil {
			return nil, err
		}
	}

	filename := uuid.NewString() + ".pdf"
	dir := filepath.Join(storage.DirDocument, updated.ID.String())
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, fmt.Errorf("gagal membuat direktori dokumen: %w", err)
	}
	absolute := filepath.Join(dir, filename)
	if err := os.WriteFile(absolute, pdfBytes, 0o644); err != nil {
		return nil, fmt.Errorf("gagal menyimpan berkas PDF: %w", err)
	}

	reference := storage.DocumentReference(updated.ID.String(), filename)
	ctx := context.Background()
	if c != nil && c.Request != nil {
		ctx = c.Request.Context()
	}
	reference, err = storage.UploadFile(ctx, reference, absolute, "application/pdf")
	if err != nil {
		_ = os.Remove(absolute)
		return nil, fmt.Errorf("gagal mengunggah PDF ke penyimpanan file: %w", err)
	}
	if storage.CloudStorageEnabled() {
		defer os.Remove(absolute)
	}
	var tug3Absolute string
	var tug3Reference string
	if len(tug3PDFBytes) > 0 {
		tug3Filename := uuid.NewString() + "-tug3.pdf"
		tug3Absolute = filepath.Join(dir, tug3Filename)
		if err := os.WriteFile(tug3Absolute, tug3PDFBytes, 0o644); err != nil {
			_ = os.Remove(absolute)
			_ = storage.DeleteReference(context.Background(), reference)
			return nil, fmt.Errorf("gagal menyimpan berkas PDF TUG-3: %w", err)
		}
		tug3Reference = storage.DocumentReference(updated.ID.String(), tug3Filename)
		tug3Reference, err = storage.UploadFile(ctx, tug3Reference, tug3Absolute, "application/pdf")
		if err != nil {
			_ = os.Remove(absolute)
			_ = os.Remove(tug3Absolute)
			_ = storage.DeleteReference(context.Background(), reference)
			return nil, fmt.Errorf("gagal mengunggah PDF TUG-3 ke penyimpanan file: %w", err)
		}
		if storage.CloudStorageEnabled() {
			defer os.Remove(tug3Absolute)
		}
	}
	removeGeneratedFiles := func() {
		_ = os.Remove(absolute)
		if deleteErr := storage.DeleteReference(context.Background(), reference); deleteErr != nil {
			slog.Error("failed to remove uncommitted PDF from file storage", "error", deleteErr)
		}
		if tug3Absolute != "" {
			_ = os.Remove(tug3Absolute)
			if deleteErr := storage.DeleteReference(context.Background(), tug3Reference); deleteErr != nil {
				slog.Error("failed to remove uncommitted TUG-3 PDF from file storage", "error", deleteErr)
			}
		}
	}
	cleanupPendingPublication := func(cause error, reason string, pending ...*model.DocumentVerification) error {
		var cleanupErrors []error
		for _, record := range pending {
			if record == nil {
				continue
			}
			if revokeErr := h.revokePendingDocumentVerification(record.ID, reason); revokeErr != nil {
				cleanupErrors = append(cleanupErrors, revokeErr)
			}
		}
		removeGeneratedFiles()
		if len(cleanupErrors) > 0 {
			return fmt.Errorf("%w; verifikasi sementara gagal dibersihkan: %v", cause, errors.Join(cleanupErrors...))
		}
		return cause
	}
	documentHash, err := documentverification.HashFile(absolute)
	if err != nil {
		removeGeneratedFiles()
		return nil, err
	}
	signerSnapshot := make([]verificationSigner, 0, len(signerVerifications))
	for _, signer := range signerVerifications {
		signerSnapshot = append(signerSnapshot, signer.snapshot())
	}
	documentKind := "PRIMARY"
	if updated.DocType == "TUG3_4_PENERIMAAN" {
		documentKind = "TUG4"
	}
	verification, err := h.createPendingDocumentVerification(&updated, c, token, documentHash, reference, documentKind, signerSnapshot)
	if err != nil {
		removeGeneratedFiles()
		return nil, err
	}
	if err := h.createPendingSignatureVerifications(verification.ID, signerVerifications); err != nil {
		return nil, cleanupPendingPublication(err, "Gagal menyimpan verifikasi tanda tangan.", verification)
	}
	verifications := []*model.DocumentVerification{verification}
	var tug3DocumentHash string
	if tug3Reference != "" {
		tug3DocumentHash, err = documentverification.HashFile(tug3Absolute)
		if err != nil {
			return nil, cleanupPendingPublication(err, "Gagal menghitung fingerprint PDF TUG-3.", verification)
		}
		tug3SignerSnapshot := make([]verificationSigner, 0, len(tug3SignerVerifications))
		for _, signer := range tug3SignerVerifications {
			tug3SignerSnapshot = append(tug3SignerSnapshot, signer.snapshot())
		}
		tug3Verification, verificationErr := h.createPendingDocumentVerification(
			&updated,
			c,
			tug3Token,
			tug3DocumentHash,
			tug3Reference,
			"TUG3",
			tug3SignerSnapshot,
		)
		if verificationErr != nil {
			return nil, cleanupPendingPublication(verificationErr, "Gagal menyimpan verifikasi PDF TUG-3.", verification)
		}
		if err := h.createPendingSignatureVerifications(tug3Verification.ID, tug3SignerVerifications); err != nil {
			return nil, cleanupPendingPublication(
				err,
				"Gagal menyimpan verifikasi tanda tangan PDF TUG-3.",
				verification,
				tug3Verification,
			)
		}
		verifications = append(verifications, tug3Verification)
	}

	var result map[string]interface{}
	err = h.db.Transaction(func(dbTx *gorm.DB) error {
		if tug3Reference != "" {
			if err := dbTx.Model(&model.Transaction{}).
				Where("id = ?", updated.ID).
				Update("pdf_tug3_url", tug3Reference).Error; err != nil {
				return fmt.Errorf("gagal menyimpan referensi PDF TUG-3: %w", err)
			}
		}
		var rpcErr error
		result, rpcErr = callRPC(dbTx, "complete_transaction_publication", map[string]interface{}{
			"transaction_id": updated.ID.String(),
			"actor_id":       safeActorString(c),
			"pdf_reference":  reference,
		})
		return rpcErr
	})
	if err != nil {
		var revokeErrs []error
		for _, pending := range verifications {
			if revokeErr := h.revokePendingDocumentVerification(pending.ID, "Publikasi transaksi gagal diselesaikan."); revokeErr != nil {
				revokeErrs = append(revokeErrs, revokeErr)
			}
		}
		if len(revokeErrs) > 0 {
			removeGeneratedFiles()
			return nil, fmt.Errorf("gagal menyelesaikan publikasi: %w (gagal menonaktifkan %d catatan verifikasi sementara)", err, len(revokeErrs))
		}
		removeGeneratedFiles()
		return nil, err
	}
	if err := h.activateDocumentVerifications(verifications, updated.ID, c); err != nil {
		return nil, fmt.Errorf("dokumen telah dipublikasikan, tetapi aktivasi verifikasi gagal: %w", err)
	}

	result["pdf_signed_url"] = storage.SignedURL(reference, requestBaseURL(c))
	if updated.DocType == "TUG3_4_PENERIMAAN" {
		tug3ForNotification := tug3Reference
		if tug3ForNotification == "" && updated.PdfTug3URL != nil {
			tug3ForNotification = *updated.PdfTug3URL
		}
		if err := h.notifyTUG34Publication(c, &updated, reference, tug3ForNotification, result); err != nil {
			return nil, err
		}
	}
	if tug3Reference != "" {
		signedTUG3URL := storage.SignedURL(tug3Reference, requestBaseURL(c))
		result["pdf_tug3_url"] = signedTUG3URL
		result["pdf_tug3_signed_url"] = signedTUG3URL
	} else if updated.PdfTug3URL != nil && strings.TrimSpace(*updated.PdfTug3URL) != "" {
		signedTUG3URL := storage.SignedURL(*updated.PdfTug3URL, requestBaseURL(c))
		result["pdf_tug3_url"] = signedTUG3URL
		result["pdf_tug3_signed_url"] = signedTUG3URL
	}
	result["verification_url"] = verificationURL
	result["document_sha256"] = documentHash
	result["document_version"] = verification.DocumentVersion
	if tug3Reference != "" {
		result["pdf_tug3_verification_url"] = tug3VerificationURL
		result["pdf_tug3_sha256"] = tug3DocumentHash
	}
	_ = prepared
	return result, nil
}

func missingPublicationSignatures(tx *model.Transaction) []string {
	required := []struct {
		label     string
		reference *string
	}{}
	for _, stage := range signatureVerificationStages(tx) {
		var label string
		var reference *string
		switch stage {
		case "warehouse_head":
			label, reference = "Kepala Gudang", tx.SigWarehouseHeadURL
		case "inspector":
			label, reference = "Pemeriksa", tx.SigInspectorURL
		case "verification":
			label, reference = "Verifikasi", tx.SigVerificationURL
		case "recipient":
			label, reference = "Penerima", tx.SigRecipientURL
		case "approval":
			label, reference = "Approval", tx.SigApprovalURL
			if isTUG9VersionTwo(tx) || isTUG8VersionTwo(tx) || isTUG34VersionTwo(tx) {
				label = "Manager Unit"
			}
		}
		required = append(required, struct {
			label     string
			reference *string
		}{label, reference})
	}

	missing := make([]string, 0)
	for _, signature := range required {
		if signature.reference == nil || strings.TrimSpace(*signature.reference) == "" {
			missing = append(missing, signature.label)
		}
	}
	return missing
}

func (h *TransactionHandler) createPendingDocumentVerification(
	tx *model.Transaction,
	c *gin.Context,
	token string,
	documentHash string,
	pdfReference string,
	documentKind string,
	signersSnapshot []verificationSigner,
) (*model.DocumentVerification, error) {
	signerSnapshot := signersSnapshot
	if len(signerSnapshot) == 0 {
		signerSnapshot = make([]verificationSigner, 0, 5)
		approvalTitle := "Pejabat Penyetuju"
		if tx.KnownByTitle != nil && strings.TrimSpace(*tx.KnownByTitle) != "" {
			approvalTitle = strings.TrimSpace(*tx.KnownByTitle)
		}
		var signers []struct {
			stage string
			name  *string
			title string
		}
		if isTUG34VersionTwo(tx) {
			signers = []struct {
				stage string
				name  *string
				title string
			}{
				{"warehouse_head", nil, "Kepala Gudang"},
				{"inspector", tx.InspectorName, "Petugas Pemeriksa"},
				{"approval", tx.KnownByName, approvalTitle},
			}
		} else {
			signers = []struct {
				stage string
				name  *string
				title string
			}{
				{"inspector", tx.InspectorName, "Petugas Pemeriksa"},
				{"recipient", tx.RecipientName, "Penerima"},
				{"warehouse_head", nil, "Kepala Gudang"},
				{"verification", tx.KnownByName, approvalTitle},
				{"approval", tx.KnownByName, approvalTitle},
			}
		}
		for _, signer := range signers {
			entry := verificationSigner{Stage: signer.stage, Title: signer.title}
			if signer.name != nil {
				entry.Name = strings.TrimSpace(*signer.name)
			}
			signerSnapshot = append(signerSnapshot, entry)
		}
	}
	snapshotJSON, err := json.Marshal(signerSnapshot)
	if err != nil {
		return nil, fmt.Errorf("gagal menyusun snapshot penandatangan: %w", err)
	}

	var issuedBy *uuid.UUID
	if actor := actorID(c); actor != nil {
		issuedBy = actor
	}

	var verification model.DocumentVerification
	err = h.db.Transaction(func(dbTx *gorm.DB) error {
		var lockedTransactionID string
		if err := dbTx.Raw(
			"SELECT id FROM transactions WHERE id = ? FOR UPDATE",
			tx.ID,
		).Scan(&lockedTransactionID).Error; err != nil {
			return fmt.Errorf("gagal mengunci transaksi untuk versi dokumen: %w", err)
		}
		if strings.TrimSpace(lockedTransactionID) == "" {
			return fmt.Errorf("transaksi tidak ditemukan saat menyimpan verifikasi dokumen")
		}

		if err := dbTx.Model(&model.DocumentVerification{}).
			Where("transaction_id = ? AND document_kind = ?", tx.ID, documentKind).
			Select("COALESCE(MAX(document_version), 0)").
			Scan(&verification.DocumentVersion).Error; err != nil {
			return fmt.Errorf("gagal menentukan versi dokumen verifikasi: %w", err)
		}
		verification.DocumentVersion++
		verification.TransactionID = tx.ID
		verification.DocumentKind = documentKind
		verification.DocType = tx.DocType
		if tx.DocNumber != nil {
			verification.DocNumber = strings.TrimSpace(*tx.DocNumber)
		}
		if verification.DocNumber == "" {
			return fmt.Errorf("nomor dokumen belum tersedia untuk verifikasi")
		}
		verification.TokenHash = documentverification.HashToken(token)
		verification.DocumentSHA256 = documentHash
		verification.PDFReference = pdfReference
		verification.SignerSnapshot = string(snapshotJSON)
		verification.IssuedBy = issuedBy
		verification.IssuedAt = time.Now().UTC()
		verification.Status = "PENDING"
		verification.CreatedAt = verification.IssuedAt

		if err := dbTx.Create(&verification).Error; err != nil {
			return fmt.Errorf("gagal menyimpan verifikasi dokumen: %w", err)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &verification, nil
}

func (h *TransactionHandler) createPendingSignatureVerifications(
	documentVerificationID uuid.UUID,
	signers []tug9SignatureVerification,
) error {
	if len(signers) == 0 {
		return nil
	}
	records := make([]model.DocumentSignatureVerification, 0, len(signers))
	for _, signer := range signers {
		records = append(records, model.DocumentSignatureVerification{
			DocumentVerificationID: documentVerificationID,
			Stage:                  signer.Stage,
			ActorID:                signer.ActorID,
			SignerName:             signer.Name,
			SignerTitle:            signer.Title,
			SignedAt:               signer.SignedAt,
			TokenHash:              documentverification.HashToken(signer.Token),
			Status:                 "PENDING",
			CreatedAt:              time.Now().UTC(),
		})
	}
	if err := h.db.Create(&records).Error; err != nil {
		return fmt.Errorf("gagal menyimpan QR verifikasi tanda tangan: %w", err)
	}
	return nil
}

func (h *TransactionHandler) activateDocumentVerifications(
	verifications []*model.DocumentVerification,
	transactionID uuid.UUID,
	c *gin.Context,
) error {
	if len(verifications) == 0 {
		return fmt.Errorf("tidak ada catatan verifikasi dokumen yang akan diaktifkan")
	}
	var revokedBy *uuid.UUID
	if actor := actorID(c); actor != nil {
		revokedBy = actor
	}
	now := time.Now().UTC()
	return h.db.Transaction(func(dbTx *gorm.DB) error {
		for _, verification := range verifications {
			if verification == nil || verification.DocumentKind == "" {
				return fmt.Errorf("jenis dokumen verifikasi tidak tersedia")
			}
			if err := dbTx.Model(&model.DocumentVerification{}).
				Where("transaction_id = ? AND document_kind = ? AND status = ?", transactionID, verification.DocumentKind, "ACTIVE").
				Updates(map[string]interface{}{
					"status":            "REVOKED",
					"revoked_at":        now,
					"revoked_by":        revokedBy,
					"revocation_reason": "Digantikan oleh versi dokumen yang lebih baru.",
				}).Error; err != nil {
				return fmt.Errorf("gagal mencabut verifikasi dokumen %s yang lama: %w", verification.DocumentKind, err)
			}
			if err := dbTx.Model(&model.DocumentSignatureVerification{}).
				Where("document_verification_id IN (?) AND status = ?", dbTx.Model(&model.DocumentVerification{}).
					Select("id").Where("transaction_id = ? AND document_kind = ? AND status = ?", transactionID, verification.DocumentKind, "REVOKED"), "ACTIVE").
				Update("status", "REVOKED").Error; err != nil {
				return fmt.Errorf("gagal mencabut QR tanda tangan dokumen %s yang lama: %w", verification.DocumentKind, err)
			}

			result := dbTx.Model(&model.DocumentVerification{}).
				Where("id = ? AND transaction_id = ? AND document_kind = ? AND status = ?", verification.ID, transactionID, verification.DocumentKind, "PENDING").
				Updates(map[string]interface{}{"status": "ACTIVE"})
			if result.Error != nil {
				return fmt.Errorf("gagal mengaktifkan verifikasi dokumen %s: %w", verification.DocumentKind, result.Error)
			}
			if result.RowsAffected != 1 {
				return fmt.Errorf("catatan verifikasi %s sementara tidak ditemukan atau sudah berubah", verification.DocumentKind)
			}
			if err := dbTx.Model(&model.DocumentSignatureVerification{}).
				Where("document_verification_id = ? AND status = ?", verification.ID, "PENDING").
				Update("status", "ACTIVE").Error; err != nil {
				return fmt.Errorf("gagal mengaktifkan QR tanda tangan dokumen %s: %w", verification.DocumentKind, err)
			}
		}
		return nil
	})
}

func (h *TransactionHandler) revokePendingDocumentVerification(verificationID uuid.UUID, reason string) error {
	now := time.Now().UTC()
	result := h.db.Model(&model.DocumentVerification{}).
		Where("id = ? AND status = ?", verificationID, "PENDING").
		Updates(map[string]interface{}{
			"status":            "REVOKED",
			"revoked_at":        now,
			"revocation_reason": reason,
		})
	if result.Error != nil {
		return fmt.Errorf("gagal menonaktifkan verifikasi dokumen sementara: %w", result.Error)
	}
	if result.RowsAffected != 1 {
		return fmt.Errorf("catatan verifikasi sementara tidak ditemukan atau sudah berubah")
	}
	if err := h.db.Model(&model.DocumentSignatureVerification{}).
		Where("document_verification_id = ? AND status = ?", verificationID, "PENDING").
		Update("status", "REVOKED").Error; err != nil {
		return fmt.Errorf("gagal mencabut QR tanda tangan sementara: %w", err)
	}
	return nil
}

// safeActorString mengembalikan UUID aktor atau string kosong.
func safeActorString(c *gin.Context) string {
	if id := actorID(c); id != nil {
		return id.String()
	}
	return ""
}

// renderTransactionPdf menyusun dokumen PDF resmi transaksi.
func (h *TransactionHandler) renderTransactionPdf(
	c *gin.Context,
	tx *model.Transaction,
	signers []tug9SignatureVerification,
) ([]byte, error) {
	renderCtx := context.Background()
	if c != nil && c.Request != nil {
		renderCtx = c.Request.Context()
	}
	if tx.DocType == "TUG9_PEMAKAIAN" {
		docNumber := ""
		if tx.DocNumber != nil {
			docNumber = strings.TrimSpace(*tx.DocNumber)
		}
		ctx := context.Background()
		if c != nil && c.Request != nil {
			ctx = c.Request.Context()
		}
		return renderTUG9TransactionPdf(ctx, tx, docNumber, signers)
	}
	if tx.DocType == "TUG8_MUTASI_KELUAR" {
		docNumber := ""
		if tx.DocNumber != nil {
			docNumber = strings.TrimSpace(*tx.DocNumber)
		}
		ctx := context.Background()
		if c != nil && c.Request != nil {
			ctx = c.Request.Context()
		}
		return renderTUG8TransactionPdf(ctx, tx, docNumber, signers)
	}
	if tx.DocType == "TUG3_4_PENERIMAAN" {
		docNumber := ""
		if tx.DocNumber != nil {
			docNumber = strings.TrimSpace(*tx.DocNumber)
		}
		ctx := context.Background()
		if c != nil && c.Request != nil {
			ctx = c.Request.Context()
		}
		// Render form TUG-4 (Berita Acara Pemeriksaan Barang)
		return renderTUG4TransactionPdf(ctx, tx, docNumber, signers)
	}
	docNumber := "-"
	if tx.DocNumber != nil && *tx.DocNumber != "" {
		docNumber = *tx.DocNumber
	}

	value := func(p *string) string {
		if p == nil {
			return "-"
		}
		if strings.TrimSpace(*p) == "" {
			return "-"
		}
		return *p
	}

	meta := [][2]string{
		{"Nomor Dokumen", docNumber},
		{"Jenis Dokumen", tx.DocType},
		{"Tanggal Transaksi", tx.TransactionDate},
		{"Gudang Asal", warehouseName(tx.SourceWarehouse)},
		{"Gudang Tujuan", warehouseName(tx.TargetWarehouse)},
		{"Unit Tujuan", unitName(tx.TargetUnit)},
		{"Fungsi", value(tx.FunctionName)},
		{"Pekerjaan", value(tx.WorkName)},
		{"Referensi Permintaan", value(tx.RequestReference)},
		{"Diserahkan Oleh", value(tx.HandedOverBy)},
		{"Penerima", value(tx.RecipientName)},
		{"Pemeriksa", value(tx.InspectorName)},
	}

	rows := make([][]string, 0, len(tx.Items))
	for idx, item := range tx.Items {
		code, name, uom := "-", "-", "-"
		if item.Item != nil {
			if item.Item.ItemCode != "" {
				code = item.Item.ItemCode
			}
			if item.Item.Name != "" {
				name = item.Item.Name
			}
			if item.Item.UnitOfMeasure != "" {
				uom = item.Item.UnitOfMeasure
			}
		}
		rows = append(rows, []string{
			fmt.Sprintf("%d", idx+1),
			code,
			name,
			uom,
			formatAmount(item.Quantity),
			formatAmount(item.UnitPrice),
			formatAmount(item.TotalPrice),
			item.Condition,
		})
	}

	// Blok tanda tangan disusun mengikuti alur dokumen.
	signatures := make([]pdf.Signature, 0, 5)
	signatureInputs := []struct {
		stage     string
		label     string
		name      string
		reference *string
	}{
		{"inspector", "TTD Pemeriksa", value(tx.InspectorName), tx.SigInspectorURL},
		{"recipient", "TTD Penerima", value(tx.RecipientName), tx.SigRecipientURL},
		{"warehouse_head", "TTD Kepala Gudang", "-", tx.SigWarehouseHeadURL},
		{"verification", "TTD Verifikasi", value(tx.KnownByName), tx.SigVerificationURL},
		{"approval", "TTD Approval", value(tx.KnownByName), tx.SigApprovalURL},
	}
	if isTUG10VersionTwo(tx) {
		signatureInputs = []struct {
			stage     string
			label     string
			name      string
			reference *string
		}{
			{"approval", "Menyetujui", value(tx.KnownByName), tx.SigApprovalURL},
			{"warehouse_head", "Kepala Gudang", "Sofyan Hartopo", tx.SigWarehouseHeadURL},
			{"inspector", "Pemeriksa", value(tx.InspectorName), tx.SigInspectorURL},
		}
	}
	signerByStage := make(map[string]tug9SignatureVerification, len(signers))
	for _, signer := range signers {
		signerByStage[signer.Stage] = signer
	}
	for _, input := range signatureInputs {
		entry := pdf.Signature{Label: input.label, Name: input.name, Signed: input.reference != nil}
		if signer, ok := signerByStage[input.stage]; ok {
			entry.Name = signer.Name
			entry.VerificationQRCode = signer.QRCode
		}
		if input.reference != nil {
			path, cleanup, err := storage.DownloadToTemp(renderCtx, *input.reference)
			if err != nil {
				return nil, fmt.Errorf("gagal memuat tanda tangan %s: %w", input.label, err)
			}
			defer cleanup()
			entry.ImagePath = path
		}
		signatures = append(signatures, entry)
	}

	doc := pdf.Document{
		Title:     "LEMBAR SERAH TERIMA MATERIAL",
		Subtitle:  "PT PLN Services Kalimantan 2 - Monitoring Logistik & Pergudangan",
		DocNumber: docNumber,
		Meta:      meta,
		Columns: []pdf.Column{
			{Header: "No", Width: 0.5, Align: "center"},
			{Header: "Kode", Width: 2.2},
			{Header: "Nama Material", Width: 4.5},
			{Header: "Satuan", Width: 1.1, Align: "center"},
			{Header: "Jumlah", Width: 1.2, Align: "right"},
			{Header: "Harga Satuan", Width: 1.8, Align: "right"},
			{Header: "Total", Width: 1.8, Align: "right"},
			{Header: "Kondisi", Width: 1.5, Align: "center"},
		},
		Rows:       rows,
		Notes:      value(tx.Notes),
		Signatures: signatures,
		Footer:     "Dokumen ini dihasilkan otomatis oleh sistem LetsGo.",
	}

	return pdf.Render(doc)
}

func renderTUG9TransactionPdf(
	ctx context.Context,
	tx *model.Transaction,
	docNumber string,
	signers []tug9SignatureVerification,
) ([]byte, error) {
	form, err := buildTUG9TransactionForm(tx, docNumber)
	if err != nil {
		return nil, err
	}
	for _, signer := range signers {
		pdfSigner := pdf.TUG9Signer{
			Name:               signer.Name,
			Title:              signer.Title,
			VerificationQRCode: signer.QRCode,
		}
		switch signer.Stage {
		case "approval":
			form.Approval = pdfSigner
		case "warehouse_head":
			form.WarehouseHead = pdfSigner
		case "inspector":
			form.Inspector = pdfSigner
		case "verification":
			form.Verification = pdfSigner
		case "recipient":
			form.RecipientSign = pdfSigner
		}
	}
	return pdf.RenderTUG9Form(ctx, form)
}

func renderTUG4TransactionPdf(
	ctx context.Context,
	tx *model.Transaction,
	docNumber string,
	signers []tug9SignatureVerification,
) ([]byte, error) {
	formValue := func(value *string) string {
		if value == nil {
			return ""
		}
		return strings.TrimSpace(*value)
	}

	whName := ""
	if tx.TargetWarehouse != nil {
		whName = tx.TargetWarehouse.Name
	} else if tx.SourceWarehouse != nil {
		whName = tx.SourceWarehouse.Name
	}

	dateStr := tx.TransactionDate
	parsedDate, err := time.Parse("2006-01-02", tx.TransactionDate)
	if err == nil {
		hariMap := map[time.Weekday]string{
			time.Sunday: "Minggu", time.Monday: "Senin", time.Tuesday: "Selasa",
			time.Wednesday: "Rabu", time.Thursday: "Kamis", time.Friday: "Jumat", time.Saturday: "Sabtu",
		}
		bulanMap := map[time.Month]string{
			time.January: "Januari", time.February: "Februari", time.March: "Maret",
			time.April: "April", time.May: "Mei", time.June: "Juni",
			time.July: "Juli", time.August: "Agustus", time.September: "September",
			time.October: "Oktober", time.November: "November", time.December: "Desember",
		}
		dateStr = fmt.Sprintf("Pada hari ini %s tanggal %d %s %d, pemeriksa terdiri dari :",
			hariMap[parsedDate.Weekday()], parsedDate.Day(), bulanMap[parsedDate.Month()], parsedDate.Year())
	}

	vendorName := "-"
	if tx.Vendor != nil {
		vendorName = tx.Vendor.Name
	}
	contractRef := formValue(tx.RequestReference)

	narration := fmt.Sprintf("Telah mengadakan pemeriksaan atas barang-barang/spare parts milik PT PLN Services Kalimantan 2 yang diterima dari : %s. Menurut Surat Pesanan/B.P. Nomor : %s yang diterima di Gudang PT PLN Services Kalimantan 2 %s, dan menyatakan sebagai berikut :",
		vendorName, contractRef, whName)

	form := pdf.TUG4Form{
		DocumentNumber: docNumber,
		Warehouse:      whName,
		DayDateText:    dateStr,
		NarrationText:  narration,
		ApprovalName:   tug34ManagerName(tx),
		ApprovalTitle:  tug34ManagerTitle(tx),
		DigitalSigners: tug34DigitalPDFSigners(signers),
	}

	for _, signer := range signers {
		if (signer.Stage == "approval" || signer.Stage == "tug4_approval") && signer.Name != "" {
			form.ApprovalName = signer.Name
			form.ApprovalTitle = tug34ManagerCompanyName
		}
	}

	if tx.ProjectCategory != nil && strings.TrimSpace(*tx.ProjectCategory) != "" {
		committee, err := tug34CommitteeForProject(strings.ToUpper(strings.TrimSpace(*tx.ProjectCategory)))
		if err != nil {
			return nil, err
		}
		form.Committee = committee
	} else if inspectorName := formValue(tx.InspectorName); inspectorName != "" {
		form.Committee = append(form.Committee, pdf.TUG4CommitteeMember{
			Role:     "Anggota1",
			Name:     inspectorName,
			Position: "Pemeriksa Lapangan",
		})
	}
	for _, signer := range signers {
		if signer.Stage == "warehouse_head" || signer.Stage == "committee_member_4" {
			role := "Anggota4"
			if signer.Stage == "warehouse_head" {
				role = "Anggota2"
			}
			for index := range form.Committee {
				if form.Committee[index].Role == role {
					form.Committee[index].Name = signer.Name
					form.Committee[index].Position = signer.Title
				}
			}
		}
	}

	form.Items = make([]pdf.TUG4Item, 0, len(tx.Items))
	for _, item := range tx.Items {
		code, name, uom := "", "", ""
		if item.Item != nil {
			code = item.Item.ItemCode
			name = item.Item.Name
			uom = item.Item.UnitOfMeasure
		}
		remark := item.Condition
		if item.Remarks != nil && *item.Remarks != "" {
			remark = *item.Remarks
		}
		form.Items = append(form.Items, pdf.TUG4Item{
			Name:     name,
			Code:     code,
			Unit:     uom,
			Quantity: item.Quantity,
			Remark:   remark,
		})
	}

	return pdf.RenderTUG4Form(ctx, form)
}

func renderTUG3TransactionPdf(
	ctx context.Context,
	tx *model.Transaction,
	docNumber string,
	signers []tug9SignatureVerification,
) ([]byte, error) {
	formValue := func(value *string) string {
		if value == nil {
			return ""
		}
		return strings.TrimSpace(*value)
	}

	warehouseName := ""
	if tx.TargetWarehouse != nil {
		warehouseName = tx.TargetWarehouse.Name
	}

	vendorName := "-"
	if tx.Vendor != nil && strings.TrimSpace(tx.Vendor.Name) != "" {
		vendorName = tx.Vendor.Name
	}

	contractText := formValue(tx.RequestReference)
	if tx.Contract != nil {
		contractText = strings.TrimSpace(tx.Contract.ContractNumber)
		if tx.Contract.ContractDate != nil && strings.TrimSpace(*tx.Contract.ContractDate) != "" {
			contractText += " Tgl. " + indonesianDate(*tx.Contract.ContractDate)
		}
	}

	form := pdf.TUG3Form{
		DocumentNumber:    docNumber,
		Warehouse:         warehouseName,
		Function:          formValue(tx.FunctionName),
		Work:              formValue(tx.WorkName),
		Date:              indonesianDate(tx.TransactionDate),
		Vendor:            vendorName,
		Contract:          contractText,
		InspectorName:     formValue(tx.InspectorName),
		ManagerName:       tug34ManagerName(tx),
		ManagerTitle:      tug34ManagerTitle(tx),
		WarehouseHeadName: "",
		DigitalSigners:    tug34DigitalPDFSigners(signers),
		Items:             make([]pdf.TUG3Item, 0, len(tx.Items)),
	}

	for _, signer := range signers {
		switch signer.Stage {
		case "warehouse_head":
			form.WarehouseHeadName = signer.Name
		case "inspector":
			form.InspectorName = signer.Name
		case "approval":
			form.ManagerName = signer.Name
			form.ManagerTitle = tug34ManagerCompanyName
		}
	}

	for _, item := range tx.Items {
		name, code, unit := "", "", ""
		if item.Item != nil {
			name = item.Item.Name
			code = item.Item.ItemCode
			unit = item.Item.UnitOfMeasure
		}
		remark := item.Condition
		if item.Remarks != nil && strings.TrimSpace(*item.Remarks) != "" {
			remark = strings.TrimSpace(*item.Remarks)
		}
		total := item.TotalPrice
		if total == 0 {
			total = item.Quantity * item.UnitPrice
		}
		form.Items = append(form.Items, pdf.TUG3Item{
			Name:      name,
			Code:      code,
			Unit:      unit,
			Quantity:  item.Quantity,
			UnitPrice: item.UnitPrice,
			Total:     total,
			Remark:    remark,
		})
		form.Total += total
	}

	return pdf.RenderTUG3Form(ctx, form)
}

func tug34DigitalPDFSigners(signers []tug9SignatureVerification) []pdf.TUG34DigitalSigner {
	labels := map[string]string{
		"warehouse_head":     "Kepala Gudang / Anggota 2",
		"inspector":          "Pemeriksa TUG-3",
		"verification":       "Verifikator",
		"recipient":          "Penerima TUG-3",
		"approval":           "Manager TUG-3",
		"committee_member_1": "Anggota 1",
		"committee_member_3": "Anggota 3",
		"committee_member_4": "Anggota 4",
		"committee_member_5": "Anggota 5",
	}
	result := make([]pdf.TUG34DigitalSigner, 0, len(signers))
	for _, signer := range signers {
		result = append(result, pdf.TUG34DigitalSigner{
			Stage:              signer.Stage,
			StageLabel:         labels[signer.Stage],
			Name:               signer.Name,
			Title:              signer.Title,
			SignedAt:           signer.SignedAt.Local().Format("02 Jan 2006 15:04 MST"),
			VerificationQRCode: signer.QRCode,
		})
	}
	return result
}

func indonesianDate(value string) string {
	parsedDate, err := time.Parse("2006-01-02", strings.TrimSpace(value))
	if err != nil {
		return strings.TrimSpace(value)
	}
	monthNames := [...]string{
		"", "Januari", "Februari", "Maret", "April", "Mei", "Juni",
		"Juli", "Agustus", "September", "Oktober", "November", "Desember",
	}
	return fmt.Sprintf("%d %s %d", parsedDate.Day(), monthNames[parsedDate.Month()], parsedDate.Year())
}

func renderTUG8TransactionPdf(
	ctx context.Context,
	tx *model.Transaction,
	docNumber string,
	signers []tug9SignatureVerification,
) ([]byte, error) {
	localTransaction := *tx
	cleanupFiles := make([]func(), 0, 5)
	for _, signature := range []*string{
		localTransaction.SigApprovalURL,
		localTransaction.SigWarehouseHeadURL,
		localTransaction.SigInspectorURL,
		localTransaction.SigVerificationURL,
		localTransaction.SigRecipientURL,
	} {
		if signature == nil {
			continue
		}
		path, cleanup, err := storage.DownloadToTemp(ctx, *signature)
		if err != nil {
			for _, cleanupFile := range cleanupFiles {
				cleanupFile()
			}
			return nil, fmt.Errorf("gagal memuat tanda tangan TUG-8: %w", err)
		}
		cleanupFiles = append(cleanupFiles, cleanup)
		localPath := path
		switch signature {
		case localTransaction.SigApprovalURL:
			localTransaction.SigApprovalURL = &localPath
		case localTransaction.SigWarehouseHeadURL:
			localTransaction.SigWarehouseHeadURL = &localPath
		case localTransaction.SigInspectorURL:
			localTransaction.SigInspectorURL = &localPath
		case localTransaction.SigVerificationURL:
			localTransaction.SigVerificationURL = &localPath
		case localTransaction.SigRecipientURL:
			localTransaction.SigRecipientURL = &localPath
		}
	}
	defer func() {
		for _, cleanup := range cleanupFiles {
			cleanup()
		}
	}()

	form, err := buildTUG8TransactionForm(&localTransaction, docNumber)
	if err != nil {
		return nil, err
	}
	for _, signer := range signers {
		pdfSigner := pdf.TUG8Signer{
			Name:               signer.Name,
			Title:              signer.Title,
			VerificationQRCode: signer.QRCode,
		}
		var destination *pdf.TUG8Signer
		switch signer.Stage {
		case "approval":
			destination = &form.Approval
		case "warehouse_head":
			destination = &form.WarehouseHead
		case "inspector":
			destination = &form.Inspector
		case "verification":
			destination = &form.Verification
		case "recipient":
			destination = &form.RecipientSign
		}
		if destination != nil {
			destination.Name = pdfSigner.Name
			destination.Title = pdfSigner.Title
			destination.VerificationQRCode = pdfSigner.VerificationQRCode
		}
	}
	return pdf.RenderTUG8Form(ctx, form)
}

func buildTUG8TransactionForm(tx *model.Transaction, docNumber string) (pdf.TUG8Form, error) {
	formValue := func(value *string) string {
		if value == nil {
			return ""
		}
		return strings.TrimSpace(*value)
	}
	var sourceWarehouse, destination string
	if tx.SourceWarehouse != nil {
		sourceWarehouse = strings.TrimSpace(tx.SourceWarehouse.Name)
	}
	if tx.TargetWarehouse != nil {
		destination = strings.TrimSpace(tx.TargetWarehouse.Name)
	}
	if sourceWarehouse == "" || destination == "" {
		return pdf.TUG8Form{}, fmt.Errorf("gudang asal dan tujuan wajib tersedia untuk PDF TUG-8")
	}

	form := pdf.TUG8Form{
		DocumentNumber:       docNumber,
		SourceWarehouse:      sourceWarehouse,
		DestinationWarehouse: destination,
		Work:                 formValue(tx.WorkName),
		RequestBasis:         formValue(tx.RequestReference),
		Recipient:            formValue(tx.RecipientName),
		Function:             formValue(tx.FunctionName),
		Date:                 tx.TransactionDate,
	}
	signatureImage := func(reference *string) string {
		if reference == nil {
			return ""
		}
		if path := storage.LocalPath(*reference); path != "" {
			return path
		}
		return *reference
	}
	form.Approval.ImagePath = signatureImage(tx.SigApprovalURL)
	form.WarehouseHead.ImagePath = signatureImage(tx.SigWarehouseHeadURL)
	form.Inspector.ImagePath = signatureImage(tx.SigInspectorURL)
	form.Verification.ImagePath = signatureImage(tx.SigVerificationURL)
	form.RecipientSign.ImagePath = signatureImage(tx.SigRecipientURL)

	form.Items = make([]pdf.TUG8Item, 0, len(tx.Items))
	var total float64
	for _, item := range tx.Items {
		code, name, unitOfMeasure := "", "", ""
		if item.Item != nil {
			code = item.Item.ItemCode
			name = item.Item.Name
			unitOfMeasure = item.Item.UnitOfMeasure
		}
		amount := item.TotalPrice
		if amount == 0 && item.UnitPrice != 0 {
			amount = item.Quantity * item.UnitPrice
		}
		total += amount

		remark := strings.TrimSpace(item.Condition)
		if item.Remarks != nil && strings.TrimSpace(*item.Remarks) != "" {
			if remark != "" {
				remark += " - "
			}
			remark += strings.TrimSpace(*item.Remarks)
		}
		form.Items = append(form.Items, pdf.TUG8Item{
			Quantity: item.Quantity,
			Unit:     unitOfMeasure,
			Name:     name,
			Code:     code,
			Amount:   amount,
			Remark:   remark,
		})
	}
	form.Total = total
	form.Approval.Name = formValue(tx.KnownByName)
	form.Approval.Title = tug9ApprovalTitle(formValue(tx.KnownByTitle), destination)
	form.Inspector.Name = formValue(tx.InspectorName)
	form.RecipientSign.Name = formValue(tx.RecipientName)
	return form, nil
}

func buildTUG9TransactionForm(tx *model.Transaction, docNumber string) (pdf.TUG9Form, error) {
	formValue := func(value *string) string {
		if value == nil {
			return ""
		}
		return strings.TrimSpace(*value)
	}
	var sourceWarehouse string
	if tx.SourceWarehouse != nil {
		sourceWarehouse = strings.TrimSpace(tx.SourceWarehouse.Name)
	}
	unit := ""
	if tx.TargetUnit != nil {
		unit = strings.TrimSpace(tx.TargetUnit.UnitName)
	}
	if unit == "" && tx.TargetWarehouse != nil {
		unit = strings.TrimSpace(tx.TargetWarehouse.Name)
	}

	form := pdf.TUG9Form{
		DocumentNumber: docNumber,
		UnitRegion:     sourceWarehouse,
		Unit:           unit,
		Work:           formValue(tx.WorkName),
		RequestBasis:   formValue(tx.RequestReference),
		Recipient:      formValue(tx.RecipientName),
		Function:       formValue(tx.FunctionName),
		Date:           tx.TransactionDate,
	}

	form.Items = make([]pdf.TUG9Item, 0, len(tx.Items))
	var total float64
	for _, item := range tx.Items {
		code, name, unitOfMeasure := "", "", ""
		if item.Item != nil {
			code = item.Item.ItemCode
			name = item.Item.Name
			unitOfMeasure = item.Item.UnitOfMeasure
		}

		amount := item.TotalPrice
		if amount == 0 && item.UnitPrice != 0 {
			amount = item.Quantity * item.UnitPrice
		}
		total += amount

		remark := strings.TrimSpace(item.Condition)
		if item.Remarks != nil && strings.TrimSpace(*item.Remarks) != "" {
			if remark != "" {
				remark += " - "
			}
			remark += strings.TrimSpace(*item.Remarks)
		}

		form.Items = append(form.Items, pdf.TUG9Item{
			Quantity: item.Quantity,
			Unit:     unitOfMeasure,
			Name:     name,
			Code:     code,
			Amount:   amount,
			Remark:   remark,
		})
	}
	form.Total = total

	form.Approval.Name = formValue(tx.KnownByName)
	form.Approval.Title = tug9ApprovalTitle(formValue(tx.KnownByTitle), unit)
	form.Verification.Name = formValue(tx.KnownByName)
	form.Inspector.Name = formValue(tx.InspectorName)
	form.RecipientSign.Name = formValue(tx.RecipientName)
	return form, nil
}

func tug9ApprovalTitle(title, unit string) string {
	title = strings.TrimSpace(title)
	unit = strings.TrimSpace(unit)
	if title == "" {
		title = "Manager"
	}
	if unit == "" || strings.Contains(strings.ToLower(title), strings.ToLower(unit)) {
		if title == "Manager" {
			return "Manager Unit"
		}
		return title
	}
	if strings.HasPrefix(strings.ToLower(title), "manager") {
		if strings.HasPrefix(strings.ToLower(unit), "unit ") {
			return "Manager " + unit
		}
		return "Manager Unit Layanan " + unit
	}
	return title
}

const (
	tug34ManagerCompanyName = "PT PLN Services Kalimantan 2"
	tug34DefaultManagerName = "Andrian Hadi Pramono"
)

func tug34ManagerName(tx *model.Transaction) string {
	if tx != nil && tx.KnownByName != nil {
		if name := strings.TrimSpace(*tx.KnownByName); name != "" {
			return name
		}
	}
	return tug34DefaultManagerName
}

func tug34ManagerTitle(tx *model.Transaction) string {
	if tx != nil && tx.KnownByTitle != nil {
		if title := strings.TrimSpace(*tx.KnownByTitle); title != "" &&
			!strings.Contains(strings.ToLower(title), "nusa daya") &&
			!strings.Contains(strings.ToLower(title), "pelaksana kalimantan") {
			return title
		}
	}
	return tug34ManagerCompanyName
}

// warehouseName dan unitName membantu menyusun meta PDF.
func warehouseName(w *model.Warehouse) string {
	if w == nil || strings.TrimSpace(w.Name) == "" {
		return "-"
	}
	return w.Name
}

func unitName(u *model.OperationalUnit) string {
	if u == nil || strings.TrimSpace(u.UnitName) == "" {
		return "-"
	}
	return u.UnitName
}

// formatAmount memformat angka dengan dua desimal dan pemisah ribuan.
func formatAmount(value float64) string {
	raw := fmt.Sprintf("%.2f", value)
	parts := strings.SplitN(raw, ".", 2)
	integer := parts[0]
	negative := strings.HasPrefix(integer, "-")
	if negative {
		integer = strings.TrimPrefix(integer, "-")
	}
	var builder strings.Builder
	for idx, digit := range integer {
		if idx > 0 && (len(integer)-idx)%3 == 0 {
			builder.WriteByte('.')
		}
		builder.WriteRune(digit)
	}
	out := builder.String() + "," + parts[1]
	if negative {
		out = "-" + out
	}
	return out
}

// ---------------------------------------------------------------------------
// POST /api/transactions/approval
// ---------------------------------------------------------------------------

type approvalRequest struct {
	TransactionID string  `json:"transaction_id" binding:"required"`
	Action        string  `json:"action" binding:"required"`
	Notes         *string `json:"notes"`
}

// ApproveTransaction menangani POST /api/transactions/approval.
func (h *TransactionHandler) ApproveTransaction(c *gin.Context) {
	var req approvalRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "transaction_id dan action APPROVE/REJECT wajib diisi."})
		return
	}

	action := strings.ToUpper(strings.TrimSpace(req.Action))
	if action != "APPROVE" && action != "REJECT" {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Action harus bernilai APPROVE atau REJECT."})
		return
	}

	txUUID, err := uuid.Parse(strings.TrimSpace(req.TransactionID))
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "ID transaksi tidak valid."})
		return
	}

	var tx model.Transaction
	if err := h.db.First(&tx, "id = ?", txUUID).Error; err != nil {
		c.JSON(http.StatusNotFound, gin.H{"success": false, "message": "Transaksi tidak ditemukan."})
		return
	}

	claims := currentClaims(c)
	if claims == nil {
		c.JSON(http.StatusUnauthorized, gin.H{"success": false, "message": "Sesi tidak valid."})
		return
	}

	role := strings.ToLower(claims.Role)
	if role != "manager" {
		c.JSON(http.StatusForbidden, gin.H{
			"success": false,
			"message": "Akses ditolak: Hanya Manager Unit yang berhak memproses approval.",
		})
		return
	}

	if !isUserWarehouseAuthorized(claims, &tx) {
		c.JSON(http.StatusForbidden, gin.H{
			"success": false,
			"message": "Akses ditolak: Anda tidak memiliki wewenang pada unit kerja transaksi ini.",
		})
		return
	}

	// Dokumen bertahap memiliki alur sendiri melalui endpoint workflow.
	if stagedDocTypes[tx.DocType] {
		c.JSON(http.StatusConflict, gin.H{
			"success": false,
			"message": "Dokumen ini memakai alur bertahap. Gunakan aksi workflow untuk memprosesnya.",
		})
		return
	}

	if tx.Status != "SUBMITTED" {
		c.JSON(http.StatusConflict, gin.H{"success": false, "message": "Hanya dokumen berstatus SUBMITTED yang dapat diproses."})
		return
	}

	approver := ""
	if claims := currentClaims(c); claims != nil {
		approver = claims.FullName
		if approver == "" {
			approver = claims.Username
		}
	}

	newStatus := "APPROVED"
	note := "Disetujui oleh " + approver
	if action == "REJECT" {
		newStatus = "REJECTED"
		note = "Ditolak oleh " + approver
	}
	if trimmed := trimmedPtr(req.Notes); trimmed != nil {
		note = *trimmed
	}

	if err := h.db.Model(&model.Transaction{}).
		Where("id = ?", txUUID).
		Updates(map[string]interface{}{
			"status":        newStatus,
			"known_by_name": approver,
			"notes":         note,
			"updated_at":    time.Now(),
		}).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Gagal memperbarui status approval."})
		return
	}

	invalidateAfterWrite()

	docNumber := "-"
	if tx.DocNumber != nil && *tx.DocNumber != "" {
		docNumber = *tx.DocNumber
	}

	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"message": fmt.Sprintf("Dokumen %s berhasil diperbarui menjadi %s.", docNumber, newStatus),
		"transaction": gin.H{
			"id":            tx.ID.String(),
			"doc_number":    tx.DocNumber,
			"status":        newStatus,
			"known_by_name": approver,
		},
	})
}
