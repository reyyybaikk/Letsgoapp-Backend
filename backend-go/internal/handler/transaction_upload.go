package handler

import (
	"bytes"
	"context"
	"fmt"
	"image"
	"image/png"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"letsgo-backend-go/internal/model"
	"letsgo-backend-go/pkg/storage"
	"letsgo-backend-go/pkg/utils"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/xuri/excelize/v2"
	"gorm.io/gorm"
)

// maxSignatureBytes adalah batas ukuran berkas tanda tangan (5 MB).
const maxSignatureBytes = 5 << 20

// maxPhotoBytes adalah batas ukuran berkas foto (10 MB).
const maxPhotoBytes = 10 << 20

func imageContentType(extension string) string {
	switch strings.ToLower(strings.TrimPrefix(extension, ".")) {
	case "jpg", "jpeg":
		return "image/jpeg"
	case "webp":
		return "image/webp"
	default:
		return "image/png"
	}
}

// allowedImageExtensions memetakan MIME yang diizinkan ke ekstensi berkas.
var allowedImageExtensions = map[string]string{
	"image/jpeg": "jpg",
	"image/jpg":  "jpg",
	"image/png":  "png",
	"image/webp": "webp",
}

// validateImageUpload memeriksa ukuran dan jenis berkas gambar.
func validateImageUpload(c *gin.Context, maxBytes int64, allowWebP bool) (string, bool) {
	fileHeader, err := c.FormFile("file")
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Berkas wajib diunggah pada field 'file'."})
		return "", false
	}
	if fileHeader.Size > maxBytes {
		c.JSON(http.StatusBadRequest, gin.H{
			"success": false,
			"message": fmt.Sprintf("Ukuran berkas maksimal %d MB.", maxBytes/(1<<20)),
		})
		return "", false
	}

	contentType := strings.ToLower(strings.TrimSpace(fileHeader.Header.Get("Content-Type")))
	ext, ok := allowedImageExtensions[contentType]
	if !ok {
		// Sebagian klien tidak mengirim Content-Type; simpulkan dari ekstensi nama berkas.
		switch strings.ToLower(filepath.Ext(fileHeader.Filename)) {
		case ".jpg", ".jpeg":
			ext, ok = "jpg", true
		case ".png":
			ext, ok = "png", true
		case ".webp":
			ext, ok = "webp", true
		}
	}
	if !ok {
		c.JSON(http.StatusBadRequest, gin.H{
			"success": false,
			"message": imageUploadFormatMessage(allowWebP),
		})
		return "", false
	}
	if ext == "webp" && !allowWebP {
		c.JSON(http.StatusBadRequest, gin.H{
			"success": false,
			"message": imageUploadFormatMessage(false),
		})
		return "", false
	}
	return ext, true
}

func imageUploadFormatMessage(allowWebP bool) string {
	if allowWebP {
		return "Format berkas harus JPEG, PNG, atau WEBP."
	}
	return "Format berkas harus JPEG atau PNG."
}

// ---------------------------------------------------------------------------
// POST /api/transactions/:id/signatures/:stage
// ---------------------------------------------------------------------------

// UploadSignature menangani POST /api/transactions/:id/signatures/:stage.
//
// Alur:
//  1. Validasi tahap terhadap daftar putih (mencegah injeksi nama kolom).
//  2. Simpan berkas ke disk dan bentuk referensi storage:// yang divalidasi RPC.
//  3. Panggil RPC yang sesuai agar aturan urutan, otorisasi, dan audit trail
//     ditegakkan oleh database.
func (h *TransactionHandler) UploadSignature(c *gin.Context) {
	txUUID, err := uuid.Parse(c.Param("id"))
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "ID transaksi tidak valid."})
		return
	}

	stage := strings.ToLower(strings.TrimSpace(c.Param("stage")))
	if !validSignatureStages[stage] {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Tahap tanda tangan tidak valid."})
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
	signerID := actorID(c)
	if signerID == nil {
		c.JSON(http.StatusUnauthorized, gin.H{"success": false, "message": "Identitas akun pada sesi tidak valid."})
		return
	}

	if claims.HasRole("admin") {
		c.JSON(http.StatusForbidden, gin.H{
			"success": false,
			"message": "Role Administrator hanya bertugas memantau dan tidak dapat mengisi tanda tangan dokumen operasional.",
		})
		return
	}

	// Validasi pembatasan unit / warehouse
	warehouseAuthorized := isUserWarehouseAuthorized(claims, &tx)
	if !warehouseAuthorized && isTUG10VersionTwo(&tx) && stage == "inspector" &&
		(claims.HasRole("pemeriksa") || claims.HasRole("pic_gudang")) {
		warehouseAuthorized = h.isTUG10InspectorWarehouseAssigned(c, &tx)
	}
	if !warehouseAuthorized {
		c.JSON(http.StatusForbidden, gin.H{
			"success": false,
			"message": "Akses ditolak: Anda tidak memiliki wewenang pada unit kerja transaksi ini.",
		})
		return
	}

	// Validasi Role terhadap Stage Tanda Tangan
	switch stage {
	case "approval":
		if !claims.HasRole("manager") {
			c.JSON(http.StatusForbidden, gin.H{
				"success": false,
				"message": "Akses ditolak: Hanya Manager Unit yang berhak menandatangani persetujuan (approval).",
			})
			return
		}
	case "warehouse_head":
		if !claims.HasRole("pic_gudang") {
			c.JSON(http.StatusForbidden, gin.H{
				"success": false,
				"message": "Akses ditolak: Hanya PIC Gudang / Kepala Gudang yang berhak menandatangani tahap ini.",
			})
			return
		}
	case "inspector":
		if !claims.HasRole("pemeriksa") &&
			!(isTUG10VersionTwo(&tx) && claims.HasRole("pic_gudang")) {
			message := "Akses ditolak: Hanya Tim Pemeriksa yang berhak menandatangani pemeriksaan fisik/mutu."
			if isTUG10VersionTwo(&tx) {
				message = "Akses ditolak: Tahap Penerima/Pemeriksa hanya dapat ditandatangani Pemeriksa atau PIC Gudang yang ditugaskan."
			}
			c.JSON(http.StatusForbidden, gin.H{
				"success": false,
				"message": message,
			})
			return
		}
	case "verification":
		if !claims.HasRole("pemeriksa") {
			c.JSON(http.StatusForbidden, gin.H{
				"success": false,
				"message": "Akses ditolak: Hanya Tim Pemeriksa yang berhak menandatangani verifikasi dokumen.",
			})
			return
		}
	case "recipient":
		if !claims.HasRole("pic_gudang") &&
			!(tx.DocType == "TUG10_RETURN" && claims.HasRole("lapangan")) {
			c.JSON(http.StatusForbidden, gin.H{
				"success": false,
				"message": "Akses ditolak: Hanya PIC Gudang yang berhak menandatangani Penerima TUG-3/4.",
			})
			return
		}
	}

	if !stagedDocTypes[tx.DocType] {
		c.JSON(http.StatusConflict, gin.H{
			"success": false,
			"message": "Jenis dokumen ini tidak memakai tanda tangan bertahap.",
		})
		return
	}
	if tx.DocType == "TUG9_PEMAKAIAN" {
		c.JSON(http.StatusConflict, gin.H{
			"success": false,
			"message": "TUG-9 menggunakan konfirmasi digital tanpa gambar; QR verifikasi unik tiap tanda tangan dibuat saat PDF diterbitkan.",
		})
		return
	}
	if isTUG8VersionTwo(&tx) {
		c.JSON(http.StatusConflict, gin.H{
			"success": false,
			"message": "TUG-8 versi baru menggunakan konfirmasi digital tanpa gambar; QR verifikasi unik tiap tanda tangan dibuat saat PDF diterbitkan.",
		})
		return
	}
	if isTUG34VersionTwo(&tx) {
		c.JSON(http.StatusConflict, gin.H{
			"success": false,
			"message": "TUG 3/4 versi baru menggunakan konfirmasi digital tanpa gambar; QR verifikasi unik tiap tanda tangan dibuat saat PDF diterbitkan.",
		})
		return
	}
	if tx.DocType == "TUG10_RETURN" {
		c.JSON(http.StatusConflict, gin.H{
			"success": false,
			"message": "TUG 10 menggunakan konfirmasi tanda tangan digital tanpa gambar. QR unik untuk memverifikasi setiap tanda tangan dibuat saat PDF diterbitkan.",
		})
		return
	}

	ext, ok := validateImageUpload(c, maxSignatureBytes, false)
	if !ok {
		return
	}
	if ext == "webp" {
		c.JSON(http.StatusBadRequest, gin.H{
			"success": false,
			"message": "Berkas tanda tangan harus PNG atau JPEG.",
		})
		return
	}

	fileHeader, err := c.FormFile("file")
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Berkas tanda tangan tidak terbaca."})
		return
	}

	filename := fmt.Sprintf("%s-%s.%s", stage, uuid.NewString(), ext)
	dir := filepath.Join(storage.DirSignature, txUUID.String())
	if err := os.MkdirAll(dir, 0o755); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Gagal menyiapkan folder tanda tangan."})
		return
	}
	if err := c.SaveUploadedFile(fileHeader, filepath.Join(dir, filename)); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Gagal menyimpan berkas tanda tangan: " + err.Error()})
		return
	}

	reference := storage.SignatureReference(txUUID.String(), filename)
	reference, err = storage.UploadFile(c.Request.Context(), reference, filepath.Join(dir, filename), imageContentType(ext))
	if err != nil {
		_ = os.Remove(filepath.Join(dir, filename))
		_ = c.Error(err)
		c.JSON(http.StatusBadGateway, gin.H{"success": false, "message": "Gagal mengunggah tanda tangan ke penyimpanan file."})
		return
	}
	if storage.CloudStorageEnabled() {
		_ = os.Remove(filepath.Join(dir, filename))
	}

	// Pilih RPC sesuai jenis dokumen dan status koreksi.
	function := "record_transaction_signature"
	isTug9V2 := tx.DocType == "TUG9_PEMAKAIAN" && tx.Tug9WorkflowVersion != nil && *tx.Tug9WorkflowVersion == 2
	isTug8V2 := isTUG8VersionTwo(&tx)
	switch {
	case isTug9V2:
		function = "record_tug9_signature"
	case isTug8V2:
		function = "record_tug8_signature_v2"
	case tx.Status == "NEEDS_CORRECTION":
		function = "record_transaction_correction_signature"
	}

	if _, err := callRPC(h.db, function, map[string]interface{}{
		"transaction_id":      txUUID.String(),
		"actor_id":            signerID.String(),
		"stage":               stage,
		"signature_reference": reference,
	}); err != nil {
		_ = os.Remove(filepath.Join(dir, filename))
		if deleteErr := storage.DeleteReference(context.Background(), reference); deleteErr != nil {
			_ = c.Error(deleteErr)
		}
		workflowError(c, err, "Tanda tangan belum dapat disimpan.")
		return
	}

	invalidateAfterWrite()
	h.reconcileSignerNotifications(txUUID)

	if isFinalSignatureStage(&tx, stage) {
		var refreshed model.Transaction
		if err := h.baseTransactionQuery().First(&refreshed, "id = ?", txUUID).Error; err == nil {
			var published map[string]interface{}
			var err error
			if isTUG34VersionTwo(&tx) {
				published, err = h.publishTUG34TUG3(c, &refreshed)
			} else {
				published, err = h.publishTransaction(c, &refreshed)
			}
			if err == nil {
				invalidateAfterWrite()
				h.reconcileSignerNotifications(txUUID)
				message := "Tanda tangan penerima berhasil disimpan dan PDF resmi diterbitkan."
				if isTUG34VersionTwo(&tx) {
					message = "Tanda tangan persetujuan dicatat dan PDF TUG-3 diterbitkan."
				}
				c.JSON(http.StatusOK, gin.H{
					"success":     true,
					"message":     message,
					"stage":       stage,
					"transaction": published,
				})
				return
			}
		}
	}

	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"message": "Tanda tangan berhasil disimpan.",
		"stage":   stage,
	})
}

// ConfirmDigitalSignature records an authenticated signer's confirmation without
// requiring a handwritten signature image.
func (h *TransactionHandler) ConfirmDigitalSignature(c *gin.Context) {
	txUUID, err := uuid.Parse(c.Param("id"))
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "ID transaksi tidak valid."})
		return
	}
	stage := strings.ToLower(strings.TrimSpace(c.Param("stage")))
	if !validSignatureStages[stage] {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Tahap tanda tangan tidak valid."})
		return
	}
	claims := currentClaims(c)
	if claims == nil || actorID(c) == nil {
		c.JSON(http.StatusUnauthorized, gin.H{"success": false, "message": "Identitas akun pada sesi tidak valid."})
		return
	}

	var tx model.Transaction
	if err := h.db.First(&tx, "id = ?", txUUID).Error; err != nil {
		if err == gorm.ErrRecordNotFound {
			c.JSON(http.StatusNotFound, gin.H{"success": false, "message": "Transaksi tidak ditemukan."})
		} else {
			_ = c.Error(err)
			c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Transaksi belum dapat dibaca."})
		}
		return
	}
	isTug10 := tx.DocType == "TUG10_RETURN"
	isTug9V2 := isTUG9VersionTwo(&tx)
	isTug8V2 := isTUG8VersionTwo(&tx)
	isTug34V2 := isTUG34VersionTwo(&tx)
	if !supportsDigitalSignature(&tx) {
		c.JSON(http.StatusConflict, gin.H{"success": false, "message": "Konfirmasi tanda tangan digital tidak tersedia untuk alur dokumen ini."})
		return
	}
	if isTug34V2 && isTUG34SecondaryStage(stage) {
		if !h.canSignTUG34SecondaryStage(c, &tx, stage) {
			c.JSON(http.StatusConflict, gin.H{"success": false, "message": "Tahap tanda tangan TUG-4 ini belum menjadi tugas akun Anda atau dokumennya belum siap."})
			return
		}
		placeholder, err := digitalSignaturePlaceholder()
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Gagal menyiapkan catatan tanda tangan digital."})
			return
		}
		filename := fmt.Sprintf("%s-digital-%s.png", stage, uuid.NewString())
		reference := storage.SignatureReference(txUUID.String(), filename)
		reference, err = storage.UploadBytes(c.Request.Context(), reference, filename, "image/png", placeholder)
		if err != nil {
			_ = c.Error(err)
			c.JSON(http.StatusBadGateway, gin.H{"success": false, "message": "Gagal mengunggah catatan tanda tangan digital ke penyimpanan file."})
			return
		}
		if err := h.recordTUG34SecondarySignature(c, &tx, *actorID(c), stage, reference, signerAccountName(claims)); err != nil {
			_ = os.Remove(storage.LocalPath(reference))
			if deleteErr := storage.DeleteReference(context.Background(), reference); deleteErr != nil {
				_ = c.Error(deleteErr)
			}
			workflowError(c, err, "Konfirmasi tanda tangan TUG-4 belum dapat disimpan.")
			return
		}
		invalidateAfterWrite()
		h.reconcileSignerNotifications(tx.ID)
		complete, err := h.tug34SecondarySignaturesComplete(tx.ID)
		if err != nil {
			_ = c.Error(err)
			c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Tanda tangan tercatat, tetapi status tanda tangan TUG-4 belum dapat dibaca."})
			return
		}
		if complete {
			var refreshed model.Transaction
			if err := h.baseTransactionQuery().First(&refreshed, "id = ?", tx.ID).Error; err != nil {
				_ = c.Error(err)
				c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Tanda tangan lengkap, tetapi dokumen TUG-4 belum dapat dimuat."})
				return
			}
			published, err := h.publishTransaction(c, &refreshed)
			if err != nil {
				workflowError(c, err, "Tanda tangan lengkap, tetapi PDF TUG-4 belum dapat diterbitkan otomatis.")
				return
			}
			invalidateAfterWrite()
			h.reconcileSignerNotifications(tx.ID)
			c.JSON(http.StatusOK, gin.H{
				"success": true,
				"message": "Tanda tangan TUG-4 lengkap dan PDF diterbitkan otomatis.",
				"stage":   stage,
				"transaction": published,
			})
			return
		}
		c.JSON(http.StatusOK, gin.H{
			"success": true,
			"message": "Konfirmasi tanda tangan TUG-4 tercatat atas nama akun yang login.",
			"stage":   stage,
		})
		return
	}
	activeStage := h.canSignStage(c, &tx)
	if activeStage == nil || *activeStage != stage {
		message := "Tahap tanda tangan ini belum menjadi giliran akun Anda."
		if isTug8V2 && tx.Tug8WorkflowStage != nil && *tx.Tug8WorkflowStage == stage {
			message = tug8SignerAssignmentMessage(stage)
		} else if isTug34V2 && tx.Tug9WorkflowStage != nil && *tx.Tug9WorkflowStage == stage {
			message = tug34SignerAssignmentMessage(stage)
		}
		c.JSON(http.StatusConflict, gin.H{"success": false, "message": message})
		return
	}

	filename := fmt.Sprintf("%s-digital-%s.png", stage, uuid.NewString())
	// Signature RPCs persist the authenticated actor and time; this transparent
	// pixel preserves the existing storage-reference contract without a drawn mark.
	var placeholder bytes.Buffer
	if err := png.Encode(&placeholder, image.NewNRGBA(image.Rect(0, 0, 1, 1))); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Gagal menyiapkan catatan tanda tangan digital."})
		return
	}
	reference := storage.SignatureReference(txUUID.String(), filename)
	reference, err = storage.UploadBytes(c.Request.Context(), reference, filename, "image/png", placeholder.Bytes())
	if err != nil {
		_ = c.Error(err)
		c.JSON(http.StatusBadGateway, gin.H{"success": false, "message": "Gagal mengunggah catatan tanda tangan digital ke penyimpanan file."})
		return
	}
	function := "record_transaction_signature"
	switch {
	case isTUG10VersionTwo(&tx):
		function = "record_tug10_signature"
	case isTug9V2:
		function = "record_tug9_signature"
	case isTug8V2:
		function = "record_tug8_signature_v2"
	case isTug34V2:
		function = "record_tug34_signature_v2"
	case tx.Status == "NEEDS_CORRECTION":
		function = "record_transaction_correction_signature"
	}
	payload := map[string]interface{}{
		"transaction_id":      txUUID.String(),
		"actor_id":            claims.ID,
		"stage":               stage,
		"signature_reference": reference,
	}
	recordSignature := func(db *gorm.DB) error {
		if _, err := callRPC(db, function, payload); err != nil {
			return err
		}
		if stage == "approval" {
			name := signerAccountName(claims)
			if name == "" {
				return fmt.Errorf("nama akun manager tidak tersedia untuk dokumen")
			}
			return db.Model(&model.Transaction{}).
				Where("id = ?", txUUID).
				Update("known_by_name", name).Error
		}
		return nil
	}
	var recordErr error
	if stage == "approval" {
		recordErr = h.db.Transaction(recordSignature)
	} else {
		recordErr = recordSignature(h.db)
	}
	if recordErr != nil {
		_ = os.Remove(storage.LocalPath(reference))
		if deleteErr := storage.DeleteReference(context.Background(), reference); deleteErr != nil {
			_ = c.Error(deleteErr)
		}
		workflowError(c, recordErr, "Konfirmasi tanda tangan belum dapat disimpan.")
		return
	}
	invalidateAfterWrite()
	h.reconcileSignerNotifications(txUUID)

	if hasStagedPublicationWorkflow(&tx) {
		var refreshed model.Transaction
		if err := h.baseTransactionQuery().First(&refreshed, "id = ?", txUUID).Error; err != nil {
			_ = c.Error(err)
			c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Tanda tangan tercatat, tetapi dokumen final belum dapat dimuat."})
			return
		}
		if isFinalSignatureStage(&refreshed, stage) {
			var published map[string]interface{}
			var err error
			if isTug34V2 {
				published, err = h.publishTUG34TUG3(c, &refreshed)
			} else {
				published, err = h.publishTransaction(c, &refreshed)
			}
			if err != nil {
				fallback := "Tanda tangan tercatat, tetapi PDF final belum dapat diterbitkan."
				if isTug34V2 {
					fallback = "Tanda tangan tercatat, tetapi PDF TUG-3 belum dapat diterbitkan."
				}
				workflowError(c, err, fallback)
				return
			}
			invalidateAfterWrite()
			h.reconcileSignerNotifications(txUUID)
			message := "Tanda tangan terakhir tercatat dan PDF final dengan QR verifikasi unik per tanda tangan telah diterbitkan."
			if isTug34V2 {
				message = "Persetujuan final tercatat dan PDF TUG-3 telah diterbitkan. Tanda tangan TUG-4 kini dapat dilengkapi."
			}
			c.JSON(http.StatusOK, gin.H{
				"success":     true,
				"message":     message,
				"stage":       stage,
				"transaction": published,
			})
			return
		}
	}

	message := "Konfirmasi tanda tangan tercatat atas nama akun yang login."
	if isTug10 {
		message = "Tanda tangan digital TUG 10 berhasil dicatat; QR unik untuk verifikasi akan disertakan pada PDF final."
	}
	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"message": message,
		"stage":   stage,
	})
}

func tug8SignerAssignmentMessage(stage string) string {
	switch stage {
	case "warehouse_head":
		return "Tanda tangan Kepala Gudang TUG-8 hanya dapat dilakukan akun sofyan.hartopo dengan role PIC Gudang dan cakupan gudang asal yang aktif."
	case "inspector":
		return "Akun belum memenuhi role Pemeriksa dan cakupan gudang asal yang diwajibkan. Minta administrator memeriksa role, gudang utama, dan penugasan Pemeriksa."
	case "recipient":
		return "Tahap penerimaan hanya dapat ditandatangani PIC Gudang tujuan dengan cakupan aktif, atau PIC global yang ditetapkan."
	case "approval":
		return "Akun Manager Anda belum ditugaskan pada gudang tujuan."
	default:
		return "Tahap tanda tangan ini belum menjadi giliran akun Anda."
	}
}

func tug34SignerAssignmentMessage(stage string) string {
	switch stage {
	case "warehouse_head":
		return "Tanda tangan Kepala Gudang TUG 3/4 hanya dapat dilakukan akun sofyan.hartopo dengan role PIC Gudang dan penugasan gudang penerima yang aktif."
	case "inspector":
		return "Akun belum memenuhi role Pemeriksa dan cakupan gudang penerima yang diwajibkan."
	case "recipient":
		return "Tahap penerimaan TUG-3/4 hanya dapat dilakukan oleh akun ber-role PIC Gudang yang tercakup pada gudang tujuan."
	case "approval":
		return "Akun Manager Anda belum ditugaskan pada gudang penerima."
	default:
		return "Tahap tanda tangan ini belum menjadi giliran akun Anda."
	}
}

func isFinalSignatureStage(tx *model.Transaction, stage string) bool {
	return hasStagedPublicationWorkflow(tx) && (stage == "approval" || tx.Status == "APPROVED")
}

func hasStagedPublicationWorkflow(tx *model.Transaction) bool {
	return isTUG9VersionTwo(tx) || isTUG8VersionTwo(tx) || isTUG34VersionTwo(tx)
}

func supportsDigitalSignature(tx *model.Transaction) bool {
	if tx == nil {
		return false
	}
	switch tx.DocType {
	case "TUG9_PEMAKAIAN", "TUG8_MUTASI_KELUAR", "TUG3_4_PENERIMAAN", "TUG10_RETURN":
		return true
	default:
		return false
	}
}

func signerAccountName(claims *utils.JWTClaims) string {
	if claims == nil {
		return ""
	}
	if name := strings.TrimSpace(claims.FullName); name != "" {
		return name
	}
	return strings.TrimSpace(claims.Username)
}

// ---------------------------------------------------------------------------
// POST /api/transactions/:id/photo
// ---------------------------------------------------------------------------

// UploadInspectionPhoto menangani POST /api/transactions/:id/photo.
func (h *TransactionHandler) UploadInspectionPhoto(c *gin.Context) {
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

	claims := currentClaims(c)
	if claims == nil {
		c.JSON(http.StatusUnauthorized, gin.H{"success": false, "message": "Sesi tidak valid."})
		return
	}

	if claims.HasRole("admin") {
		c.JSON(http.StatusForbidden, gin.H{
			"success": false,
			"message": "Role Administrator hanya bertugas memantau dan tidak dapat mengunggah foto inspeksi.",
		})
		return
	}

	// Validasi pembatasan unit / warehouse
	if !isUserWarehouseAuthorized(claims, &tx) {
		c.JSON(http.StatusForbidden, gin.H{
			"success": false,
			"message": "Akses ditolak: Anda tidak memiliki wewenang pada unit kerja transaksi ini.",
		})
		return
	}

	if !claims.HasRole("pemeriksa") && !claims.HasRole("pic_gudang") {
		c.JSON(http.StatusForbidden, gin.H{
			"success": false,
			"message": "Akses ditolak: Hanya Tim Pemeriksa atau PIC Gudang yang berhak mengunggah foto inspeksi.",
		})
		return
	}

	ext, ok := validateImageUpload(c, maxPhotoBytes, true)
	if !ok {
		return
	}

	fileHeader, err := c.FormFile("file")
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Pilih satu foto untuk diunggah."})
		return
	}

	filename := uuid.NewString() + "." + ext
	dir := filepath.Join(storage.DirInspection, txUUID.String())
	if err := os.MkdirAll(dir, 0o755); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Gagal menyiapkan folder foto."})
		return
	}
	if err := c.SaveUploadedFile(fileHeader, filepath.Join(dir, filename)); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Gagal menyimpan foto: " + err.Error()})
		return
	}

	reference := storage.InspectionReference(txUUID.String(), filename)
	reference, err = storage.UploadFile(c.Request.Context(), reference, filepath.Join(dir, filename), imageContentType(ext))
	if err != nil {
		_ = os.Remove(filepath.Join(dir, filename))
		_ = c.Error(err)
		c.JSON(http.StatusBadGateway, gin.H{"success": false, "message": "Gagal mengunggah foto ke penyimpanan file."})
		return
	}
	if storage.CloudStorageEnabled() {
		_ = os.Remove(filepath.Join(dir, filename))
	}

	photoType := strings.ToLower(strings.TrimSpace(c.DefaultQuery("type", "item")))
	targetColumn := "photo_item_url"
	successMsg := "Foto pemeriksaan fisik material berhasil disimpan."
	if photoType == "delivery_order" || photoType == "surat_jalan" {
		targetColumn = "photo_delivery_order_url"
		successMsg = "Foto surat jalan berhasil disimpan."
	}

	function := "update_submitted_transaction"
	if tx.Status == "DRAFT" {
		function = "update_draft_transaction"
	}
	if _, err := callRPC(h.db, function, map[string]interface{}{
		"transaction_id": txUUID.String(),
		"actor_id":       safeActorString(c),
		"changes":        map[string]interface{}{targetColumn: reference},
	}); err != nil {
		_ = os.Remove(filepath.Join(dir, filename))
		if deleteErr := storage.DeleteReference(context.Background(), reference); deleteErr != nil {
			_ = c.Error(deleteErr)
		}
		workflowError(c, err, "Foto belum dapat disimpan.")
		return
	}

	invalidateAfterWrite()

	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"message": successMsg,
		"photo": gin.H{
			"signed_url": storage.SignedURL(reference, requestBaseURL(c)),
			"expires_in": 0,
		},
	})
}

// ---------------------------------------------------------------------------
// PATCH / PUT /api/transactions/:id
// ---------------------------------------------------------------------------

// UpdateTransaction menangani PATCH dan PUT /api/transactions/:id.
//
// Hanya kolom pada daftar putih yang diteruskan, sehingga permintaan tidak
// dapat mengubah status atau kolom tanda tangan secara langsung.
func (h *TransactionHandler) UpdateTransaction(c *gin.Context) {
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

	claims := currentClaims(c)
	if claims == nil {
		c.JSON(http.StatusUnauthorized, gin.H{"success": false, "message": "Sesi tidak valid."})
		return
	}

	if claims.HasRole("admin") {
		c.JSON(http.StatusForbidden, gin.H{
			"success": false,
			"message": "Role Administrator hanya bertugas memantau dan tidak dapat mengubah transaksi operasional.",
		})
		return
	}

	// Validasi pembatasan unit / warehouse
	if !isUserWarehouseAuthorized(claims, &tx) {
		c.JSON(http.StatusForbidden, gin.H{
			"success": false,
			"message": "Akses ditolak: Anda tidak memiliki wewenang pada unit kerja transaksi ini.",
		})
		return
	}

	if tx.Status != "DRAFT" && tx.Status != "SUBMITTED" {
		c.JSON(http.StatusConflict, gin.H{
			"success": false,
			"message": "Transaksi hanya dapat diedit pada status DRAFT atau SUBMITTED.",
		})
		return
	}

	var body map[string]interface{}
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Data perubahan tidak valid."})
		return
	}

	// Frontend mengirim { "changes": { ... } }; klien lain mengirim langsung.
	changes := body
	if nested, ok := body["changes"].(map[string]interface{}); ok {
		changes = nested
	}
	if isTUG10VersionTwo(&tx) &&
		(tx.SigInspectorURL != nil || tx.SigWarehouseHeadURL != nil) &&
		(changes["inspector_name"] != nil || changes["recipient_name"] != nil) {
		c.JSON(http.StatusConflict, gin.H{
			"success": false,
			"message": "Penugasan Penerima/Pemeriksa tidak dapat diubah setelah tanda tangan TUG-10 mulai dicatat.",
		})
		return
	}

	filtered := map[string]interface{}{}
	for key, value := range changes {
		if key == "items" {
			filtered[key] = value
			continue
		}
		if editableTransactionFields[key] {
			filtered[key] = value
		}
	}

	if len(filtered) == 0 {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Tidak ada kolom yang dapat diperbarui."})
		return
	}

	function := "update_submitted_transaction"
	if tx.Status == "DRAFT" {
		function = "update_draft_transaction"
	}

	if _, err := callRPC(h.db, function, map[string]interface{}{
		"transaction_id": txUUID.String(),
		"actor_id":       safeActorString(c),
		"changes":        filtered,
	}); err != nil {
		workflowError(c, err, "Perubahan transaksi gagal disimpan.")
		return
	}

	invalidateAfterWrite()

	var refreshed model.Transaction
	if err := h.baseTransactionQuery().First(&refreshed, "id = ?", txUUID).Error; err == nil {
		c.JSON(http.StatusOK, gin.H{
			"success":     true,
			"message":     "Transaksi berhasil diperbarui.",
			"transaction": h.buildDetailPayload(c, &refreshed),
		})
		return
	}

	c.JSON(http.StatusOK, gin.H{"success": true, "message": "Transaksi berhasil diperbarui."})
}

// ---------------------------------------------------------------------------
// POST /api/transactions/:id/cancel  dan  DELETE /api/transactions/:id
// ---------------------------------------------------------------------------

type cancelTransactionRequest struct {
	Reason string `json:"reason"`
}

// CancelTransaction menangani pembatalan transaksi.
func (h *TransactionHandler) CancelTransaction(c *gin.Context) {
	txUUID, err := uuid.Parse(c.Param("id"))
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "ID transaksi tidak valid."})
		return
	}

	var req cancelTransactionRequest
	_ = c.ShouldBindJSON(&req)
	reason := strings.TrimSpace(req.Reason)
	if len(reason) < 3 || len(reason) > 1000 {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Alasan pembatalan harus 3 sampai 1000 karakter."})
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

	if claims.HasRole("admin") {
		c.JSON(http.StatusForbidden, gin.H{
			"success": false,
			"message": "Role Administrator hanya bertugas memantau dan tidak dapat membatalkan transaksi.",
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

	if !claims.HasRole("manager") && !claims.HasRole("pic_gudang") {
		c.JSON(http.StatusForbidden, gin.H{
			"success": false,
			"message": "Akses ditolak: Hanya Manager atau PIC Gudang yang berhak membatalkan transaksi.",
		})
		return
	}

	function := ""
	switch tx.Status {
	case "DRAFT":
		function = "cancel_draft_transaction"
	case "SUBMITTED":
		function = "cancel_submitted_transaction"
	default:
		c.JSON(http.StatusConflict, gin.H{
			"success": false,
			"message": fmt.Sprintf("Transaksi berstatus %s tidak dapat dibatalkan.", tx.Status),
		})
		return
	}

	result, err := callRPC(h.db, function, map[string]interface{}{
		"transaction_id": txUUID.String(),
		"actor_id":       safeActorString(c),
		"reason":         reason,
	})
	if err != nil {
		workflowError(c, err, "Transaksi gagal dibatalkan.")
		return
	}

	invalidateAfterWrite()
	h.reconcileSignerNotifications(txUUID)

	docNumber := "-"
	if tx.DocNumber != nil && *tx.DocNumber != "" {
		docNumber = *tx.DocNumber
	}

	c.JSON(http.StatusOK, gin.H{
		"success":     true,
		"message":     fmt.Sprintf("Dokumen %s berhasil dibatalkan.", docNumber),
		"transaction": result,
	})
}

// ---------------------------------------------------------------------------
// GET /api/transactions/export-xlsx
// ---------------------------------------------------------------------------

// ExportTransactionsXlsx menangani ekspor daftar transaksi ke Excel.
func (h *TransactionHandler) ExportTransactionsXlsx(c *gin.Context) {
	docType := strings.TrimSpace(c.Query("doc_type"))
	status := strings.TrimSpace(c.Query("status"))
	startDate := strings.TrimSpace(c.Query("start_date"))
	endDate := strings.TrimSpace(c.Query("end_date"))
	search := sanitizeSearchTerm(c.Query("q"))
	warehouseID := c.Query("warehouse_id")

	query := h.db.Model(&model.Transaction{}).
		Preload("SourceWarehouse").
		Preload("TargetWarehouse").
		Preload("TargetUnit").
		Preload("Items.Item")

	if docType != "" {
		query = query.Where("doc_type = ?", docType)
	}
	if status != "" {
		query = query.Where("status = ?", status)
	}
	if startDate != "" {
		query = query.Where("transaction_date >= ?", startDate)
	}
	if endDate != "" {
		query = query.Where("transaction_date <= ?", endDate)
	}
	if search != "" {
		s := "%" + search + "%"
		query = query.Where(
			"COALESCE(doc_number,'') ILIKE ? OR COALESCE(recipient_name,'') ILIKE ? OR COALESCE(work_name,'') ILIKE ?",
			s, s, s,
		)
	}
	if warehouseID != "" {
		query = query.Where("(source_warehouse_id = ? OR target_warehouse_id = ?)", warehouseID, warehouseID)
	}

	var list []model.Transaction
	if err := query.Order("transaction_date DESC").Find(&list).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": err.Error()})
		return
	}

	f := excelize.NewFile()
	sheet := "Data Transaksi"
	f.SetSheetName("Sheet1", sheet)

	headers := []string{
		"No", "No Dokumen", "Tanggal", "Jenis Dokumen", "Status", "Gudang Asal",
		"Gudang Tujuan", "Penerima / Pemohon", "Pekerjaan / Mitra", "Kode Barang",
		"Nama Material", "Jumlah", "Satuan", "Harga Satuan", "Total Nilai",
	}
	for colIdx, header := range headers {
		cell, _ := excelize.CoordinatesToCellName(colIdx+1, 1)
		f.SetCellValue(sheet, cell, header)
	}

	row := 2
	seq := 1
	for _, tx := range list {
		docNumber := "-"
		if tx.DocNumber != nil && *tx.DocNumber != "" {
			docNumber = *tx.DocNumber
		}
		recipient := "-"
		if tx.RecipientName != nil && *tx.RecipientName != "" {
			recipient = *tx.RecipientName
		}
		work := "-"
		if tx.WorkName != nil && *tx.WorkName != "" {
			work = *tx.WorkName
		}
		source := warehouseName(tx.SourceWarehouse)
		target := warehouseName(tx.TargetWarehouse)

		if len(tx.Items) == 0 {
			values := []interface{}{
				seq, docNumber, tx.TransactionDate, tx.DocType, tx.Status,
				source, target, recipient, work, "-", "-", 0, "-", 0, 0,
			}
			for colIdx, value := range values {
				cell, _ := excelize.CoordinatesToCellName(colIdx+1, row)
				f.SetCellValue(sheet, cell, value)
			}
			row++
			seq++
			continue
		}

		for _, item := range tx.Items {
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
			values := []interface{}{
				seq, docNumber, tx.TransactionDate, tx.DocType, tx.Status,
				source, target, recipient, work, code, name,
				item.Quantity, uom, item.UnitPrice, item.TotalPrice,
			}
			for colIdx, value := range values {
				cell, _ := excelize.CoordinatesToCellName(colIdx+1, row)
				f.SetCellValue(sheet, cell, value)
			}
			row++
			seq++
		}
	}

	name := docType
	if name == "" {
		name = "Semua"
	}

	c.Header("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
	c.Header("Content-Disposition", fmt.Sprintf("attachment; filename=Monitoring_Transaksi_%s_%d.xlsx", name, time.Now().Unix()))
	_ = f.Write(c.Writer)
}
