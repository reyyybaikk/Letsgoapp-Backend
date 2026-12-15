package handler

import (
	"bytes"
	"context"
	"crypto/subtle"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/png"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"letsgo-backend-go/internal/documentverification"
	"letsgo-backend-go/internal/model"
	"letsgo-backend-go/internal/recipientsigning"
	"letsgo-backend-go/pkg/storage"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const (
	recipientSigningLinkTTL  = 24 * time.Hour
	recipientOTPExpiry       = 5 * time.Minute
	recipientOTPResendDelay  = time.Minute
	recipientOTPSendLimit    = 5
	recipientOTPAttemptLimit = 5
)

//go:embed templates/recipient_signing.html templates/recipient_signing.js
var recipientSigningTemplateFS embed.FS

type RecipientSigningOptions struct {
	BaseURL      string
	Secret       string
	WebhookURL   string
	WebhookToken string
	ConsentText  string
}

type RecipientSigningHandler struct {
	db           *gorm.DB
	transactions *TransactionHandler
	options      RecipientSigningOptions
	delivery     recipientsigning.OTPDelivery
	configError  error
}

type recipientSigningSession struct {
	ID                 uuid.UUID  `gorm:"column:id"`
	TransactionID      uuid.UUID  `gorm:"column:transaction_id"`
	WorkflowStage      string     `gorm:"column:workflow_stage"`
	TokenHash          string     `gorm:"column:token_hash"`
	TokenCiphertext    []byte     `gorm:"column:token_ciphertext"`
	RecipientPhoneHash string     `gorm:"column:recipient_phone_hash"`
	OTPHash            *string    `gorm:"column:otp_hash"`
	OTPRequestedAt     *time.Time `gorm:"column:otp_requested_at"`
	OTPExpiresAt       *time.Time `gorm:"column:otp_expires_at"`
	OTPVerifiedAt      *time.Time `gorm:"column:otp_verified_at"`
	OTPAttemptCount    int        `gorm:"column:otp_attempt_count"`
	OTPSendCount       int        `gorm:"column:otp_send_count"`
	ExpiresAt          time.Time  `gorm:"column:expires_at"`
	ConsumedAt         *time.Time `gorm:"column:consumed_at"`
	RevokedAt          *time.Time `gorm:"column:revoked_at"`
	IsActive           bool       `gorm:"column:is_active"`
}

type recipientSigningTarget struct {
	Type  string `json:"type"`
	ID    string `json:"id"`
	Label string `json:"label"`
}

type recipientProfileOption struct {
	ID                   string `json:"id"`
	FullName             string `json:"full_name"`
	RoleTitle            string `json:"role_title"`
	RecipientWorkplaceID string `json:"recipient_workplace_id,omitempty"`
}

type recipientWorkplaceOption struct {
	Type  string `json:"type"`
	ID    string `json:"id"`
	Label string `json:"label"`
}

type recipientSigningError struct {
	status  int
	message string
}

func (e recipientSigningError) Error() string { return e.message }

func NewRecipientSigningHandler(
	db *gorm.DB,
	transactions *TransactionHandler,
	options RecipientSigningOptions,
) *RecipientSigningHandler {
	handler := &RecipientSigningHandler{
		db:           db,
		transactions: transactions,
		options:      options,
	}
	if strings.TrimSpace(options.WebhookURL) != "" {
		delivery, err := recipientsigning.NewWebhookOTPDelivery(options.WebhookURL, options.WebhookToken)
		if err != nil {
			handler.configError = err
		} else {
			handler.delivery = delivery
		}
	}
	return handler
}

func (h *RecipientSigningHandler) Page(c *gin.Context) {
	h.setSecurityHeaders(c)
	page, err := recipientSigningTemplateFS.ReadFile("templates/recipient_signing.html")
	if err != nil {
		_ = c.Error(err)
		c.String(http.StatusInternalServerError, "Halaman tanda tangan belum dapat dimuat.")
		return
	}
	c.Data(http.StatusOK, "text/html; charset=utf-8", page)
}

func (h *RecipientSigningHandler) Script(c *gin.Context) {
	h.setSecurityHeaders(c)
	script, err := recipientSigningTemplateFS.ReadFile("templates/recipient_signing.js")
	if err != nil {
		_ = c.Error(err)
		c.String(http.StatusInternalServerError, "Skrip tanda tangan belum dapat dimuat.")
		return
	}
	c.Data(http.StatusOK, "application/javascript; charset=utf-8", script)
}

func (h *RecipientSigningHandler) CreateLink(c *gin.Context) {
	claims := currentClaims(c)
	userID := actorID(c)
	if claims == nil || userID == nil || claims.HasRole("admin") {
		c.JSON(http.StatusForbidden, gin.H{"success": false, "message": "Akun ini tidak berwenang membuat tautan tanda tangan penerima."})
		return
	}
	if err := h.ready(); err != nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"success": false, "message": err.Error()})
		return
	}
	txID, err := uuid.Parse(c.Param("id"))
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "ID transaksi tidak valid."})
		return
	}
	var request struct {
		Phone string `json:"phone" binding:"required"`
	}
	if err := c.ShouldBindJSON(&request); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Nomor telepon penerima wajib diisi."})
		return
	}
	phone, err := recipientsigning.NormalizePhone(request.Phone)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Gunakan nomor telepon internasional, misalnya +6281234567890."})
		return
	}
	phoneHash, err := recipientsigning.PhoneHash(h.options.Secret, phone)
	if err != nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"success": false, "message": "Konfigurasi tanda tangan penerima belum lengkap."})
		return
	}
	allowed, authorizationErr := h.authorizedToCreateLink(c, txID)
	if authorizationErr != nil {
		_ = c.Error(authorizationErr)
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Hak akses transaksi belum dapat diverifikasi."})
		return
	}
	if !allowed {
		c.JSON(http.StatusForbidden, gin.H{"success": false, "message": "Akun ini tidak berwenang membuat tautan untuk tahap penerima transaksi."})
		return
	}

	rawToken, err := documentverification.GenerateToken()
	if err != nil {
		_ = c.Error(err)
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Tautan tanda tangan belum dapat dibuat."})
		return
	}
	ciphertext, err := recipientsigning.EncryptToken(h.options.Secret, rawToken)
	if err != nil {
		_ = c.Error(err)
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Tautan tanda tangan belum dapat dibuat."})
		return
	}
	link, err := recipientsigning.SigningURL(h.options.BaseURL, rawToken)
	if err != nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"success": false, "message": "Alamat publik halaman tanda tangan belum dikonfigurasi dengan benar."})
		return
	}

	expiresAt := time.Now().UTC().Add(recipientSigningLinkTTL)
	var responseURL string
	var responseExpiry time.Time
	err = h.db.Transaction(func(dbTx *gorm.DB) error {
		var tx model.Transaction
		if err := dbTx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&tx, "id = ?", txID).Error; err != nil {
			return err
		}
		if err := validateRecipientWorkflow(&tx); err != nil {
			return err
		}
		if !h.transactions.canIssueRecipientSigningLink(c, &tx) {
			return recipientSigningError{status: http.StatusForbidden, message: "Akun ini tidak lagi berwenang membuat tautan penerima."}
		}
		workflowStage := recipientWorkflowStage(&tx)
		options, err := h.workplaceOptions(&tx)
		if err != nil {
			return err
		}
		if len(options) == 0 {
			return recipientSigningError{status: http.StatusConflict, message: "Lokasi/unit tujuan belum tersedia di master data."}
		}
		var existing recipientSigningSession
		err = dbTx.Clauses(clause.Locking{Strength: "UPDATE"}).
			Where("transaction_id = ? AND is_active", txID).
			First(&existing).Error
		if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		if err == nil && existing.WorkflowStage == workflowStage && time.Now().UTC().Before(existing.ExpiresAt) &&
			constantTimeStringEqual(existing.RecipientPhoneHash, phoneHash) {
			reusedToken, decryptErr := recipientsigning.DecryptToken(h.options.Secret, existing.TokenCiphertext)
			if decryptErr != nil {
				return decryptErr
			}
			responseURL, err = recipientsigning.SigningURL(h.options.BaseURL, reusedToken)
			responseExpiry = existing.ExpiresAt
			return err
		}
		if err == nil {
			now := time.Now().UTC()
			if err := dbTx.Model(&recipientSigningSession{}).
				Where("id = ? AND is_active", existing.ID).
				Updates(map[string]interface{}{
					"is_active":        false,
					"revoked_at":       now,
					"token_ciphertext": []byte{},
					"otp_hash":         nil,
				}).Error; err != nil {
				return err
			}
		}

		sessionID := uuid.New()
		expiresAt = time.Now().UTC().Add(recipientSigningLinkTTL)
		if err := dbTx.Table("recipient_signing_sessions").Create(map[string]interface{}{
			"id":                   sessionID,
			"transaction_id":       txID,
			"workflow_stage":       workflowStage,
			"created_by":           userID,
			"token_hash":           documentverification.HashToken(rawToken),
			"token_ciphertext":     ciphertext,
			"recipient_phone_hash": phoneHash,
			"expires_at":           expiresAt,
			"is_active":            true,
		}).Error; err != nil {
			return err
		}
		newValues, _ := json.Marshal(map[string]interface{}{
			"stage":      workflowStage,
			"session_id": sessionID,
			"expires_at": expiresAt,
		})
		emptyObj := "{}"
		auditReason := "recipient"
		auditEvent := model.TransactionAuditEvent{
			ID:             uuid.New(),
			TransactionID:  txID,
			ActorID:        userID,
			EventType:      "RECIPIENT_SIGNING_LINK_CREATED",
			Reason:         &auditReason,
			PreviousValues: &emptyObj,
			NewValues:      stringPointer(string(newValues)),
			CreatedAt:      time.Now().UTC(),
		}
		if err := dbTx.Create(&auditEvent).Error; err != nil {
			return err
		}
		responseURL = link
		responseExpiry = expiresAt
		return nil
	})
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			c.JSON(http.StatusNotFound, gin.H{"success": false, "message": "Transaksi tidak ditemukan."})
			return
		}
		var signingErr recipientSigningError
		if errors.As(err, &signingErr) {
			c.JSON(signingErr.status, gin.H{"success": false, "message": signingErr.message})
			return
		}
		_ = c.Error(err)
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Tautan tanda tangan belum dapat dibuat."})
		return
	}
	c.JSON(http.StatusCreated, gin.H{
		"success":    true,
		"url":        responseURL,
		"expires_at": responseExpiry,
	})
}

func (h *RecipientSigningHandler) Context(c *gin.Context) {
	if err := h.ready(); err != nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"success": false, "message": err.Error()})
		return
	}
	session, status := h.loadSession(c, false)
	if status != 0 {
		h.writeSessionError(c, status)
		return
	}
	var tx model.Transaction
	if err := h.db.First(&tx, "id = ?", session.TransactionID).Error; err != nil {
		_ = c.Error(err)
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Data dokumen belum dapat dimuat."})
		return
	}
	target, err := h.workflowTarget(&tx)
	if err != nil {
		h.writeWorkflowError(c, err)
		return
	}
	workplaces, err := h.workplaceOptions(&tx)
	if err != nil {
		h.writeWorkflowError(c, err)
		return
	}
	if len(workplaces) == 0 {
		c.JSON(http.StatusConflict, gin.H{"success": false, "message": "Lokasi/unit tujuan belum tersedia di master data."})
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"document": gin.H{
			"doc_number": tx.DocNumber,
			"doc_type":   tx.DocType,
		},
		"target":       target,
		"workplaces":   workplaces,
		"consent_text": h.options.ConsentText,
	})
}

func (h *RecipientSigningHandler) RequestOTP(c *gin.Context) {
	if err := h.ready(); err != nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"success": false, "message": err.Error()})
		return
	}
	var request struct {
		Phone string `json:"phone" binding:"required"`
	}
	if err := c.ShouldBindJSON(&request); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Nomor telepon undangan wajib diisi."})
		return
	}
	phone, err := recipientsigning.NormalizePhone(request.Phone)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Nomor telepon tidak valid."})
		return
	}
	session, status := h.loadSession(c, false)
	if status != 0 {
		h.writeSessionError(c, status)
		return
	}
	phoneHash, _ := recipientsigning.PhoneHash(h.options.Secret, phone)
	if !constantTimeStringEqual(phoneHash, session.RecipientPhoneHash) {
		c.JSON(http.StatusOK, gin.H{
			"success": true,
			"message": "Jika nomor sesuai dengan undangan, kode OTP akan dikirim.",
		})
		return
	}
	if _, err := h.workflowTargetForSession(session); err != nil {
		h.writeWorkflowError(c, err)
		return
	}

	code, err := recipientsigning.NewOTP()
	if err != nil {
		_ = c.Error(err)
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Kode OTP belum dapat dibuat."})
		return
	}
	otpHash, err := recipientsigning.OTPHash(h.options.Secret, session.ID.String(), code)
	if err != nil {
		_ = c.Error(err)
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Kode OTP belum dapat dibuat."})
		return
	}
	now := time.Now().UTC()
	nextSendCount := 0
	var throttled bool
	var retryAfter int
	var stateErr error
	err = h.db.Transaction(func(dbTx *gorm.DB) error {
		var locked recipientSigningSession
		if err := dbTx.Clauses(clause.Locking{Strength: "UPDATE"}).
			Where("id = ?", session.ID).First(&locked).Error; err != nil {
			return err
		}
		if !sessionIsActive(&locked, now) {
			return recipientSigningError{status: http.StatusGone, message: "Tautan tanda tangan sudah tidak berlaku."}
		}
		if !constantTimeStringEqual(phoneHash, locked.RecipientPhoneHash) {
			return recipientSigningError{status: http.StatusBadRequest, message: "Nomor telepon tidak cocok dengan undangan."}
		}
		if locked.OTPSendCount >= recipientOTPSendLimit {
			throttled = true
			retryAfter = int(recipientSigningLinkTTL.Seconds())
			return nil
		}
		if locked.OTPRequestedAt != nil && now.Sub(*locked.OTPRequestedAt) < recipientOTPResendDelay {
			throttled = true
			retryAfter = int((recipientOTPResendDelay - now.Sub(*locked.OTPRequestedAt)).Seconds()) + 1
			return nil
		}
		nextSendCount = locked.OTPSendCount + 1
		result := dbTx.Model(&recipientSigningSession{}).
			Where("id = ? AND is_active", locked.ID).
			Updates(map[string]interface{}{
				"otp_hash":          otpHash,
				"otp_requested_at":  now,
				"otp_expires_at":    now.Add(recipientOTPExpiry),
				"otp_verified_at":   nil,
				"otp_attempt_count": 0,
				"otp_send_count":    nextSendCount,
			})
		stateErr = result.Error
		return result.Error
	})
	if err != nil {
		h.writeWorkflowError(c, err)
		return
	}
	if throttled {
		if retryAfter < 1 {
			retryAfter = 1
		}
		c.Header("Retry-After", fmt.Sprint(retryAfter))
		c.JSON(http.StatusTooManyRequests, gin.H{"success": false, "message": "Permintaan OTP terlalu sering. Coba lagi nanti."})
		return
	}
	if stateErr != nil {
		_ = c.Error(stateErr)
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Permintaan OTP belum dapat diproses."})
		return
	}
	if err := h.delivery.SendOTP(c.Request.Context(), phone, code, session.ID.String()+":"+fmt.Sprint(nextSendCount)); err != nil {
		if clearErr := h.db.Model(&recipientSigningSession{}).
			Where("id = ? AND otp_hash = ?", session.ID, otpHash).
			Updates(map[string]interface{}{"otp_hash": nil, "otp_expires_at": nil}).Error; clearErr != nil {
			_ = c.Error(clearErr)
		}
		_ = c.Error(err)
		c.JSON(http.StatusServiceUnavailable, gin.H{"success": false, "message": "Pengiriman OTP gagal. Coba lagi setelah jeda pengiriman."})
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"message": "Jika nomor sesuai dengan undangan, kode OTP akan dikirim.",
	})
}

func (h *RecipientSigningHandler) VerifyOTP(c *gin.Context) {
	if err := h.ready(); err != nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"success": false, "message": err.Error()})
		return
	}
	var request struct {
		Phone string `json:"phone" binding:"required"`
		Code  string `json:"code" binding:"required"`
	}
	if err := c.ShouldBindJSON(&request); err != nil || len(request.Code) != 6 || !onlyDigits(request.Code) {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Masukkan nomor telepon dan kode OTP 6 digit."})
		return
	}
	phone, err := recipientsigning.NormalizePhone(request.Phone)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Nomor telepon tidak valid."})
		return
	}
	session, status := h.loadSession(c, false)
	if status != 0 {
		h.writeSessionError(c, status)
		return
	}
	phoneHash, _ := recipientsigning.PhoneHash(h.options.Secret, phone)
	providedHash, _ := recipientsigning.OTPHash(h.options.Secret, session.ID.String(), request.Code)
	now := time.Now().UTC()
	var responseStatus int
	var responseMessage string
	err = h.db.Transaction(func(dbTx *gorm.DB) error {
		var locked recipientSigningSession
		if err := dbTx.Clauses(clause.Locking{Strength: "UPDATE"}).
			Where("id = ?", session.ID).First(&locked).Error; err != nil {
			return err
		}
		if !sessionIsActive(&locked, now) {
			return recipientSigningError{status: http.StatusGone, message: "Tautan tanda tangan sudah tidak berlaku."}
		}
		if locked.OTPAttemptCount >= recipientOTPAttemptLimit {
			return recipientSigningError{status: http.StatusTooManyRequests, message: "Batas percobaan OTP tercapai."}
		}
		if locked.OTPHash == nil || locked.OTPExpiresAt == nil || now.After(*locked.OTPExpiresAt) {
			return recipientSigningError{status: http.StatusGone, message: "Kode OTP sudah kedaluwarsa. Minta kode baru."}
		}
		if !constantTimeStringEqual(phoneHash, locked.RecipientPhoneHash) ||
			subtle.ConstantTimeCompare([]byte(*locked.OTPHash), []byte(providedHash)) != 1 {
			nextAttempt := locked.OTPAttemptCount + 1
			updates := map[string]interface{}{"otp_attempt_count": nextAttempt}
			if nextAttempt >= recipientOTPAttemptLimit {
				updates["otp_hash"] = nil
			}
			if err := dbTx.Model(&recipientSigningSession{}).Where("id = ?", locked.ID).Updates(updates).Error; err != nil {
				return err
			}
			responseStatus = http.StatusBadRequest
			responseMessage = "Nomor telepon atau kode OTP tidak sesuai."
			return nil
		}
		if _, err := h.workflowTargetForSession(&locked); err != nil {
			return err
		}
		return dbTx.Model(&recipientSigningSession{}).
			Where("id = ? AND is_active", locked.ID).
			Updates(map[string]interface{}{
				"otp_verified_at": now,
				"otp_hash":        nil,
			}).Error
	})
	if err != nil {
		h.writeWorkflowError(c, err)
		return
	}
	if responseStatus != 0 {
		c.JSON(responseStatus, gin.H{"success": false, "message": responseMessage})
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "message": "Nomor telepon berhasil diverifikasi."})
}

func (h *RecipientSigningHandler) Profiles(c *gin.Context) {
	if err := h.ready(); err != nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"success": false, "message": err.Error()})
		return
	}
	var request struct {
		Phone         string `json:"phone" binding:"required"`
		WorkplaceType string `json:"workplace_type" binding:"required"`
		WorkplaceID   string `json:"workplace_id" binding:"required"`
	}
	if err := c.ShouldBindJSON(&request); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Nomor telepon wajib diisi."})
		return
	}
	phone, err := recipientsigning.NormalizePhone(request.Phone)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Nomor telepon tidak valid."})
		return
	}
	session, status := h.loadVerifiedSession(c, phone)
	if status != 0 {
		h.writeSessionError(c, status)
		return
	}
	workplaceID, parseErr := uuid.Parse(request.WorkplaceID)
	options, optionErr := h.workplaceOptionsForSession(session)
	if optionErr != nil {
		h.writeWorkflowError(c, optionErr)
		return
	}
	selectedWorkplace, allowed := findWorkplaceOption(options, request.WorkplaceType, workplaceID)
	if parseErr != nil || !allowed {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Tempat kerja harus dipilih dari tujuan transaksi."})
		return
	}
	request.WorkplaceType = selectedWorkplace.Type
	var profiles []recipientProfileOption
	query := `
		SELECT recipient.id,
		       recipient.full_name,
		       COALESCE(workplace.role_title, '') AS role_title,
		       COALESCE(workplace.id::text, '') AS recipient_workplace_id
		FROM public.recipients AS recipient
		LEFT JOIN public.recipient_workplaces AS workplace
		  ON workplace.recipient_id = recipient.id
		 AND workplace.is_active
		  AND CASE WHEN ? = 'WAREHOUSE_LOCATION'
		           THEN workplace.warehouse_location_id = ?::uuid
		          ELSE workplace.operational_unit_id = ?::uuid END
		WHERE recipient.phone_e164 = ?
		  AND recipient.is_active
		ORDER BY recipient.full_name, recipient.id`
	if err := h.db.Raw(query, request.WorkplaceType, workplaceID, workplaceID, phone).Scan(&profiles).Error; err != nil {
		_ = c.Error(err)
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Data penerima belum dapat dimuat."})
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "profiles": profiles})
}

func (h *RecipientSigningHandler) Confirm(c *gin.Context) {
	if err := h.ready(); err != nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"success": false, "message": err.Error()})
		return
	}
	var request struct {
		Phone           string `json:"phone" binding:"required"`
		RecipientID     string `json:"recipient_id"`
		FullName        string `json:"full_name"`
		RoleTitle       string `json:"role_title" binding:"required"`
		WorkplaceType   string `json:"workplace_type" binding:"required"`
		WorkplaceID     string `json:"workplace_id" binding:"required"`
		ConsentAccepted bool   `json:"consent_accepted"`
	}
	if err := c.ShouldBindJSON(&request); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Lengkapi data penerima dan jabatan."})
		return
	}
	if !request.ConsentAccepted {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Persetujuan penggunaan data wajib diberikan."})
		return
	}
	phone, err := recipientsigning.NormalizePhone(request.Phone)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Nomor telepon tidak valid."})
		return
	}
	session, status := h.loadSessionRecord(c)
	if status != 0 {
		h.writeSessionError(c, status)
		return
	}
	if session.ConsumedAt != nil {
		c.JSON(http.StatusOK, gin.H{"success": true, "message": "Konfirmasi tanda tangan penerima sudah tercatat."})
		return
	}
	if !sessionIsActive(session, time.Now().UTC()) ||
		session.OTPVerifiedAt == nil || session.OTPExpiresAt == nil ||
		time.Now().UTC().After(*session.OTPExpiresAt) {
		c.JSON(http.StatusForbidden, gin.H{"success": false, "message": "Verifikasi OTP diperlukan atau sudah kedaluwarsa."})
		return
	}
	roleTitle := strings.TrimSpace(request.RoleTitle)
	fullName := strings.TrimSpace(request.FullName)
	if len([]rune(roleTitle)) > 150 || len([]rune(fullName)) > 150 {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Nama dan jabatan maksimal 150 karakter."})
		return
	}
	if roleTitle == "" {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Jabatan penerima wajib diisi."})
		return
	}
	if request.RecipientID == "" && fullName == "" {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Nama lengkap penerima wajib diisi."})
		return
	}
	target, err := h.workflowTargetForSession(session)
	if err != nil {
		h.writeWorkflowError(c, err)
		return
	}
	workplaces, err := h.workplaceOptionsForSession(session)
	if err != nil {
		h.writeWorkflowError(c, err)
		return
	}
	workplaceID, err := uuid.Parse(request.WorkplaceID)
	selectedWorkplace, allowed := findWorkplaceOption(workplaces, request.WorkplaceType, workplaceID)
	if err != nil || !allowed {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Tempat kerja harus dipilih dari tujuan transaksi."})
		return
	}
	request.WorkplaceType = selectedWorkplace.Type
	phoneHash, _ := recipientsigning.PhoneHash(h.options.Secret, phone)
	if !constantTimeStringEqual(phoneHash, session.RecipientPhoneHash) {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Nomor telepon tidak cocok dengan undangan."})
		return
	}

	signatureID := uuid.New()
	reference := storage.SignatureReference(session.TransactionID.String(), "external-recipient-"+signatureID.String()+".png")
	absolutePath := storage.LocalPath(reference)
	var fileCreated bool
	var responseStatus int
	var responseMessage string
	err = h.db.Transaction(func(dbTx *gorm.DB) error {
		var lockedSession recipientSigningSession
		var tx model.Transaction
		if err := dbTx.Clauses(clause.Locking{Strength: "UPDATE"}).
			First(&tx, "id = ?", session.TransactionID).Error; err != nil {
			return err
		}
		if err := dbTx.Clauses(clause.Locking{Strength: "UPDATE"}).
			Where("id = ?", session.ID).First(&lockedSession).Error; err != nil {
			return err
		}
		if lockedSession.ConsumedAt != nil {
			var existing struct {
				ID uuid.UUID `gorm:"column:id"`
			}
			err := dbTx.Table("transaction_recipient_signatures").
				Select("id").Where("session_id = ?", lockedSession.ID).First(&existing).Error
			if err == nil {
				responseStatus = http.StatusOK
				responseMessage = "Konfirmasi tanda tangan penerima sudah tercatat."
				return nil
			}
			return err
		}
		now := time.Now().UTC()
		if !sessionIsActive(&lockedSession, now) || lockedSession.OTPVerifiedAt == nil ||
			lockedSession.OTPExpiresAt == nil || now.After(*lockedSession.OTPExpiresAt) {
			return recipientSigningError{status: http.StatusGone, message: "Tautan atau verifikasi OTP sudah tidak berlaku."}
		}
		if !constantTimeStringEqual(phoneHash, lockedSession.RecipientPhoneHash) {
			return recipientSigningError{status: http.StatusBadRequest, message: "Nomor telepon tidak cocok dengan undangan."}
		}
		targetNow, err := h.workflowTarget(&tx)
		if err != nil {
			return err
		}
		workplacesNow, err := h.workplaceOptions(&tx)
		if err != nil {
			return err
		}
		selectedWorkplace, found := findWorkplaceOption(workplacesNow, request.WorkplaceType, workplaceID)
		if targetNow.ID != target.ID || targetNow.Type != target.Type ||
			!found {
			return recipientSigningError{status: http.StatusConflict, message: "Tujuan transaksi berubah. Minta tautan tanda tangan baru."}
		}
		if err := validateRecipientWorkflow(&tx); err != nil {
			return err
		}
		if lockedSession.WorkflowStage == "tug4_recipient" {
			var alreadySigned bool
			if err := dbTx.Raw(`
				SELECT EXISTS (
					SELECT 1 FROM public.transaction_audit_events
					WHERE transaction_id = ? AND event_type = 'SIGNED' AND reason = 'tug4_recipient'
				)`, tx.ID).Scan(&alreadySigned).Error; err != nil {
				return err
			}
			if alreadySigned {
				return recipientSigningError{status: http.StatusConflict, message: "Tanda tangan penerima TUG-4 sudah tercatat."}
			}
		}

		var recipientID uuid.UUID
		if request.RecipientID != "" {
			recipientID, err = uuid.Parse(request.RecipientID)
			if err != nil {
				return recipientSigningError{status: http.StatusBadRequest, message: "Profil penerima tidak valid."}
			}
			var recipient struct {
				ID uuid.UUID `gorm:"column:id"`
			}
			err = dbTx.Table("recipients").Select("id").
				Where("id = ? AND phone_e164 = ? AND is_active", recipientID, phone).
				First(&recipient).Error
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return recipientSigningError{status: http.StatusBadRequest, message: "Profil penerima tidak ditemukan untuk nomor terverifikasi."}
			}
			if err != nil {
				return err
			}
			recipientID = recipient.ID
			var profile struct {
				FullName string `gorm:"column:full_name"`
			}
			if err := dbTx.Table("recipients").Select("full_name").Where("id = ?", recipientID).First(&profile).Error; err != nil {
				return err
			}
			fullName = strings.TrimSpace(profile.FullName)
		} else {
			var duplicate struct {
				ID uuid.UUID `gorm:"column:id"`
			}
			err := dbTx.Table("recipients").Select("id").
				Where("phone_e164 = ? AND lower(full_name) = lower(?) AND is_active", phone, fullName).
				First(&duplicate).Error
			if err == nil {
				return recipientSigningError{status: http.StatusConflict, message: "Profil penerima sudah terdaftar. Pilih profil yang tersedia."}
			}
			if !errors.Is(err, gorm.ErrRecordNotFound) {
				return err
			}
			recipientID = uuid.New()
			if err := dbTx.Table("recipients").Create(map[string]interface{}{
				"id": recipientID, "full_name": fullName, "phone_e164": phone,
				"is_active": true, "created_at": now, "updated_at": now,
			}).Error; err != nil {
				return err
			}
		}

		var workplace struct {
			ID        uuid.UUID `gorm:"column:id"`
			RoleTitle string    `gorm:"column:role_title"`
		}
		workplaceFilter := map[string]interface{}{
			"recipient_id": recipientID,
			"is_active":    true,
		}
		if targetNow.Type == "WAREHOUSE" {
			workplaceFilter["warehouse_location_id"] = workplaceID
		} else {
			workplaceFilter["operational_unit_id"] = workplaceID
		}
		err = dbTx.Table("recipient_workplaces").
			Where(workplaceFilter).Clauses(clause.Locking{Strength: "UPDATE"}).
			First(&workplace).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			workplace.ID = uuid.New()
			values := map[string]interface{}{
				"id": workplace.ID, "recipient_id": recipientID, "role_title": roleTitle,
				"is_active": true, "created_at": now,
			}
			if targetNow.Type == "WAREHOUSE" {
				values["warehouse_location_id"] = workplaceID
			} else {
				values["operational_unit_id"] = workplaceID
			}
			if err := dbTx.Table("recipient_workplaces").Create(values).Error; err != nil {
				return err
			}
		} else if err != nil {
			return err
		} else {
			if err := dbTx.Table("recipient_workplaces").
				Where("id = ?", workplace.ID).
				Update("role_title", roleTitle).Error; err != nil {
				return err
			}
		}

		if err := writeRecipientSignaturePlaceholder(absolutePath); err != nil {
			return err
		}
		reference, err = storage.UploadFile(c.Request.Context(), reference, absolutePath, "image/png")
		if err != nil {
			_ = os.Remove(absolutePath)
			return fmt.Errorf("upload external recipient signature to file storage: %w", err)
		}
		fileCreated = true
		signedAt := time.Now().UTC()
		signatureValues := map[string]interface{}{
			"id": signatureID, "transaction_id": tx.ID, "session_id": lockedSession.ID,
			"recipient_id": recipientID, "recipient_workplace_id": workplace.ID,
			"signature_reference": reference, "signer_name_snapshot": fullName,
			"signer_role_title_snapshot": roleTitle, "workplace_name_snapshot": selectedWorkplace.Label,
			"workplace_type":      request.WorkplaceType,
			"phone_e164_snapshot": phone, "consent_text_snapshot": h.options.ConsentText,
			"signed_at": signedAt, "created_at": signedAt,
		}
		if request.WorkplaceType == "WAREHOUSE_LOCATION" {
			signatureValues["warehouse_location_id"] = workplaceID
		} else {
			signatureValues["operational_unit_id"] = workplaceID
		}
		if err := dbTx.Table("transaction_recipient_signatures").Create(signatureValues).Error; err != nil {
			return err
		}
		if isTUG34VersionTwo(&tx) && lockedSession.WorkflowStage == "tug4_recipient" {
			newJSON, _ := json.Marshal(map[string]interface{}{
				"actor_type":          "external_recipient",
				"recipient_id":        recipientID,
				"signer_name":         fullName,
				"role_title":          roleTitle,
				"workplace_name":      targetNow.Label,
				"signature_reference": reference,
				"workflow_stage":      "tug4_recipient",
				"status":              tx.Status,
			})
			reason := "tug4_recipient"
			audit := model.TransactionAuditEvent{
				ID: uuid.New(), TransactionID: tx.ID, EventType: "SIGNED",
				Reason: &reason, PreviousValues: stringPointer("{}"),
				NewValues: stringPointer(string(newJSON)), CreatedAt: signedAt,
			}
			if err := dbTx.Create(&audit).Error; err != nil {
				return err
			}
			if err := dbTx.Model(&recipientSigningSession{}).Where("id = ?", lockedSession.ID).
				Updates(map[string]interface{}{
					"consumed_at": signedAt, "is_active": false,
					"token_ciphertext": []byte{}, "otp_hash": nil,
					"otp_expires_at": nil,
				}).Error; err != nil {
				return err
			}
			responseStatus = http.StatusOK
			responseMessage = "Tanda tangan penerima TUG-4 berhasil dicatat."
			return nil
		}
		if lockedSession.WorkflowStage != "recipient" {
			return recipientSigningError{status: http.StatusConflict, message: "Tahap tanda tangan pada tautan sudah berubah."}
		}
		stageColumn := "tug8_workflow_stage"
		if isTUG9VersionTwo(&tx) || isTUG34VersionTwo(&tx) {
			stageColumn = "tug9_workflow_stage"
		}
		updates := map[string]interface{}{
			"sig_recipient_url":        reference,
			stageColumn:                "approval",
			"updated_at":               signedAt,
			"correction_stage":         nil,
			"correction_resume_status": nil,
		}
		if tx.Status == "NEEDS_CORRECTION" {
			updates["correction_stage"] = "approval"
			updates["correction_resume_status"] = "DRAFT"
		}
		update := dbTx.Model(&model.Transaction{}).
			Where("id = ? AND sig_recipient_url IS NULL", tx.ID).
			Updates(updates)
		if update.Error != nil {
			return update.Error
		}
		if update.RowsAffected != 1 {
			return recipientSigningError{status: http.StatusConflict, message: "Tahap penerima sudah berubah. Muat ulang dokumen."}
		}
		previousJSON, _ := json.Marshal(map[string]interface{}{
			"workflow_stage": "recipient", "status": tx.Status,
		})
		newJSON, _ := json.Marshal(map[string]interface{}{
			"actor_type": "external_recipient", "recipient_id": recipientID,
			"signer_name": fullName, "role_title": roleTitle,
			"workplace_name": targetNow.Label, "signature_reference": reference,
			"workflow_stage": "approval", "status": tx.Status,
		})
		previous, next := string(previousJSON), string(newJSON)
		audit := model.TransactionAuditEvent{
			ID: uuid.New(), TransactionID: tx.ID, EventType: "SIGNED",
			Reason: stringPointer("recipient"), PreviousValues: &previous, NewValues: &next,
			CreatedAt: signedAt,
		}
		if err := dbTx.Create(&audit).Error; err != nil {
			return err
		}
		if err := dbTx.Model(&recipientSigningSession{}).Where("id = ?", lockedSession.ID).
			Updates(map[string]interface{}{
				"consumed_at": signedAt, "is_active": false,
				"token_ciphertext": []byte{}, "otp_hash": nil,
				"otp_expires_at": nil,
			}).Error; err != nil {
			return err
		}
		responseStatus = http.StatusOK
		responseMessage = "Tanda tangan penerima berhasil dicatat."
		return nil
	})
	if err != nil {
		if fileCreated {
			_ = os.Remove(absolutePath)
			if deleteErr := storage.DeleteReference(context.Background(), reference); deleteErr != nil {
				_ = c.Error(deleteErr)
			}
		}
		h.writeWorkflowError(c, err)
		return
	}
	if fileCreated && storage.CloudStorageEnabled() {
		_ = os.Remove(absolutePath)
	}
	invalidateAfterWrite()
	if session.WorkflowStage == "tug4_recipient" && h.transactions != nil {
		complete, err := h.transactions.tug34SecondarySignaturesComplete(session.TransactionID)
		if err != nil {
			_ = c.Error(err)
			c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Tanda tangan tercatat, tetapi progres TUG-4 belum dapat dibaca."})
			return
		}
		if complete {
			responseMessage = "Tanda tangan TUG-4 lengkap. Manager dapat menerbitkan PDF TUG-4."
		}
	}
	c.JSON(responseStatus, gin.H{"success": true, "message": responseMessage})
}

func (h *RecipientSigningHandler) authorizedToCreateLink(c *gin.Context, txID uuid.UUID) (bool, error) {
	if h.transactions == nil || h.db == nil {
		return false, nil
	}
	var tx model.Transaction
	if err := h.db.First(&tx, "id = ?", txID).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return false, nil
		}
		return false, err
	}
	if validateRecipientWorkflow(&tx) != nil {
		return false, nil
	}
	return h.transactions.canIssueRecipientSigningLink(c, &tx), nil
}

func validateRecipientWorkflow(tx *model.Transaction) error {
	if tx == nil || (!isTUG8VersionTwo(tx) && !isTUG9VersionTwo(tx) && !isTUG34VersionTwo(tx)) {
		return recipientSigningError{status: http.StatusConflict, message: "Tautan penerima hanya tersedia untuk alur TUG-3/4/TUG-8/TUG-9 versi 2."}
	}
	if isTUG34VersionTwo(tx) {
		return recipientSigningError{status: http.StatusConflict, message: "TUG-3/4 tidak menggunakan tanda tangan penerima maupun tautan eksternal."}
	}
	stage := tx.Tug8WorkflowStage
	if isTUG9VersionTwo(tx) {
		stage = tx.Tug9WorkflowStage
	}
	if (tx.Status != "DRAFT" && tx.Status != "NEEDS_CORRECTION") ||
		stage == nil || *stage != "recipient" || tx.SigRecipientURL != nil {
		return recipientSigningError{status: http.StatusConflict, message: "Tahap penerima belum aktif atau sudah ditandatangani."}
	}
	if tx.Status == "NEEDS_CORRECTION" &&
		(tx.CorrectionStage == nil || *tx.CorrectionStage != "recipient") {
		return recipientSigningError{status: http.StatusConflict, message: "Tahap koreksi tidak sesuai dengan penerima."}
	}
	return nil
}

func recipientWorkflowStage(tx *model.Transaction) string {
	return "recipient"
}

func (h *RecipientSigningHandler) workflowTarget(tx *model.Transaction) (*recipientSigningTarget, error) {
	if err := validateRecipientWorkflow(tx); err != nil {
		return nil, err
	}
	var target recipientSigningTarget
	if isTUG8VersionTwo(tx) || isTUG34VersionTwo(tx) {
		if tx.TargetWarehouseID == nil {
			return nil, recipientSigningError{status: http.StatusConflict, message: "Gudang tujuan transaksi belum ditentukan."}
		}
		target.Type = "WAREHOUSE"
		target.ID = tx.TargetWarehouseID.String()
		if err := h.db.Raw("SELECT name FROM public.warehouses WHERE id = ? AND is_active", tx.TargetWarehouseID).
			Scan(&target.Label).Error; err != nil {
			return nil, err
		}
	} else {
		if tx.TargetUnitID == nil {
			return nil, recipientSigningError{status: http.StatusConflict, message: "Unit tujuan transaksi belum ditentukan."}
		}
		target.Type = "OPERATIONAL_UNIT"
		target.ID = tx.TargetUnitID.String()
		if err := h.db.Raw("SELECT unit_name FROM public.operational_units WHERE id = ? AND is_active", tx.TargetUnitID).
			Scan(&target.Label).Error; err != nil {
			return nil, err
		}
	}
	if strings.TrimSpace(target.Label) == "" {
		return nil, recipientSigningError{status: http.StatusConflict, message: "Data tempat kerja tujuan tidak aktif atau tidak ditemukan."}
	}
	return &target, nil
}

func (h *RecipientSigningHandler) workflowTargetForSession(session *recipientSigningSession) (*recipientSigningTarget, error) {
	var tx model.Transaction
	if err := h.db.First(&tx, "id = ?", session.TransactionID).Error; err != nil {
		return nil, err
	}
	return h.workflowTarget(&tx)
}

func (h *RecipientSigningHandler) workplaceOptions(tx *model.Transaction) ([]recipientWorkplaceOption, error) {
	target, err := h.workflowTarget(tx)
	if err != nil {
		return nil, err
	}
	if target.Type == "OPERATIONAL_UNIT" {
		return []recipientWorkplaceOption{{
			Type: target.Type, ID: target.ID, Label: target.Label,
		}}, nil
	}
	type warehouseLocation struct {
		ID           uuid.UUID `gorm:"column:id"`
		Latitude     float64   `gorm:"column:latitude"`
		Longitude    float64   `gorm:"column:longitude"`
		AddressNotes *string   `gorm:"column:address_notes"`
	}
	var locations []warehouseLocation
	if err := h.db.Raw(`
		SELECT id, latitude, longitude, address_notes
		FROM public.warehouse_locations
		WHERE warehouse_id = ?
		ORDER BY created_at, id`, tx.TargetWarehouseID).Scan(&locations).Error; err != nil {
		return nil, err
	}
	options := make([]recipientWorkplaceOption, 0, len(locations))
	for index, location := range locations {
		label := ""
		if location.AddressNotes != nil {
			label = strings.TrimSpace(*location.AddressNotes)
		}
		if label == "" {
			label = fmt.Sprintf("Lokasi gudang tujuan %d (%.5f, %.5f)", index+1, location.Latitude, location.Longitude)
		}
		options = append(options, recipientWorkplaceOption{
			Type: "WAREHOUSE_LOCATION", ID: location.ID.String(), Label: label,
		})
	}
	return options, nil
}

func (h *RecipientSigningHandler) workplaceOptionsForSession(session *recipientSigningSession) ([]recipientWorkplaceOption, error) {
	var tx model.Transaction
	if err := h.db.First(&tx, "id = ?", session.TransactionID).Error; err != nil {
		return nil, err
	}
	return h.workplaceOptions(&tx)
}

func workplaceOptionAllowed(options []recipientWorkplaceOption, workplaceType string, workplaceID uuid.UUID) bool {
	_, allowed := findWorkplaceOption(options, workplaceType, workplaceID)
	return allowed
}

func findWorkplaceOption(options []recipientWorkplaceOption, workplaceType string, workplaceID uuid.UUID) (recipientWorkplaceOption, bool) {
	if workplaceID == uuid.Nil {
		return recipientWorkplaceOption{}, false
	}
	for _, option := range options {
		if strings.EqualFold(option.Type, workplaceType) &&
			strings.EqualFold(option.ID, workplaceID.String()) {
			return option, true
		}
	}
	return recipientWorkplaceOption{}, false
}

func (h *RecipientSigningHandler) ready() error {
	if h.configError != nil {
		return fmt.Errorf("konfigurasi pengiriman OTP belum valid")
	}
	if len(h.options.Secret) < recipientsigning.MinimumSecretSize {
		return fmt.Errorf("RECIPIENT_SIGNING_SECRET belum disetel dengan minimal 32 byte")
	}
	if _, err := recipientsigning.SigningURL(h.options.BaseURL, "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"); err != nil {
		return fmt.Errorf("PUBLIC_RECIPIENT_SIGNING_BASE_URL belum disetel dengan benar")
	}
	if h.delivery == nil {
		return fmt.Errorf("RECIPIENT_OTP_WEBHOOK_URL belum dikonfigurasi")
	}
	if strings.TrimSpace(h.options.ConsentText) == "" {
		return fmt.Errorf("RECIPIENT_SIGNING_CONSENT_TEXT belum disetujui dan dikonfigurasi")
	}
	return nil
}

func (h *RecipientSigningHandler) loadSession(c *gin.Context, requireVerified bool) (*recipientSigningSession, int) {
	session, status := h.loadSessionRecord(c)
	if status != 0 {
		return nil, status
	}
	now := time.Now().UTC()
	if !sessionIsActive(session, now) {
		return nil, http.StatusGone
	}
	if requireVerified && (session.OTPVerifiedAt == nil || session.OTPExpiresAt == nil || now.After(*session.OTPExpiresAt)) {
		return nil, http.StatusForbidden
	}
	return session, 0
}

func (h *RecipientSigningHandler) loadSessionRecord(c *gin.Context) (*recipientSigningSession, int) {
	token := strings.TrimSpace(c.GetHeader("X-Recipient-Token"))
	if !recipientsigning.ValidToken(token) {
		return nil, http.StatusNotFound
	}
	var session recipientSigningSession
	err := h.db.Where("token_hash = ?", documentverification.HashToken(token)).First(&session).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, http.StatusNotFound
	}
	if err != nil {
		_ = c.Error(err)
		return nil, http.StatusInternalServerError
	}
	return &session, 0
}

func (h *RecipientSigningHandler) loadVerifiedSession(c *gin.Context, phone string) (*recipientSigningSession, int) {
	session, status := h.loadSession(c, true)
	if status != 0 {
		return nil, status
	}
	phoneHash, err := recipientsigning.PhoneHash(h.options.Secret, phone)
	if err != nil || !constantTimeStringEqual(phoneHash, session.RecipientPhoneHash) {
		return nil, http.StatusForbidden
	}
	return session, 0
}

func sessionIsActive(session *recipientSigningSession, now time.Time) bool {
	return session != nil && session.IsActive && session.ConsumedAt == nil &&
		session.RevokedAt == nil && now.Before(session.ExpiresAt)
}

func (h *RecipientSigningHandler) writeSessionError(c *gin.Context, status int) {
	message := "Tautan tanda tangan tidak valid."
	switch status {
	case http.StatusGone:
		message = "Tautan tanda tangan sudah tidak berlaku."
	case http.StatusForbidden:
		message = "Verifikasi OTP diperlukan atau sudah kedaluwarsa."
	case http.StatusInternalServerError:
		message = "Data tanda tangan belum dapat dimuat."
	}
	c.JSON(status, gin.H{"success": false, "message": message})
}

func (h *RecipientSigningHandler) writeWorkflowError(c *gin.Context, err error) {
	var signingErr recipientSigningError
	if errors.As(err, &signingErr) {
		c.JSON(signingErr.status, gin.H{"success": false, "message": signingErr.message})
		return
	}
	if errors.Is(err, gorm.ErrRecordNotFound) {
		c.JSON(http.StatusNotFound, gin.H{"success": false, "message": "Transaksi atau tautan tanda tangan tidak ditemukan."})
		return
	}
	_ = c.Error(err)
	c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Proses tanda tangan belum dapat diselesaikan."})
}

func (h *RecipientSigningHandler) setSecurityHeaders(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	c.Header("Referrer-Policy", "no-referrer")
	c.Header("X-Content-Type-Options", "nosniff")
	c.Header("X-Frame-Options", "DENY")
	c.Header("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
}

func writeRecipientSignaturePlaceholder(path string) error {
	if path == "" {
		return fmt.Errorf("signature reference is invalid")
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return fmt.Errorf("prepare external recipient signature storage: %w", err)
	}
	var data bytes.Buffer
	if err := png.Encode(&data, image.NewNRGBA(image.Rect(0, 0, 1, 1))); err != nil {
		return fmt.Errorf("encode external recipient signature confirmation: %w", err)
	}
	if err := os.WriteFile(path, data.Bytes(), 0o600); err != nil {
		return fmt.Errorf("write external recipient signature confirmation: %w", err)
	}
	return nil
}

func constantTimeStringEqual(left, right string) bool {
	return len(left) == len(right) && subtle.ConstantTimeCompare([]byte(left), []byte(right)) == 1
}

func onlyDigits(value string) bool {
	for _, char := range value {
		if char < '0' || char > '9' {
			return false
		}
	}
	return true
}

func stringPointer(value string) *string { return &value }
