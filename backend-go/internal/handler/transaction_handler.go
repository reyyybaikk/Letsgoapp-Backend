package handler

import (
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"letsgo-backend-go/internal/model"
	"letsgo-backend-go/pkg/storage"
	"letsgo-backend-go/pkg/utils"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

type TransactionHandler struct {
	db            *gorm.DB
	whacenter     *whacenterClient
	notifications *NotificationHandler
}

func NewTransactionHandler(db *gorm.DB) *TransactionHandler {
	return &TransactionHandler{db: db}
}

func (h *TransactionHandler) SetNotificationHandler(notifications *NotificationHandler) {
	h.notifications = notifications
}

func (h *TransactionHandler) reconcileSignerNotifications(transactionID uuid.UUID) {
	if h.notifications != nil {
		h.notifications.ReconcileTransaction(transactionID)
	}
}

func NewTransactionHandlerWithWhatsApp(db *gorm.DB, config WhatsAppConfig) *TransactionHandler {
	return &TransactionHandler{
		db:        db,
		whacenter: newWhacenterClient(config),
	}
}

// ---------------------------------------------------------------------------
// Konstanta domain
// ---------------------------------------------------------------------------

// stagedDocTypes adalah jenis dokumen yang memakai alur bertahap
// (draft -> tanda tangan -> publikasi PDF resmi).
var stagedDocTypes = map[string]bool{
	"TUG3_4_PENERIMAAN":  true,
	"TUG8_MUTASI_KELUAR": true,
	"TUG9_PEMAKAIAN":     true,
	"TUG10_RETURN":       true,
}

// validSignatureStages adalah daftar putih tahap tanda tangan.
var validSignatureStages = map[string]bool{
	"inspector":          true,
	"recipient":          true,
	"warehouse_head":     true,
	"verification":       true,
	"approval":           true,
	"tug4_inspector":     true,
	"tug4_recipient":     true,
	"tug4_approval":      true,
	"committee_member_1": true,
	"committee_member_3": true,
	"committee_member_4": true,
	"committee_member_5": true,
}

// validDocTypes dan validStatuses dipakai untuk memvalidasi parameter kueri.
var validDocTypes = map[string]bool{
	"TUG3_4_PENERIMAAN":  true,
	"TUG5_PERMINTAAN":    true,
	"TUG8_MUTASI_KELUAR": true,
	"TUG81_MUTASI_MASUK": true,
	"TUG9_PEMAKAIAN":     true,
	"TUG10_RETURN":       true,
}

var validStatuses = map[string]bool{
	"DRAFT":            true,
	"SUBMITTED":        true,
	"VERIFIED":         true,
	"APPROVED":         true,
	"NEEDS_CORRECTION": true,
	"REJECTED":         true,
	"COMPLETED":        true,
	"CANCELLED":        true,
}

// editableTransactionFields membatasi kolom yang boleh diubah lewat PATCH/PUT.
var editableTransactionFields = map[string]bool{
	"transaction_date":         true,
	"target_unit_id":           true,
	"vendor_id":                true,
	"contract_id":              true,
	"request_reference":        true,
	"work_name":                true,
	"function_name":            true,
	"handed_over_by":           true,
	"recipient_name":           true,
	"inspector_name":           true,
	"photo_delivery_order_url": true,
	"notes":                    true,
}

// ---------------------------------------------------------------------------
// Utilitas internal
// ---------------------------------------------------------------------------

// sanitizeSearchTerm membuang karakter yang merusak sintaks filter PostgREST
// maupun LIKE, lalu membatasi panjangnya.
func sanitizeSearchTerm(raw string) string {
	cleaned := strings.TrimSpace(raw)
	if cleaned == "" {
		return ""
	}
	replacer := strings.NewReplacer(",", " ", "%", " ", "(", " ", ")", " ", "\\", " ")
	cleaned = replacer.Replace(cleaned)
	cleaned = strings.Join(strings.Fields(cleaned), " ")
	if len([]rune(cleaned)) > 100 {
		cleaned = string([]rune(cleaned)[:100])
	}
	return cleaned
}

// currentClaims mengambil klaim JWT dari konteks.
func currentClaims(c *gin.Context) *utils.JWTClaims {
	value, ok := c.Get("user")
	if !ok {
		return nil
	}
	claims, _ := value.(*utils.JWTClaims)
	return claims
}

// actorID mengembalikan UUID pengguna yang sedang login.
func actorID(c *gin.Context) *uuid.UUID {
	claims := currentClaims(c)
	if claims == nil {
		return nil
	}
	parsed, err := uuid.Parse(claims.ID)
	if err != nil {
		return nil
	}
	return &parsed
}

// workflowError memetakan galat RPC PostgreSQL menjadi respons HTTP yang tepat.
// Fungsi RPC memakai ERRCODE P0001 untuk kesalahan aturan bisnis.
func workflowError(c *gin.Context, err error, fallback string) {
	_ = c.Error(err)
	message := err.Error()
	status := http.StatusInternalServerError
	responseMessage := fallback
	switch {
	case strings.Contains(message, "LibreOffice tidak ditemukan") ||
		strings.Contains(message, "program LibreOffice"):
		responseMessage = "Konverter PDF LibreOffice tidak tersedia di server. Instal LibreOffice Calc atau atur LIBREOFFICE_PATH."
	case strings.Contains(message, "P0001") || strings.Contains(message, "incomplete signatures"):
		status = http.StatusConflict
		responseMessage = humanizeRPCError(message, fallback)
	case strings.Contains(message, "catatan tanda tangan"):
		status = http.StatusConflict
		responseMessage = "Riwayat audit tanda tangan digital belum lengkap. Minta administrator memeriksa tahap tanda tangan yang belum tercatat sebelum menerbitkan dokumen."
	case strings.Contains(message, "invalid") || strings.Contains(message, "harus") ||
		strings.Contains(message, "wajib") || strings.Contains(message, "incomplete") ||
		strings.Contains(message, "tanggal transaksi TUG-8"):
		status = http.StatusBadRequest
		responseMessage = humanizeRPCError(message, fallback)
	}
	if status >= http.StatusInternalServerError {
		slog.Error("transaction workflow operation failed",
			"request_id", c.GetString("request_id"),
			"operation", fallback,
			"error", err,
		)
	}
	c.JSON(status, gin.H{"success": false, "message": responseMessage})
}

// humanizeRPCError memberi pesan berbahasa Indonesia untuk galat RPC yang umum.
func humanizeRPCError(raw, fallback string) string {
	switch {
	case strings.Contains(raw, "not an active inspector for the source warehouse"):
		return "Akun belum memenuhi role Pemeriksa dan cakupan gudang asal yang diwajibkan. Minta administrator memeriksa role, gudang utama, dan penugasan Pemeriksa."
	case strings.Contains(raw, "not the designated TUG-8 warehouse head"):
		return "Tanda tangan Kepala Gudang TUG-8 hanya dapat dilakukan akun sofyan.hartopo."
	case strings.Contains(raw, "not an active head of the source warehouse"):
		return "Akun Anda belum memiliki penugasan PIC Gudang aktif pada gudang asal."
	case strings.Contains(raw, "not an active receiving warehouse PIC"):
		return "Tahap penerimaan hanya dapat ditandatangani PIC Gudang tujuan dengan cakupan aktif, atau PIC global yang ditetapkan."
	case strings.Contains(raw, "not an authorized TUG-8 recipient"):
		return "Tahap penerimaan hanya dapat ditandatangani PIC Gudang tujuan dengan cakupan aktif, atau PIC global yang ditetapkan."
	case strings.Contains(raw, "Manager is not assigned to the destination warehouse"):
		return "Akun Manager Anda belum ditugaskan pada gudang tujuan."
	case strings.Contains(raw, "not found"):
		return "Transaksi tidak ditemukan."
	case strings.Contains(raw, "already been signed"):
		return "Tahap tanda tangan ini sudah ditandatangani."
	case strings.Contains(raw, "not allowed at the current workflow stage"):
		return "Tanda tangan tidak diizinkan pada tahap ini."
	case strings.Contains(raw, "out of order"), strings.Contains(raw, "incomplete or the action is out of order"):
		return "Urutan tahap workflow tidak sesuai atau kelengkapan dokumen belum terpenuhi."
	case strings.Contains(raw, "Signature stage or reference is invalid"):
		return "Tahap tanda tangan tidak valid."
	case strings.Contains(raw, "Required transaction data"):
		return "Data transaksi dan tanda tangan Pemeriksa serta Penerima belum lengkap."
	case strings.Contains(raw, "no longer a draft"):
		return "Transaksi ini bukan lagi berstatus draf."
	case strings.Contains(raw, "Cancellation reason"):
		return "Alasan pembatalan harus 3 sampai 1000 karakter."
	case strings.Contains(raw, "must contain between 1 and 100 items"):
		return "Transaksi harus memuat 1 sampai 100 item."
	case strings.Contains(raw, "not ready to be published"):
		return "Dokumen belum siap dipublikasikan."
	case strings.Contains(raw, "incomplete signatures"):
		return "Tanda tangan wajib belum lengkap: " + strings.TrimSpace(strings.TrimPrefix(raw, "incomplete signatures:"))
	case strings.Contains(raw, "tanggal transaksi TUG-8"):
		return "Tanggal transaksi TUG-8 tidak valid. Periksa kembali tanggal transaksi."
	case strings.Contains(raw, "Correction requirements"):
		return "Persyaratan koreksi belum terpenuhi."
	default:
		return fallback
	}
}

// callRPC memanggil fungsi PostgreSQL yang menerima satu payload JSONB.
func callRPC(db *gorm.DB, function string, payload map[string]interface{}) (map[string]interface{}, error) {
	raw, err := jsonMarshal(payload)
	if err != nil {
		return nil, err
	}

	var result *string
	if err := db.Raw("SELECT "+function+"(?::jsonb)::text", raw).Scan(&result).Error; err != nil {
		return nil, err
	}
	if result == nil || *result == "" {
		return map[string]interface{}{}, nil
	}

	out := map[string]interface{}{}
	if err := jsonUnmarshal(*result, &out); err != nil {
		return nil, err
	}
	return out, nil
}

// warehouseScoped menerapkan batasan gudang untuk pengguna non-global.
func (h *TransactionHandler) warehouseScoped(c *gin.Context) (string, bool) {
	warehouseID := c.Query("warehouse_id")
	claims := currentClaims(c)
	if claims == nil {
		c.JSON(http.StatusUnauthorized, gin.H{"success": false, "message": "Sesi tidak valid."})
		return "", false
	}
	return warehouseID, true
}

// baseTransactionQuery menyiapkan kueri transaksi lengkap dengan preload
// relasi yang dibaca frontend.
func (h *TransactionHandler) baseTransactionQuery() *gorm.DB {
	return h.db.Model(&model.Transaction{}).
		Preload("SourceWarehouse").
		Preload("TargetWarehouse").
		Preload("TargetUnit").
		Preload("Vendor").
		Preload("Contract").
		Preload("Items.Item")
}

func (h *TransactionHandler) transactionListQuery() *gorm.DB {
	return h.db.Model(&model.Transaction{}).
		Preload("SourceWarehouse").
		Preload("TargetWarehouse").
		Preload("TargetUnit").
		Preload("Vendor").
		Preload("Contract")
}

// buildDetailPayload menyusun respons detail transaksi, termasuk URL bertanda
// tangan untuk setiap berkas agar dapat diunduh perangkat Android.
func (h *TransactionHandler) buildDetailPayload(c *gin.Context, tx *model.Transaction) map[string]interface{} {
	base := requestBaseURL(c)

	var auditEvents []model.TransactionAuditEvent
	h.db.Preload("Actor").
		Where("transaction_id = ?", tx.ID).
		Order("created_at ASC").
		Find(&auditEvents)
	tx.AuditEvents = auditEvents

	payload := toMap(tx)
	if tx.SigRecipientURL != nil {
		var recipientSigner struct {
			Name      string    `gorm:"column:signer_name_snapshot" json:"name"`
			RoleTitle string    `gorm:"column:signer_role_title_snapshot" json:"role_title"`
			Workplace string    `gorm:"column:workplace_name_snapshot" json:"workplace"`
			SignedAt  time.Time `gorm:"column:signed_at" json:"signed_at"`
		}
		result := h.db.Table("transaction_recipient_signatures").
			Select("signer_name_snapshot, signer_role_title_snapshot, workplace_name_snapshot, signed_at").
			Where("transaction_id = ? AND signature_reference = ?", tx.ID, *tx.SigRecipientURL).
			Limit(1).
			Find(&recipientSigner)
		if result.Error != nil {
			slog.Error("failed to load external recipient signer snapshot",
				"transaction_id", tx.ID.String(),
				"error", result.Error,
			)
		} else if result.RowsAffected > 0 {
			payload["recipient_signer_snapshot"] = recipientSigner
		}
	}

	// Referensi berkas diterjemahkan menjadi URL absolut.
	payload["photo_item_signed_url"] = storage.SignedURLPtr(tx.PhotoItemURL, base)
	payload["sig_inspector_signed_url"] = storage.SignedURLPtr(tx.SigInspectorURL, base)
	payload["sig_recipient_signed_url"] = storage.SignedURLPtr(tx.SigRecipientURL, base)
	payload["sig_warehouse_head_signed_url"] = storage.SignedURLPtr(tx.SigWarehouseHeadURL, base)
	payload["sig_verification_signed_url"] = storage.SignedURLPtr(tx.SigVerificationURL, base)
	payload["sig_approval_signed_url"] = storage.SignedURLPtr(tx.SigApprovalURL, base)
	payload["pdf_signed_url"] = storage.SignedURLPtr(tx.PdfTugDocURL, base)

	// URL mentah juga dikirim dalam bentuk yang dapat dibuka langsung, karena
	// layar detail memeriksa awalan http/https pada field sig_*_url.
	payload["sig_inspector_url"] = storage.SignedURLPtr(tx.SigInspectorURL, base)
	payload["sig_recipient_url"] = storage.SignedURLPtr(tx.SigRecipientURL, base)
	payload["sig_warehouse_head_url"] = storage.SignedURLPtr(tx.SigWarehouseHeadURL, base)
	payload["sig_verification_url"] = storage.SignedURLPtr(tx.SigVerificationURL, base)
	payload["sig_approval_url"] = storage.SignedURLPtr(tx.SigApprovalURL, base)
	payload["photo_item_url"] = storage.SignedURLPtr(tx.PhotoItemURL, base)
	payload["photo_delivery_order_url"] = storage.SignedURLPtr(tx.PhotoDeliveryOrderURL, base)
	payload["pdf_tug_doc_url"] = storage.SignedURLPtr(tx.PdfTugDocURL, base)
	payload["pdf_tug3_url"] = storage.SignedURLPtr(tx.PdfTug3URL, base)
	payload["pdf_tug3_signed_url"] = storage.SignedURLPtr(tx.PdfTug3URL, base)

	// Tahap tanda tangan yang dapat dilakukan pengguna saat ini.
	canSignStage := h.canSignStage(c, tx)
	payload["tug9_can_sign_stage"] = canSignStage
	payload["tug9_can_verify"] = h.canVerify(c, tx)
	payload["recipient_signing_link_available"] = h.canIssueRecipientSigningLink(c, tx)
	if isTUG34VersionTwo(tx) {
		tasks, taskError := h.tug34TUG4SignatureTasks(c, tx)
		payload["tug34_tug4_signatures"] = tasks
		complete, err := h.tug34SecondarySignaturesComplete(tx.ID)
		if err != nil {
			slog.Error("failed to evaluate TUG-4 signature completion", "transaction_id", tx.ID, "error", err)
			if taskError == "" {
				taskError = "Status kelengkapan tanda tangan TUG-4 belum dapat dibaca. Coba muat ulang."
			}
		}
		payload["tug34_tug4_signatures_complete"] = err == nil && complete
		if taskError != "" {
			payload["tug34_tug4_signatures_error"] = taskError
		}
	}
	if isTUG8VersionTwo(tx) {
		payload["tug8_can_sign_stage"] = canSignStage
		payload["tug8_can_manage"] = h.canSignTUG8Stage(c, tx, "approval")
	}

	// Relasi audit dikirim dengan bentuk yang diharapkan frontend.
	auditPayload := make([]map[string]interface{}, 0, len(auditEvents))
	for _, event := range auditEvents {
		entry := toMap(event)
		if event.Actor != nil {
			entry["actor"] = gin.H{"full_name": event.Actor.FullName}
		} else {
			entry["actor"] = nil
		}
		auditPayload = append(auditPayload, entry)
	}
	payload["transaction_audit_events"] = auditPayload

	return payload
}

// isUserWarehouseAuthorized memeriksa apakah pengguna memiliki hak akses ke transaksi berdasarkan unit kerja.
// Role admin atau manager global (tanpa primary warehouse) memiliki akses global.
// Pengguna unit hanya dapat mengakses jika warehouse pengguna cocok dengan source_warehouse_id atau target_warehouse_id.
func isUserWarehouseAuthorized(claims *utils.JWTClaims, tx *model.Transaction) bool {
	if claims == nil {
		return false
	}
	role := strings.ToLower(claims.Role)
	if claims.GlobalWarehouseAccess ||
		role == "admin" ||
		(role == "manager" && !claims.ManagerUnit && claims.WarehouseID == nil) {
		return true
	}
	if claims.WarehouseID == nil || *claims.WarehouseID == "" {
		return false
	}
	userWh := strings.ToLower(strings.TrimSpace(*claims.WarehouseID))
	var srcWh, tgtWh string
	if tx.SourceWarehouseID != nil {
		srcWh = strings.ToLower(tx.SourceWarehouseID.String())
	}
	if tx.TargetWarehouseID != nil {
		tgtWh = strings.ToLower(tx.TargetWarehouseID.String())
	}
	return (srcWh != "" && userWh == srcWh) || (tgtWh != "" && userWh == tgtWh)
}

func normalizeSignerName(name string) string {
	return strings.ToLower(strings.Join(strings.Fields(strings.TrimSpace(name)), " "))
}

func isTUG10AssignedSigner(claims *utils.JWTClaims, tx *model.Transaction, stage string) bool {
	if claims == nil || tx == nil || tx.DocType != "TUG10_RETURN" {
		return false
	}

	var assignedName, otherName *string
	switch stage {
	case "inspector":
		assignedName, otherName = tx.InspectorName, tx.RecipientName
	case "recipient":
		assignedName, otherName = tx.RecipientName, tx.InspectorName
	default:
		return false
	}
	if assignedName == nil || otherName == nil {
		return false
	}

	signerName := normalizeSignerName(signerAccountName(claims))
	if signerName == "" || signerName != normalizeSignerName(*assignedName) {
		return false
	}
	if isTUG10VersionTwo(tx) && stage == "inspector" {
		return true
	}
	return signerName != normalizeSignerName(*otherName)
}

func (h *TransactionHandler) isTUG10InspectorWarehouseAssigned(c *gin.Context, tx *model.Transaction) bool {
	userID := actorID(c)
	if h.db == nil || userID == nil || tx == nil || tx.TargetWarehouseID == nil {
		return false
	}

	var allowed bool
	err := h.db.Raw(`
		SELECT EXISTS (
			SELECT 1
			FROM public.users AS account
			JOIN public.roles AS role ON role.id = account.role_id
			WHERE account.id = ?
			  AND account.is_active
			  AND (
			      (
			          account.primary_warehouse_id = ?
			          AND role.role_key IN ('pemeriksa', 'pic_gudang')
			      )
			      OR EXISTS (
			          SELECT 1 FROM public.warehouse_officers AS officer
			          WHERE officer.user_id = account.id
			            AND officer.warehouse_id = ?
			            AND officer.position_type IN ('PEMERIKSA', 'PIC_GUDANG')
			            AND officer.is_active
			      )
			      OR EXISTS (
			          SELECT 1 FROM public.global_warehouse_officer_roles AS global_role
			          WHERE global_role.user_id = account.id
			            AND global_role.position_type IN ('PEMERIKSA', 'PIC_GUDANG')
			            AND global_role.is_active
			      )
			  )
		)`,
		*userID, *tx.TargetWarehouseID, *tx.TargetWarehouseID,
	).Scan(&allowed).Error
	if err != nil {
		slog.Error("failed to evaluate TUG-10 signer warehouse assignment", "error", err)
		return false
	}
	return allowed
}

// canSignStage menentukan tahap tanda tangan yang tersedia bagi pengguna.
func (h *TransactionHandler) canSignStage(c *gin.Context, tx *model.Transaction) *string {
	claims := currentClaims(c)
	if claims == nil {
		return nil
	}

	// Role admin hanya bertugas sebagai pemantau/audit, dilarang mengisi tanda tangan
	if claims.HasRole("admin") {
		return nil
	}

	if isTUG10VersionTwo(tx) {
		warehouseAuthorized := isUserWarehouseAuthorized(claims, tx)
		if !warehouseAuthorized && tx.Status == "DRAFT" &&
			(claims.HasRole("pemeriksa") || claims.HasRole("pic_gudang")) {
			warehouseAuthorized = h.isTUG10InspectorWarehouseAssigned(c, tx)
		}
		if !warehouseAuthorized {
			return nil
		}
		switch tx.Status {
		case "DRAFT":
			if tx.SigInspectorURL == nil && (claims.HasRole("pemeriksa") || claims.HasRole("pic_gudang")) &&
				isTUG10AssignedSigner(claims, tx, "inspector") {
				stage := "inspector"
				return &stage
			}
			if tx.SigInspectorURL != nil && tx.SigWarehouseHeadURL == nil &&
				claims.HasRole("pic_gudang") &&
				strings.EqualFold(strings.TrimSpace(claims.Username), "sofyan.hartopo") {
				stage := "warehouse_head"
				return &stage
			}
		case "VERIFIED":
			if tx.SigApprovalURL == nil && claims.HasRole("manager") {
				stage := "approval"
				return &stage
			}
		}
		return nil
	}

	if isTUG8VersionTwo(tx) {
		if tx.Status != "DRAFT" && tx.Status != "NEEDS_CORRECTION" {
			return nil
		}
		if tx.Tug8WorkflowStage != nil && *tx.Tug8WorkflowStage == "recipient" {
			return nil
		}
		if tx.Tug8WorkflowStage == nil || !h.canSignTUG8Stage(c, tx, *tx.Tug8WorkflowStage) {
			return nil
		}
		return tx.Tug8WorkflowStage
	}

	// Alur TUG-3/4 memakai tanda tangan internal PIC Gudang pada tahap Penerima.
	if isTUG34VersionTwo(tx) {
		if tx.Status != "DRAFT" && tx.Status != "NEEDS_CORRECTION" {
			return nil
		}
		if tx.Tug9WorkflowStage == nil || !h.canSignTUG34Stage(c, tx, *tx.Tug9WorkflowStage) {
			return nil
		}
		return tx.Tug9WorkflowStage
	}

	// Pembatasan unit kerja untuk workflow lain: TUG-3/4 v2 sudah memeriksa
	// penugasan spesifik tahap, termasuk role global yang terdaftar di database.
	if !isUserWarehouseAuthorized(claims, tx) {
		return nil
	}

	// Alur tanda tangan bertahap TUG-9 versi 2.
	if isTUG9VersionTwo(tx) {
		if tx.Status != "DRAFT" && tx.Status != "NEEDS_CORRECTION" {
			return nil
		}
		stageValue := tx.Tug9WorkflowStage
		if stageValue == nil {
			return nil
		}
		stage := *stageValue
		allowed := map[string]string{
			"approval":       "manager",
			"warehouse_head": "pic_gudang",
			"inspector":      "pemeriksa",
		}
		if claims.HasRole(allowed[stage]) {
			return &stage
		}
		return nil
	}

	// Alur dokumen bertahap standar (TUG 4, TUG 8, TUG 9 V1, TUG 10)
	switch tx.Status {
	case "DRAFT":
		if tx.DocType == "TUG10_RETURN" {
			if tx.SigInspectorURL == nil && claims.HasRole("pemeriksa") &&
				isTUG10AssignedSigner(claims, tx, "inspector") {
				s := "inspector"
				return &s
			}
			if tx.SigInspectorURL != nil && tx.SigRecipientURL == nil &&
				(claims.HasRole("lapangan") || claims.HasRole("pic_gudang")) &&
				isTUG10AssignedSigner(claims, tx, "recipient") {
				s := "recipient"
				return &s
			}
			break
		}
		if tx.SigInspectorURL == nil && claims.HasRole("pemeriksa") {
			s := "inspector"
			return &s
		}
		if tx.SigRecipientURL == nil && (claims.HasRole("lapangan") || claims.HasRole("pic_gudang")) {
			s := "recipient"
			return &s
		}
	case "SUBMITTED":
		if tx.SigVerificationURL == nil && claims.HasRole("pemeriksa") &&
			(tx.DocType != "TUG10_RETURN" || isTUG10AssignedSigner(claims, tx, "inspector")) {
			s := "verification"
			return &s
		}
	case "VERIFIED":
		if tx.SigApprovalURL == nil && claims.HasRole("manager") {
			s := "approval"
			return &s
		}
	case "NEEDS_CORRECTION":
		if tx.CorrectionStage != nil {
			corrStage := *tx.CorrectionStage
			switch corrStage {
			case "inspector", "verification":
				if claims.HasRole("pemeriksa") &&
					(tx.DocType != "TUG10_RETURN" || isTUG10AssignedSigner(claims, tx, "inspector")) {
					return &corrStage
				}
			case "recipient":
				if (claims.HasRole("lapangan") || claims.HasRole("pic_gudang")) &&
					(tx.DocType != "TUG10_RETURN" || isTUG10AssignedSigner(claims, tx, "recipient")) {
					return &corrStage
				}
			case "approval":
				if claims.HasRole("manager") {
					return &corrStage
				}
			case "warehouse_head":
				if claims.HasRole("pic_gudang") {
					return &corrStage
				}
			}
		}
	}
	return nil
}

func (h *TransactionHandler) canIssueRecipientSigningLink(c *gin.Context, tx *model.Transaction) bool {
	claims := currentClaims(c)
	userID := actorID(c)
	if claims == nil || userID == nil || claims.HasRole("admin") ||
		!isUserWarehouseAuthorized(claims, tx) {
		return false
	}
	if isTUG8VersionTwo(tx) {
		return tx.Tug8WorkflowStage != nil && *tx.Tug8WorkflowStage == "recipient" &&
			(tx.Status == "DRAFT" || tx.Status == "NEEDS_CORRECTION") &&
			(tx.Status != "NEEDS_CORRECTION" ||
				(tx.CorrectionStage != nil && *tx.CorrectionStage == "recipient")) &&
			h.canSignTUG8Stage(c, tx, "recipient")
	}
	if isTUG34VersionTwo(tx) {
		return false
	}
	if !isTUG9VersionTwo(tx) || !claims.HasRole("lapangan") {
		return false
	}
	if h.db == nil || tx.Tug9WorkflowStage == nil || *tx.Tug9WorkflowStage != "recipient" ||
		(tx.Status != "DRAFT" && tx.Status != "NEEDS_CORRECTION") ||
		(tx.Status == "NEEDS_CORRECTION" &&
			(tx.CorrectionStage == nil || *tx.CorrectionStage != "recipient")) {
		return false
	}

	var allowed bool
	err := h.db.Raw(`
		SELECT EXISTS (
			SELECT 1
			FROM public.users AS account
			JOIN public.roles AS role ON role.id = account.role_id
			LEFT JOIN public.operational_units AS target_unit ON target_unit.id = ?
			WHERE account.id = ?
			  AND account.is_active
			  AND role.role_key = 'lapangan'
			  AND account.primary_warehouse_id IN (
			      ?, COALESCE(target_unit.warehouse_id, ?)
			  )
		)`,
		tx.TargetUnitID, *userID, tx.SourceWarehouseID, tx.TargetWarehouseID,
	).Scan(&allowed).Error
	if err != nil {
		slog.Error("failed to evaluate TUG-9 recipient link assignment", "error", err)
		return false
	}
	return allowed
}

func (h *TransactionHandler) canSignTUG8Stage(c *gin.Context, tx *model.Transaction, stage string) bool {
	userID := actorID(c)
	if h.db == nil || userID == nil || tx.SourceWarehouseID == nil || tx.TargetWarehouseID == nil {
		return false
	}

	var query string
	switch stage {
	case "approval":
		query = `
				SELECT EXISTS (
					SELECT 1
					FROM public.users AS account
					JOIN public.roles AS role ON role.id = account.role_id
					WHERE account.id = ?
					  AND account.is_active
					  AND role.role_key = 'manager'
					  AND (
					      account.primary_warehouse_id = ?
					      OR EXISTS (
					          SELECT 1
					          FROM public.warehouse_officers AS officer
					          WHERE officer.user_id = account.id
					            AND officer.warehouse_id = ?
					            AND officer.position_type = 'MANAGER'
					            AND officer.is_active
					      )
					  )
				)`
		return h.tug8SignerQueryAllowed(query, *userID, *tx.TargetWarehouseID, *tx.TargetWarehouseID)
	case "warehouse_head":
		query = `
				SELECT EXISTS (
					SELECT 1
					FROM public.users AS account
					JOIN public.roles AS role ON role.id = account.role_id
					WHERE account.id = ?
					  AND account.is_active
					  AND lower(btrim(account.username)) = 'sofyan.hartopo'
					  AND role.role_key = 'pic_gudang'
					  AND (
					      account.primary_warehouse_id = ?
					      OR EXISTS (
					          SELECT 1
					          FROM public.warehouse_officers AS officer
					          WHERE officer.user_id = account.id
					            AND officer.warehouse_id = ?
					            AND officer.position_type = 'PIC_GUDANG'
					            AND officer.is_active
					            AND NULLIF(btrim(officer.role_title), '') IS NOT NULL
					      )
					      OR EXISTS (
					          SELECT 1
					          FROM public.global_warehouse_officer_roles AS global_role
					          WHERE global_role.user_id = account.id
					            AND global_role.position_type = 'PIC_GUDANG'
					            AND global_role.is_active
					      )
					  )
				)`
		return h.tug8SignerQueryAllowed(query, *userID, *tx.SourceWarehouseID, *tx.SourceWarehouseID)
	case "inspector":
		query = `
				SELECT EXISTS (
					SELECT 1
					FROM public.users AS account
					JOIN public.roles AS role ON role.id = account.role_id
					WHERE account.id = ?
					  AND account.is_active
					  AND role.role_key = 'pemeriksa'
					  AND (
					      account.primary_warehouse_id = ?
					      OR EXISTS (
					          SELECT 1
					          FROM public.warehouse_officers AS officer
					          WHERE officer.user_id = account.id
					            AND officer.warehouse_id = ?
					            AND officer.position_type = 'PEMERIKSA'
					            AND officer.is_active
					      )
					      OR EXISTS (
					          SELECT 1
					          FROM public.global_warehouse_officer_roles AS global_role
					          WHERE global_role.user_id = account.id
					            AND global_role.position_type = 'PEMERIKSA'
					            AND global_role.is_active
					      )
					  )
				)`
		return h.tug8SignerQueryAllowed(query, *userID, *tx.SourceWarehouseID, *tx.SourceWarehouseID)
	case "recipient":
		query = `
				SELECT EXISTS (
					SELECT 1
					FROM public.users AS account
					JOIN public.roles AS role ON role.id = account.role_id
					WHERE account.id = ?
					  AND account.is_active
					  AND (
					      (
					          role.role_key = 'pic_gudang'
					          AND (
					              account.primary_warehouse_id = ?
					              OR EXISTS (
					                  SELECT 1
					                  FROM public.warehouse_officers AS officer
					                  WHERE officer.user_id = account.id
					                    AND officer.warehouse_id = ?
					                    AND officer.position_type = 'PIC_GUDANG'
					                    AND officer.is_active
					              )
					          )
					      )
					      OR EXISTS (
					          SELECT 1
					          FROM public.global_warehouse_officer_roles AS global_role
					          WHERE global_role.user_id = account.id
					            AND global_role.position_type = 'PIC_GUDANG'
					            AND global_role.is_active
					      )
					  )
				)`
		return h.tug8SignerQueryAllowed(query, *userID, *tx.TargetWarehouseID, *tx.TargetWarehouseID)
	default:
		return false
	}
}

func (h *TransactionHandler) canSignTUG34Stage(c *gin.Context, tx *model.Transaction, stage string) bool {
	userID := actorID(c)
	if h.db == nil || userID == nil || tx.TargetWarehouseID == nil {
		return false
	}

	if stage == "warehouse_head" {
		return h.tug8SignerQueryAllowed(`
			SELECT EXISTS (
				SELECT 1
				FROM public.users AS account
				JOIN public.roles AS role ON role.id = account.role_id
				WHERE account.id = ?
				  AND account.is_active
				  AND lower(btrim(account.username)) = 'sofyan.hartopo'
				  AND role.role_key = 'pic_gudang'
				  AND (
				      account.primary_warehouse_id = ?
				      OR EXISTS (
				          SELECT 1 FROM public.warehouse_officers AS officer
				          WHERE officer.user_id = account.id
				            AND officer.warehouse_id = ?
				            AND officer.position_type = 'PIC_GUDANG'
				            AND officer.is_active
				      )
				      OR EXISTS (
				          SELECT 1 FROM public.global_warehouse_officer_roles AS global_role
				          WHERE global_role.user_id = account.id
				            AND global_role.position_type = 'PIC_GUDANG'
				            AND global_role.is_active
				      )
				  )
			)`, *userID, *tx.TargetWarehouseID, *tx.TargetWarehouseID)
	}

	var isNorman bool
	if err := h.db.Raw(`
		SELECT EXISTS (
			SELECT 1 FROM public.users
			WHERE id = ? AND lower(btrim(username)) = 'norman'
		)`, *userID).Scan(&isNorman).Error; err != nil {
		slog.Error("failed to evaluate TUG-3/4 local signer assignment", "error", err)
		return false
	}
	if isNorman {
		positionType := map[string]string{
			"inspector": "PEMERIKSA",
			"approval":  "MANAGER",
		}[stage]
		roleKey := map[string]string{
			"inspector": "pemeriksa",
			"approval":  "manager",
		}[stage]
		query := `
			SELECT EXISTS (
				SELECT 1
				FROM public.users AS account
				JOIN public.roles AS role ON role.id = account.role_id
				JOIN public.warehouse_officers AS officer
				  ON officer.user_id = account.id
				 AND officer.warehouse_id = ?
				 AND officer.is_active
				WHERE account.id = ?
				  AND account.is_active
				  AND role.role_key = ?
				  AND (? = '' OR officer.position_type = ?)
			)`
		if stage == "recipient" {
			roleKey = "pic_gudang"
			query = `
				SELECT EXISTS (
					SELECT 1
					FROM public.users AS account
					JOIN public.roles AS role ON role.id = account.role_id
					JOIN public.warehouse_officers AS officer
					  ON officer.user_id = account.id
					 AND officer.warehouse_id = ?
					 AND officer.is_active
					 AND officer.position_type = 'PIC_GUDANG'
					WHERE account.id = ?
					  AND account.is_active
					  AND role.role_key = 'pic_gudang'
				)`
			return h.tug8SignerQueryAllowed(query, *tx.TargetWarehouseID, *userID)
		}
		if roleKey == "" {
			return false
		}
		return h.tug8SignerQueryAllowed(query, *tx.TargetWarehouseID, *userID, roleKey, positionType, positionType)
	}

	var query string
	switch stage {
	case "approval":
		query = `
				SELECT EXISTS (
					SELECT 1
					FROM public.users AS account
					JOIN public.roles AS role ON role.id = account.role_id
					WHERE account.id = ?
					  AND account.is_active
					  AND role.role_key = 'manager'
					  AND (
					      account.primary_warehouse_id = ?
					      OR EXISTS (
					          SELECT 1
					          FROM public.warehouse_officers AS officer
					          WHERE officer.user_id = account.id
					            AND officer.warehouse_id = ?
					            AND officer.position_type = 'MANAGER'
					            AND officer.is_active
					      )
					      OR EXISTS (
					          SELECT 1
					          FROM public.global_warehouse_officer_roles AS global_role
					          WHERE global_role.user_id = account.id
					            AND global_role.position_type = 'MANAGER'
					            AND global_role.is_active
					      )
					  )
				)`
		return h.tug8SignerQueryAllowed(query, *userID, *tx.TargetWarehouseID, *tx.TargetWarehouseID)
	case "warehouse_head":
		query = `
				SELECT EXISTS (
					SELECT 1
					FROM public.users AS account
					JOIN public.roles AS role ON role.id = account.role_id
					WHERE account.id = ?
					  AND account.is_active
					  AND role.role_key = 'pic_gudang'
					  AND (
					      account.primary_warehouse_id = ?
					      OR EXISTS (
					          SELECT 1
					          FROM public.warehouse_officers AS officer
					          WHERE officer.user_id = account.id
					            AND officer.warehouse_id = ?
					            AND officer.position_type = 'PIC_GUDANG'
					            AND officer.is_active
					      )
					      OR EXISTS (
					          SELECT 1
					          FROM public.global_warehouse_officer_roles AS global_role
					          WHERE global_role.user_id = account.id
					            AND global_role.position_type = 'PIC_GUDANG'
					            AND global_role.is_active
					      )
					  )
				)`
		return h.tug8SignerQueryAllowed(query, *userID, *tx.TargetWarehouseID, *tx.TargetWarehouseID)
	case "inspector":
		query = `
				SELECT EXISTS (
					SELECT 1
					FROM public.users AS account
					JOIN public.roles AS role ON role.id = account.role_id
					WHERE account.id = ?
					  AND account.is_active
					  AND role.role_key = 'pemeriksa'
					  AND (
					      account.primary_warehouse_id = ?
					      OR EXISTS (
					          SELECT 1
					          FROM public.warehouse_officers AS officer
					          WHERE officer.user_id = account.id
					            AND officer.warehouse_id = ?
					            AND officer.position_type = 'PEMERIKSA'
					            AND officer.is_active
					      )
					      OR EXISTS (
					          SELECT 1
					          FROM public.global_warehouse_officer_roles AS global_role
					          WHERE global_role.user_id = account.id
					            AND global_role.position_type = 'PEMERIKSA'
					            AND global_role.is_active
					      )
					  )
				)`
		return h.tug8SignerQueryAllowed(query, *userID, *tx.TargetWarehouseID, *tx.TargetWarehouseID)
	case "recipient":
		query = `
				SELECT EXISTS (
					SELECT 1
					FROM public.users AS account
					JOIN public.roles AS role ON role.id = account.role_id
					WHERE account.id = ?
					  AND account.is_active
					  AND role.role_key = 'pic_gudang'
					  AND (
					      account.primary_warehouse_id = ?
					      OR EXISTS (
					          SELECT 1
					          FROM public.warehouse_officers AS officer
					          WHERE officer.user_id = account.id
					            AND officer.warehouse_id = ?
					            AND officer.position_type = 'PIC_GUDANG'
					            AND officer.is_active
					      )
					      OR EXISTS (
					          SELECT 1
					          FROM public.global_warehouse_officer_roles AS global_role
					          WHERE global_role.user_id = account.id
					            AND global_role.position_type = 'PIC_GUDANG'
					            AND global_role.is_active
					      )
					  )
				)`
		return h.tug8SignerQueryAllowed(query, *userID, *tx.TargetWarehouseID, *tx.TargetWarehouseID)
	default:
		return false
	}
}

func (h *TransactionHandler) tug8SignerQueryAllowed(query string, args ...interface{}) bool {
	var allowed bool
	if err := h.db.Raw(query, args...).Scan(&allowed).Error; err != nil {
		slog.Error("failed to evaluate warehouse signer assignment", "error", err)
		return false
	}
	return allowed
}

// canVerify menentukan apakah pengguna boleh melakukan verifikasi.
func (h *TransactionHandler) canVerify(c *gin.Context, tx *model.Transaction) bool {
	claims := currentClaims(c)
	if claims == nil {
		return false
	}
	if claims.HasRole("admin") {
		return false
	}
	if !isUserWarehouseAuthorized(claims, tx) {
		return false
	}
	if tx.Status == "SUBMITTED" && (claims.HasRole("pemeriksa") || claims.HasRole("pic_gudang")) {
		return true
	}
	return false
}

// ---------------------------------------------------------------------------
// GET /api/transactions
// ---------------------------------------------------------------------------

func (h *TransactionHandler) GetTransactions(c *gin.Context) {
	docType := strings.TrimSpace(c.Query("doc_type"))
	status := strings.TrimSpace(c.Query("status"))
	statuses, statusFilterErr := parseStatusFilters(c.Query("statuses"))
	startDate := strings.TrimSpace(c.Query("start_date"))
	endDate := strings.TrimSpace(c.Query("end_date"))
	search := sanitizeSearchTerm(c.Query("q"))
	warehouseID := c.Query("warehouse_id")
	includeItems := !strings.EqualFold(strings.TrimSpace(c.Query("include_items")), "false")

	limit, _ := strconv.Atoi(c.DefaultQuery("limit", "50"))
	if limit < 1 || limit > 500 {
		limit = 50
	}
	page, _ := strconv.Atoi(c.DefaultQuery("page", "1"))
	if page < 1 {
		page = 1
	}
	offset := (page - 1) * limit

	if docType != "" && !validDocTypes[docType] {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Jenis dokumen transaksi tidak valid."})
		return
	}
	if status != "" && !validStatuses[status] {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Status transaksi tidak valid."})
		return
	}
	if statusFilterErr != nil || (status != "" && len(statuses) > 0) {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Filter status transaksi tidak valid."})
		return
	}

	// applyFilters menerapkan seluruh filter kueri pada sebuah sesi GORM.
	applyFilters := func(q *gorm.DB) *gorm.DB {
		if docType != "" {
			q = q.Where("doc_type = ?", docType)
		}
		if len(statuses) > 0 {
			q = q.Where("status IN ?", statuses)
		} else if status != "" {
			q = q.Where("status = ?", status)
		}

		if startDate != "" {
			q = q.Where("transaction_date >= ?", startDate)
		}
		if endDate != "" {
			q = q.Where("transaction_date <= ?", endDate)
		}
		if search != "" {
			s := "%" + search + "%"
			q = q.Where(
				"COALESCE(doc_number,'') ILIKE ? OR COALESCE(recipient_name,'') ILIKE ? "+
					"OR COALESCE(work_name,'') ILIKE ? OR COALESCE(inspector_name,'') ILIKE ?",
				s, s, s, s,
			)
		}
		if warehouseID != "" {
			q = q.Where("(source_warehouse_id = ? OR target_warehouse_id = ?)", warehouseID, warehouseID)
		}
		return q
	}

	var total int64
	if err := applyFilters(h.db.Model(&model.Transaction{})).Count(&total).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Daftar transaksi belum dapat dimuat."})
		return
	}

	var list []model.Transaction
	listQuery := h.transactionListQuery()
	if includeItems {
		listQuery = listQuery.Preload("Items.Item")
	}
	if err := applyFilters(listQuery).
		Order("created_at DESC").
		Offset(offset).Limit(limit).
		Find(&list).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Daftar transaksi belum dapat dimuat."})
		return
	}

	base := requestBaseURL(c)
	items := make([]map[string]interface{}, 0, len(list))
	for i := range list {
		entry := toMap(&list[i])
		entry["photo_item_url"] = storage.SignedURLPtr(list[i].PhotoItemURL, base)
		entry["photo_delivery_order_url"] = storage.SignedURLPtr(list[i].PhotoDeliveryOrderURL, base)
		entry["pdf_tug3_url"] = storage.SignedURLPtr(list[i].PdfTug3URL, base)
		entry["sig_inspector_url"] = storage.SignedURLPtr(list[i].SigInspectorURL, base)
		entry["sig_recipient_url"] = storage.SignedURLPtr(list[i].SigRecipientURL, base)
		entry["sig_warehouse_head_url"] = storage.SignedURLPtr(list[i].SigWarehouseHeadURL, base)
		items = append(items, entry)
	}

	totalPages := 0
	if limit > 0 {
		totalPages = int((total + int64(limit) - 1) / int64(limit))
	}

	c.JSON(http.StatusOK, gin.H{
		"success":      true,
		"transactions": items,
		"pagination": gin.H{
			"page":        page,
			"limit":       limit,
			"total":       total,
			"total_pages": totalPages,
		},
	})
}

func parseStatusFilters(raw string) ([]string, error) {
	if strings.TrimSpace(raw) == "" {
		return nil, nil
	}

	statuses := make([]string, 0)
	seen := make(map[string]struct{})
	for _, value := range strings.Split(raw, ",") {
		status := strings.ToUpper(strings.TrimSpace(value))
		if !validStatuses[status] {
			return nil, fmt.Errorf("invalid transaction status %q", value)
		}
		if _, exists := seen[status]; exists {
			continue
		}
		seen[status] = struct{}{}
		statuses = append(statuses, status)
	}
	return statuses, nil
}

// ---------------------------------------------------------------------------
// GET /api/transactions/:id
// ---------------------------------------------------------------------------

func (h *TransactionHandler) GetTransactionDetail(c *gin.Context) {
	txUUID, err := uuid.Parse(c.Param("id"))
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "ID transaksi tidak valid."})
		return
	}

	var tx model.Transaction
	if err := h.baseTransactionQuery().First(&tx, "id = ?", txUUID).Error; err != nil {
		c.JSON(http.StatusNotFound, gin.H{"success": false, "message": "Transaksi tidak ditemukan."})
		return
	}

	c.JSON(http.StatusOK, gin.H{
		"success":     true,
		"transaction": h.buildDetailPayload(c, &tx),
	})
}

// ---------------------------------------------------------------------------
// GET /api/transactions/:id/qr
// ---------------------------------------------------------------------------

// GetTransactionQr menangani GET /api/transactions/:id/qr.
// Endpoint ini sebelumnya tidak ada sehingga tombol QR di aplikasi selalu gagal.
func (h *TransactionHandler) GetTransactionQr(c *gin.Context) {
	txUUID, err := uuid.Parse(c.Param("id"))
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "ID transaksi tidak valid."})
		return
	}

	var tx model.Transaction
	if err := h.db.First(&tx, "id = ?", txUUID).Error; err != nil {
		c.JSON(http.StatusNotFound, gin.H{"success": false, "message": "Transaksi tidak ditemukan."})
		return
	}

	if tx.Status != "COMPLETED" || tx.DocNumber == nil || *tx.DocNumber == "" {
		c.JSON(http.StatusConflict, gin.H{
			"success": false,
			"message": "QR resmi tersedia setelah dokumen diterbitkan.",
		})
		return
	}

	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"qr": gin.H{
			"format":         "letsgo.transaction.v1",
			"payload":        "letsgo://transactions/" + tx.ID.String(),
			"transaction_id": tx.ID.String(),
			"doc_number":     *tx.DocNumber,
			"doc_type":       tx.DocType,
		},
	})
}
