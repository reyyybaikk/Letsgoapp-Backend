package handler

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	firebase "firebase.google.com/go/v4"
	"firebase.google.com/go/v4/messaging"
	"letsgo-backend-go/internal/config"
	"letsgo-backend-go/internal/model"
	"letsgo-backend-go/pkg/pdf"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"google.golang.org/api/option"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type notificationPushSender interface {
	Send(context.Context, *messaging.Message) (string, error)
}

const (
	tug5RequestNotificationStage = "new_request"
	tug5RequestNotificationType  = "tug5_new_request"
)

type NotificationHandler struct {
	db     *gorm.DB
	sender notificationPushSender
}

type notificationTask struct {
	stage        string
	roleKey      string
	positionType string
	warehouseID  *uuid.UUID
	signerName   string
}

type notificationRecipient struct {
	ID uuid.UUID `gorm:"column:id"`
}

type notificationOutbox struct {
	ID             uuid.UUID `gorm:"column:id"`
	UserID         uuid.UUID `gorm:"column:user_id"`
	NotificationID uuid.UUID `gorm:"column:notification_id"`
	Title          string    `gorm:"column:title"`
	Body           string    `gorm:"column:body"`
	TransactionID  uuid.UUID `gorm:"column:transaction_id"`
	Stage          string    `gorm:"column:stage"`
	Attempts       int       `gorm:"column:attempts"`
}

func NewNotificationHandler(db *gorm.DB, cfg *config.Config) *NotificationHandler {
	handler := &NotificationHandler{db: db}
	if cfg == nil {
		slog.Warn("push notifications disabled: Firebase configuration is unavailable")
		return handler
	}
	if strings.TrimSpace(cfg.FirebaseProjectID) == "" &&
		strings.TrimSpace(cfg.FirebaseCredentialsJSON) == "" &&
		strings.TrimSpace(cfg.FirebaseCredentialsFile) == "" &&
		strings.TrimSpace(os.Getenv("GOOGLE_APPLICATION_CREDENTIALS")) == "" {
		slog.Warn("push notifications disabled: configure FIREBASE_PROJECT_ID and Firebase application credentials")
		return handler
	}

	var options []option.ClientOption
	if credentialsJSON := strings.TrimSpace(cfg.FirebaseCredentialsJSON); credentialsJSON != "" {
		options = append(options, option.WithCredentialsJSON([]byte(credentialsJSON)))
	} else if strings.TrimSpace(cfg.FirebaseCredentialsFile) != "" {
		options = append(options, option.WithCredentialsFile(cfg.FirebaseCredentialsFile))
	}
	firebaseConfig := &firebase.Config{}
	if projectID := strings.TrimSpace(cfg.FirebaseProjectID); projectID != "" {
		firebaseConfig.ProjectID = projectID
	}
	app, err := firebase.NewApp(context.Background(), firebaseConfig, options...)
	if err != nil {
		slog.Error("push notifications disabled: Firebase initialization failed", "error", err)
		return handler
	}
	client, err := app.Messaging(context.Background())
	if err != nil {
		slog.Error("push notifications disabled: Firebase messaging initialization failed", "error", err)
		return handler
	}
	handler.sender = client
	slog.Info("Firebase push notifications enabled")
	return handler
}

func (h *NotificationHandler) RegisterRoutes(protected *gin.RouterGroup) {
	protected.GET("/notifications", h.List)
	protected.POST("/notifications/:id/read", h.MarkRead)
	protected.POST("/notifications/devices", h.RegisterDevice)
	protected.DELETE("/notifications/devices", h.RemoveDevice)
}

func (h *NotificationHandler) List(c *gin.Context) {
	userID := actorID(c)
	if userID == nil {
		c.JSON(http.StatusUnauthorized, gin.H{"success": false, "message": "Identitas akun pada sesi tidak valid."})
		return
	}
	page := parsePositiveInt(c.Query("page"), 1)
	if page > 100000 {
		page = 100000
	}
	limit := parsePositiveInt(c.Query("limit"), 30)
	if limit > 100 {
		limit = 100
	}

	var notifications []map[string]interface{}
	err := h.db.Table("app_notifications").
		Select("id, transaction_id, stage, notification_type, title, body, created_at, read_at, resolved_at").
		Where("user_id = ?", *userID).
		Order("created_at DESC").
		Limit(limit).
		Offset((page - 1) * limit).
		Find(&notifications).Error
	if err != nil {
		_ = c.Error(err)
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Notifikasi belum dapat dimuat."})
		return
	}
	var unreadCount int64
	if err := h.db.Table("app_notifications").
		Where("user_id = ? AND read_at IS NULL", *userID).
		Count(&unreadCount).Error; err != nil {
		_ = c.Error(err)
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Jumlah notifikasi belum dapat dimuat."})
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"success":       true,
		"notifications": notifications,
		"page":          page,
		"limit":         limit,
		"unread_count":  unreadCount,
	})
}

func (h *NotificationHandler) MarkRead(c *gin.Context) {
	userID := actorID(c)
	notificationID, err := uuid.Parse(c.Param("id"))
	if userID == nil {
		c.JSON(http.StatusUnauthorized, gin.H{"success": false, "message": "Identitas akun pada sesi tidak valid."})
		return
	}
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "ID notifikasi tidak valid."})
		return
	}
	result := h.db.Table("app_notifications").
		Where("id = ? AND user_id = ?", notificationID, *userID).
		Update("read_at", gorm.Expr("COALESCE(read_at, now())"))
	if result.Error != nil {
		_ = c.Error(result.Error)
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Notifikasi belum dapat diperbarui."})
		return
	}
	if result.RowsAffected == 0 {
		c.JSON(http.StatusNotFound, gin.H{"success": false, "message": "Notifikasi tidak ditemukan."})
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true})
}

type deviceRegistrationRequest struct {
	Token    string `json:"token" binding:"required"`
	Platform string `json:"platform"`
}

func (h *NotificationHandler) RegisterDevice(c *gin.Context) {
	userID := actorID(c)
	var request deviceRegistrationRequest
	if userID == nil {
		c.JSON(http.StatusUnauthorized, gin.H{"success": false, "message": "Identitas akun pada sesi tidak valid."})
		return
	}
	if err := c.ShouldBindJSON(&request); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Token perangkat wajib diisi."})
		return
	}
	request.Token = strings.TrimSpace(request.Token)
	if len(request.Token) < 20 || len(request.Token) > 4096 {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Token perangkat tidak valid."})
		return
	}
	platform := strings.ToLower(strings.TrimSpace(request.Platform))
	if platform == "" {
		platform = "android"
	}
	if platform != "android" {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Platform perangkat tidak didukung."})
		return
	}
	err := h.db.Exec(`
		INSERT INTO public.notification_devices (token, user_id, platform, last_seen_at, updated_at)
		VALUES (?, ?, ?, now(), now())
		ON CONFLICT (token) DO UPDATE
		SET user_id = EXCLUDED.user_id,
		    platform = EXCLUDED.platform,
		    last_seen_at = now(),
		    updated_at = now()`,
		request.Token, *userID, platform,
	).Error
	if err != nil {
		_ = c.Error(err)
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Perangkat belum dapat didaftarkan untuk notifikasi."})
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true})
}

type deviceRemovalRequest struct {
	Token string `json:"token" binding:"required"`
}

func (h *NotificationHandler) RemoveDevice(c *gin.Context) {
	userID := actorID(c)
	var request deviceRemovalRequest
	if userID == nil {
		c.JSON(http.StatusUnauthorized, gin.H{"success": false, "message": "Identitas akun pada sesi tidak valid."})
		return
	}
	if err := c.ShouldBindJSON(&request); err != nil || strings.TrimSpace(request.Token) == "" {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Token perangkat wajib diisi."})
		return
	}
	if err := h.db.Exec("DELETE FROM public.notification_devices WHERE token = ? AND user_id = ?", strings.TrimSpace(request.Token), *userID).Error; err != nil {
		_ = c.Error(err)
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Perangkat belum dapat dihapus."})
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true})
}

func (h *NotificationHandler) ReconcileTransaction(transactionID uuid.UUID) {
	if h == nil || h.db == nil {
		return
	}
	if err := h.reconcileTransaction(transactionID); err != nil {
		slog.Error("failed to reconcile signer notifications", "transaction_id", transactionID, "error", err)
	}
}

func (h *NotificationHandler) NotifyNewTUG5Request(ctx context.Context, transactionID uuid.UUID) {
	if h == nil || h.db == nil {
		return
	}
	if err := h.queueNewTUG5RequestNotifications(ctx, transactionID); err != nil {
		slog.Error("failed to queue new TUG 5 notifications", "transaction_id", transactionID, "error", err)
	}
}

func (h *NotificationHandler) syncNewTUG5Requests(ctx context.Context) {
	var pending []struct {
		ID uuid.UUID `gorm:"column:id"`
	}
	if err := h.db.WithContext(ctx).Raw(`
		SELECT tx.id
		FROM public.transactions AS tx
		WHERE tx.doc_type::text = 'TUG5_PERMINTAAN'
		  AND NOT EXISTS (
		      SELECT 1
		      FROM public.tug5_notification_dispatches AS dispatch
		      WHERE dispatch.transaction_id = tx.id
		  )
		ORDER BY tx.created_at, tx.id
		LIMIT 100
	`).Scan(&pending).Error; err != nil {
		slog.Error("failed to find new TUG 5 requests for notifications", "error", err)
		return
	}
	for _, transaction := range pending {
		if ctx.Err() != nil {
			return
		}
		if err := h.queueNewTUG5RequestNotifications(ctx, transaction.ID); err != nil {
			slog.Error("failed to queue new TUG 5 notifications",
				"transaction_id", transaction.ID,
				"error", err,
			)
		}
	}
}

func (h *NotificationHandler) queueNewTUG5RequestNotifications(ctx context.Context, transactionID uuid.UUID) error {
	return h.db.WithContext(ctx).Transaction(func(dbTx *gorm.DB) error {
		var transaction model.Transaction
		if err := dbTx.Clauses(clause.Locking{Strength: "UPDATE"}).
			First(&transaction, "id = ?", transactionID).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return nil
			}
			return fmt.Errorf("load new TUG 5 request: %w", err)
		}
		if transaction.DocType != "TUG5_PERMINTAAN" {
			return nil
		}

		var alreadyDispatched bool
		if err := dbTx.Raw(`
			SELECT EXISTS (
				SELECT 1
				FROM public.tug5_notification_dispatches
				WHERE transaction_id = ?
			)
		`, transaction.ID).Scan(&alreadyDispatched).Error; err != nil {
			return fmt.Errorf("check TUG 5 notification dispatch: %w", err)
		}
		if alreadyDispatched {
			return nil
		}

		var unitScope struct {
			WarehouseID *uuid.UUID `gorm:"column:warehouse_id"`
			UnitName    *string    `gorm:"column:unit_name"`
		}
		if err := dbTx.Raw(`
			SELECT
				COALESCE(unit.warehouse_id, request.target_warehouse_id, request.source_warehouse_id) AS warehouse_id,
				unit.unit_name
			FROM public.transactions AS request
			LEFT JOIN public.operational_units AS unit ON unit.id = request.target_unit_id
			WHERE request.id = ?
		`, transaction.ID).Scan(&unitScope).Error; err != nil {
			return fmt.Errorf("resolve TUG 5 unit and warehouse: %w", err)
		}
		if unitScope.WarehouseID == nil {
			return fmt.Errorf("TUG 5 request has no unit warehouse assignment")
		}

		recipients, err := tug5NotificationRecipients(dbTx, *unitScope.WarehouseID)
		if err != nil {
			return err
		}
		docNumber := "Permintaan TUG 5"
		if transaction.DocNumber != nil && strings.TrimSpace(*transaction.DocNumber) != "" {
			docNumber = strings.TrimSpace(*transaction.DocNumber)
		}
		unitName := "unit kerja"
		if unitScope.UnitName != nil && strings.TrimSpace(*unitScope.UnitName) != "" {
			unitName = strings.TrimSpace(*unitScope.UnitName)
		}
		title := "Permintaan barang TUG 5 baru"
		body := fmt.Sprintf("%s dari unit %s telah dibuat.", docNumber, unitName)

		for _, recipient := range recipients {
			var notificationID uuid.UUID
			err := dbTx.Raw(`
				INSERT INTO public.app_notifications (
					user_id, transaction_id, stage, notification_type, title, body
				)
				VALUES (?, ?, ?, ?, ?, ?)
				ON CONFLICT (user_id, transaction_id, stage, notification_type) DO NOTHING
				RETURNING id
			`, recipient.ID, transaction.ID, tug5RequestNotificationStage,
				tug5RequestNotificationType, title, body,
			).Row().Scan(&notificationID)
			if errors.Is(err, sql.ErrNoRows) {
				continue
			}
			if err != nil {
				return fmt.Errorf("create TUG 5 app notification: %w", err)
			}

			dedupeKey := fmt.Sprintf("%s:%s", notificationID, tug5RequestNotificationType)
			if err := dbTx.Exec(`
				INSERT INTO public.notification_outbox (
					user_id, notification_id, dedupe_key, title, body, transaction_id, stage
				)
				VALUES (?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT (dedupe_key) DO NOTHING
			`, recipient.ID, notificationID, dedupeKey, title, body,
				transaction.ID, tug5RequestNotificationStage,
			).Error; err != nil {
				return fmt.Errorf("queue TUG 5 push notification: %w", err)
			}
		}

		if err := dbTx.Exec(`
			INSERT INTO public.tug5_notification_dispatches (transaction_id)
			VALUES (?)
			ON CONFLICT (transaction_id) DO NOTHING
		`, transaction.ID).Error; err != nil {
			return fmt.Errorf("mark TUG 5 notifications dispatched: %w", err)
		}
		return nil
	})
}

func tug5NotificationRecipients(db *gorm.DB, warehouseID uuid.UUID) ([]notificationRecipient, error) {
	query, args := tug5NotificationRecipientQuery(warehouseID)
	var recipients []notificationRecipient
	if err := db.Raw(query, args...).Scan(&recipients).Error; err != nil {
		return nil, fmt.Errorf("resolve TUG 5 notification recipients: %w", err)
	}
	return recipients, nil
}

func tug5NotificationRecipientQuery(warehouseID uuid.UUID) (string, []interface{}) {
	const query = `
		SELECT DISTINCT account.id
		FROM public.users AS account
		JOIN public.roles AS role ON role.id = account.role_id
		WHERE account.is_active
		  AND (
		      (
		          role.role_key = 'pic_gudang'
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
		      )
		      OR (
		          role.role_key = 'pemeriksa'
		          AND (
		              account.primary_warehouse_id = ?
		              OR EXISTS (
		                  SELECT 1 FROM public.warehouse_officers AS officer
		                  WHERE officer.user_id = account.id
		                    AND officer.warehouse_id = ?
		                    AND officer.position_type = 'PEMERIKSA'
		                    AND officer.is_active
		              )
		              OR EXISTS (
		                  SELECT 1 FROM public.global_warehouse_officer_roles AS global_role
		                  WHERE global_role.user_id = account.id
		                    AND global_role.position_type = 'PEMERIKSA'
		                    AND global_role.is_active
		              )
		          )
		      )
		      OR (
		          role.role_key = 'manager'
		          AND (
		              account.primary_warehouse_id = ?
		              OR EXISTS (
		                  SELECT 1 FROM public.warehouse_officers AS officer
		                  WHERE officer.user_id = account.id
		                    AND officer.warehouse_id = ?
		                    AND officer.position_type IN ('MANAGER', 'MANAGER_UNIT')
		                    AND officer.is_active
		              )
		              OR EXISTS (
		                  SELECT 1 FROM public.global_warehouse_officer_roles AS global_role
		                  WHERE global_role.user_id = account.id
		                    AND global_role.position_type IN ('MANAGER', 'MANAGER_UNIT')
		                    AND global_role.is_active
		              )
		          )
		      )
		  )
		ORDER BY account.id
	`
	return query, []interface{}{
		warehouseID, warehouseID,
		warehouseID, warehouseID,
		warehouseID, warehouseID,
	}
}

func (h *NotificationHandler) reconcileTransaction(transactionID uuid.UUID) error {
	var tx model.Transaction
	if err := h.db.First(&tx, "id = ?", transactionID).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil
		}
		return fmt.Errorf("load transaction for notifications: %w", err)
	}
	tasks, err := h.notificationTasks(&tx)
	if err != nil {
		return err
	}

	activeKeys := make(map[string]struct{})
	for _, task := range tasks {
		recipients, err := h.notificationRecipients(&tx, task)
		if err != nil {
			return err
		}
		for _, recipient := range recipients {
			key := recipient.ID.String() + ":" + task.stage
			activeKeys[key] = struct{}{}
			if err := h.activateNotification(&tx, task, recipient.ID); err != nil {
				return err
			}
		}
	}

	var open []struct {
		ID     uuid.UUID `gorm:"column:id"`
		UserID uuid.UUID `gorm:"column:user_id"`
		Stage  string    `gorm:"column:stage"`
	}
	if err := h.db.Table("app_notifications").
		Select("id, user_id, stage").
		Where("transaction_id = ? AND notification_type = 'signature_required' AND resolved_at IS NULL", tx.ID).
		Scan(&open).Error; err != nil {
		return fmt.Errorf("load active signer notifications: %w", err)
	}
	for _, notification := range open {
		if _, exists := activeKeys[notification.UserID.String()+":"+notification.Stage]; exists {
			continue
		}
		if err := h.db.Table("app_notifications").
			Where("id = ?", notification.ID).
			Updates(map[string]interface{}{"resolved_at": gorm.Expr("now()"), "next_reminder_at": nil}).Error; err != nil {
			return fmt.Errorf("resolve stale signer notification: %w", err)
		}
	}
	return nil
}

func (h *NotificationHandler) activateNotification(tx *model.Transaction, task notificationTask, userID uuid.UUID) error {
	title := "Tanda tangan " + displayDocType(tx.DocType) + " diperlukan"
	docNumber := "dokumen"
	if tx.DocNumber != nil && strings.TrimSpace(*tx.DocNumber) != "" {
		docNumber = strings.TrimSpace(*tx.DocNumber)
	}
	body := fmt.Sprintf("%s menunggu tanda tangan pada tahap %s.", docNumber, displaySignatureStage(task.stage))
	return h.db.Transaction(func(dbTx *gorm.DB) error {
		var notificationID uuid.UUID
		var activationCount int
		err := dbTx.Raw(`
			INSERT INTO public.app_notifications (
				user_id, transaction_id, stage, title, body, next_reminder_at
			)
			VALUES (?, ?, ?, ?, ?, ?)
			ON CONFLICT (user_id, transaction_id, stage, notification_type) DO UPDATE
			SET title = EXCLUDED.title,
			    body = EXCLUDED.body,
			    activation_count = public.app_notifications.activation_count + 1,
			    created_at = now(),
			    read_at = NULL,
			    resolved_at = NULL,
			    next_reminder_at = EXCLUDED.next_reminder_at
			WHERE public.app_notifications.resolved_at IS NOT NULL
			RETURNING id, activation_count`,
			userID, tx.ID, task.stage, title, body, firstSignatureReminder(time.Now()),
		).Row().Scan(&notificationID, &activationCount)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("activate signer notification: %w", err)
		}
		dedupeKey := fmt.Sprintf("%s:activation:%d", notificationID, activationCount)
		if err := dbTx.Exec(`
			INSERT INTO public.notification_outbox (
				user_id, notification_id, dedupe_key, title, body, transaction_id, stage
			)
			VALUES (?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT (dedupe_key) DO NOTHING`,
			userID, notificationID, dedupeKey, title, body, tx.ID, task.stage,
		).Error; err != nil {
			return fmt.Errorf("queue initial signer push: %w", err)
		}
		return nil
	})
}

func (h *NotificationHandler) notificationTasks(tx *model.Transaction) ([]notificationTask, error) {
	if tx.DocType == "TUG5_PERMINTAAN" {
		return nil, nil
	}
	if isTUG34VersionTwo(tx) {
		if tx.Status == "DRAFT" || tx.Status == "NEEDS_CORRECTION" {
			stage := workflowStage(tx.Tug9WorkflowStage, tx.CorrectionStage, tx.Status)
			return tasksForStage(tx, stage), nil
		}
		if tx.Status == "APPROVED" &&
			tx.PdfTug3URL != nil && strings.TrimSpace(*tx.PdfTug3URL) != "" &&
			tx.PhotoItemURL != nil && strings.TrimSpace(*tx.PhotoItemURL) != "" &&
			tx.PhotoDeliveryOrderURL != nil && strings.TrimSpace(*tx.PhotoDeliveryOrderURL) != "" {
			return h.nextTUG34CommitteeTask(tx)
		}
		return nil, nil
	}
	if isTUG10VersionTwo(tx) {
		switch tx.Status {
		case "DRAFT":
			if tx.SigInspectorURL == nil {
				return tasksForStage(tx, "inspector"), nil
			}
			if tx.SigWarehouseHeadURL == nil {
				return tasksForStage(tx, "warehouse_head"), nil
			}
		case "VERIFIED":
			if tx.SigApprovalURL == nil {
				return tasksForStage(tx, "approval"), nil
			}
		}
		return nil, nil
	}
	if isTUG8VersionTwo(tx) {
		if tx.Status != "DRAFT" && tx.Status != "NEEDS_CORRECTION" {
			return nil, nil
		}
		return tasksForStage(tx, workflowStage(tx.Tug8WorkflowStage, tx.CorrectionStage, tx.Status)), nil
	}
	if isTUG9VersionTwo(tx) {
		if tx.Status != "DRAFT" && tx.Status != "NEEDS_CORRECTION" {
			return nil, nil
		}
		return tasksForStage(tx, workflowStage(tx.Tug9WorkflowStage, tx.CorrectionStage, tx.Status)), nil
	}

	switch tx.Status {
	case "DRAFT":
		if tx.SigInspectorURL == nil {
			return tasksForStage(tx, "inspector"), nil
		}
		if tx.SigRecipientURL == nil {
			return tasksForStage(tx, "recipient"), nil
		}
		return nil, nil
	case "SUBMITTED":
		if tx.SigVerificationURL == nil {
			return tasksForStage(tx, "verification"), nil
		}
	case "VERIFIED":
		if tx.SigApprovalURL == nil {
			return tasksForStage(tx, "approval"), nil
		}
	case "NEEDS_CORRECTION":
		if tx.CorrectionStage != nil {
			return tasksForStage(tx, *tx.CorrectionStage), nil
		}
	}
	return nil, nil
}

func (h *NotificationHandler) nextTUG34CommitteeTask(tx *model.Transaction) ([]notificationTask, error) {
	if tx.ProjectCategory == nil || tx.TargetWarehouseID == nil {
		return nil, nil
	}
	members, err := tug34CommitteeForProject(strings.ToUpper(strings.TrimSpace(*tx.ProjectCategory)))
	if err != nil {
		return nil, fmt.Errorf("resolve TUG-4 committee: %w", err)
	}
	reused, err := h.reusedTUG34CommitteeSignatures(tx, members)
	if err != nil {
		return nil, err
	}
	signatures, err := loadTUG34SecondarySignatures(h.db, tx.ID)
	if err != nil {
		return nil, err
	}
	for stage, signature := range reused {
		signatures[stage] = signature
	}
	stage := nextTUG34TUG4SigningStage(requiredTUG34TUG4MemberStages(members, reused), signatures)
	if stage == "" {
		return nil, nil
	}
	index := map[string]int{
		"committee_member_1": 1,
		"committee_member_3": 3,
		"committee_member_4": 4,
		"committee_member_5": 5,
	}[stage]
	if index == 0 || index > len(members) {
		return nil, nil
	}
	return []notificationTask{{
		stage: stage, signerName: members[index-1].Name, warehouseID: tx.TargetWarehouseID,
	}}, nil
}

func (h *NotificationHandler) reusedTUG34CommitteeSignatures(
	tx *model.Transaction,
	members []pdf.TUG4CommitteeMember,
) (map[string]tug34SecondarySignature, error) {
	coreSigners := make(map[string]tug34CoreSignerSnapshot)
	for _, stage := range []string{"inspector", "approval"} {
		signer, err := tug34CoreSignerSnapshotFromDB(h.db, tx.ID, stage)
		if err != nil {
			return nil, err
		}
		coreSigners[stage] = signer
	}
	return reusedTUG34CommitteeSignatures(members, coreSigners), nil
}

func workflowStage(stage, correctionStage *string, status string) string {
	if status == "NEEDS_CORRECTION" && correctionStage != nil {
		return strings.TrimSpace(*correctionStage)
	}
	if stage == nil {
		return ""
	}
	return strings.TrimSpace(*stage)
}

func tasksForStage(tx *model.Transaction, stage string) []notificationTask {
	stage = strings.ToLower(strings.TrimSpace(stage))
	if stage == "" || stage == "ready" || stage == "recipient" && (isTUG8VersionTwo(tx) || isTUG9VersionTwo(tx)) {
		return nil
	}
	task := notificationTask{stage: stage}
	switch stage {
	case "warehouse_head":
		task.roleKey, task.positionType = "pic_gudang", "PIC_GUDANG"
		if isTUG34VersionTwo(tx) || isTUG10VersionTwo(tx) {
			task.warehouseID = tx.TargetWarehouseID
			task.signerName = "sofyan.hartopo"
		} else if isTUG8VersionTwo(tx) {
			task.warehouseID = tx.SourceWarehouseID
			task.signerName = "sofyan.hartopo"
		} else {
			task.warehouseID = tx.SourceWarehouseID
		}
	case "inspector", "verification":
		task.roleKey, task.positionType = "pemeriksa", "PEMERIKSA"
		if isTUG8VersionTwo(tx) || isTUG9VersionTwo(tx) {
			task.warehouseID = tx.SourceWarehouseID
		} else if tx.DocType == "TUG3_4_PENERIMAAN" || isTUG10VersionTwo(tx) {
			task.warehouseID = tx.TargetWarehouseID
		} else {
			task.warehouseID = tx.SourceWarehouseID
		}
		if tx.DocType == "TUG10_RETURN" && tx.InspectorName != nil {
			task.signerName = strings.TrimSpace(*tx.InspectorName)
		}
	case "approval":
		task.roleKey, task.positionType = "manager", "MANAGER"
		if isTUG8VersionTwo(tx) || isTUG10VersionTwo(tx) {
			task.warehouseID = tx.TargetWarehouseID
		} else if tx.DocType == "TUG3_4_PENERIMAAN" {
			task.warehouseID = tx.TargetWarehouseID
		} else {
			task.warehouseID = tx.SourceWarehouseID
		}
	case "recipient":
		task.roleKey, task.positionType = "pic_gudang", "PIC_GUDANG"
		task.warehouseID = tx.TargetWarehouseID
		if tx.DocType == "TUG10_RETURN" && tx.RecipientName != nil {
			task.signerName = strings.TrimSpace(*tx.RecipientName)
		}
	case "committee_member_1", "committee_member_3", "committee_member_4", "committee_member_5":
		task.warehouseID = tx.TargetWarehouseID
	default:
		return nil
	}
	return []notificationTask{task}
}

func (h *NotificationHandler) notificationRecipients(tx *model.Transaction, task notificationTask) ([]notificationRecipient, error) {
	var recipients []notificationRecipient
	if task.signerName != "" && strings.HasPrefix(task.stage, "committee_member_") {
		query := `
			SELECT account.id
			FROM public.users AS account
			WHERE account.is_active
			  AND lower(btrim(account.full_name)) = lower(btrim(?))
			`
		args := []interface{}{task.signerName}
		if strings.EqualFold(task.signerName, "Norman") && task.warehouseID != nil {
			query += `
				AND EXISTS (
					SELECT 1
					FROM public.warehouse_officers AS officer
					WHERE officer.user_id = account.id
					  AND officer.warehouse_id = ?
					  AND officer.is_active
				)`
			args = append(args, *task.warehouseID)
		}
		query += " ORDER BY account.id"
		err := h.db.Raw(query, args...).Scan(&recipients).Error
		if err != nil {
			return nil, fmt.Errorf("resolve committee signer accounts: %w", err)
		}
		return recipients, nil
	}
	if task.roleKey == "" || task.warehouseID == nil {
		if task.roleKey == "" || isTUG8VersionTwo(tx) || isTUG34VersionTwo(tx) || isTUG10VersionTwo(tx) {
			return nil, nil
		}
	}
	if !isTUG8VersionTwo(tx) && !isTUG34VersionTwo(tx) && !isTUG10VersionTwo(tx) {
		return h.genericNotificationRecipients(tx, task)
	}

	query, args := versionTwoSignerRecipientQuery(tx, task)
	query += " ORDER BY account.id"
	if err := h.db.Raw(query, args...).Scan(&recipients).Error; err != nil {
		return nil, fmt.Errorf("resolve signer accounts: %w", err)
	}
	return recipients, nil
}

func versionTwoSignerRecipientQuery(tx *model.Transaction, task notificationTask) (string, []interface{}) {
	if isTUG10VersionTwo(tx) && task.stage == "inspector" && task.signerName != "" {
		return `
			SELECT DISTINCT account.id
			FROM public.users AS account
			JOIN public.roles AS role ON role.id = account.role_id
			WHERE account.is_active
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
			  AND lower(btrim(COALESCE(NULLIF(account.full_name, ''), account.username)))
			      = lower(btrim(?))`,
			[]interface{}{*task.warehouseID, *task.warehouseID, task.signerName}
	}
	officerPositionFilter := "officer.position_type = ?"
	args := []interface{}{task.roleKey, *task.warehouseID, *task.warehouseID, task.positionType}
	if task.roleKey == "manager" && isTUG10VersionTwo(tx) {
		officerPositionFilter = "officer.position_type IN ('MANAGER', 'MANAGER_UNIT')"
		args = []interface{}{task.roleKey, *task.warehouseID, *task.warehouseID}
	}
	query := `
		SELECT DISTINCT account.id
		FROM public.users AS account
		JOIN public.roles AS role ON role.id = account.role_id
		WHERE account.is_active
		  AND role.role_key = ?
		  AND (
		      account.primary_warehouse_id = ?
		      OR EXISTS (
		          SELECT 1 FROM public.warehouse_officers AS officer
		          WHERE officer.user_id = account.id
		            AND officer.warehouse_id = ?
		            AND ` + officerPositionFilter + `
		            AND officer.is_active
		      )`
	if task.roleKey != "manager" {
		query += `
		      OR EXISTS (
		          SELECT 1 FROM public.global_warehouse_officer_roles AS global_role
		          WHERE global_role.user_id = account.id
		            AND global_role.position_type = ?
		            AND global_role.is_active
		      )`
		args = append(args, task.positionType)
	}
	query += `
		  )`
	if isTUG10VersionTwo(tx) && task.stage == "inspector" && task.signerName != "" {
		query += `
		  AND lower(btrim(COALESCE(NULLIF(account.full_name, ''), account.username)))
		      = lower(btrim(?))`
		args = append(args, task.signerName)
	} else if task.signerName != "" {
		query += " AND lower(btrim(account.username)) = lower(btrim(?))"
		args = append(args, task.signerName)
	}
	if isTUG34VersionTwo(tx) && (task.stage == "inspector" || task.stage == "approval") {
		query += `
		  AND (
		      lower(btrim(account.username)) <> 'norman'
		      OR EXISTS (
		          SELECT 1
		          FROM public.warehouse_officers AS assigned
		          WHERE assigned.user_id = account.id
		            AND assigned.warehouse_id = ?
		            AND assigned.is_active
		            AND assigned.position_type = ?
		      )
		  )`
		args = append(args, *task.warehouseID, task.positionType)
	}
	return query, args
}

func (h *NotificationHandler) genericNotificationRecipients(
	tx *model.Transaction,
	task notificationTask,
) ([]notificationRecipient, error) {
	roleKeys := notificationRoleKeys(task.stage)
	if len(roleKeys) == 0 {
		return nil, nil
	}

	scopeConditions := []string{"account.global_warehouse_access"}
	args := make([]interface{}, 0, len(roleKeys)+3)
	rolePlaceholders := make([]string, 0, len(roleKeys))
	for _, roleKey := range roleKeys {
		rolePlaceholders = append(rolePlaceholders, "?")
		args = append(args, roleKey)
	}
	for _, warehouseID := range []*uuid.UUID{tx.SourceWarehouseID, tx.TargetWarehouseID} {
		if warehouseID == nil {
			continue
		}
		scopeConditions = append(scopeConditions, "account.primary_warehouse_id = ?")
		args = append(args, *warehouseID)
	}
	if task.stage == "approval" {
		scopeConditions = append(scopeConditions, "(role.role_key = 'manager' AND account.primary_warehouse_id IS NULL)")
	}
	query := `
		SELECT DISTINCT account.id
		FROM public.users AS account
		JOIN public.roles AS role ON role.id = account.role_id
		WHERE account.is_active
		  AND role.role_key IN (` + strings.Join(rolePlaceholders, ", ") + `)
		  AND (` + strings.Join(scopeConditions, " OR ") + `)
		`
	if tx.DocType == "TUG10_RETURN" {
		if strings.TrimSpace(task.signerName) == "" {
			return nil, nil
		}
		query += `
		  AND regexp_replace(lower(btrim(COALESCE(NULLIF(account.full_name, ''), account.username))), '\s+', ' ', 'g')
		      = regexp_replace(lower(btrim(?)), '\s+', ' ', 'g')`
		args = append(args, task.signerName)
	}
	query += " ORDER BY account.id"
	var recipients []notificationRecipient
	if err := h.db.Raw(query, args...).Scan(&recipients).Error; err != nil {
		return nil, fmt.Errorf("resolve signer accounts: %w", err)
	}
	return recipients, nil
}

func notificationRoleKeys(stage string) []string {
	switch stage {
	case "inspector":
		return []string{"pemeriksa"}
	case "verification":
		return []string{"pemeriksa", "pic_gudang"}
	case "recipient":
		return []string{"lapangan", "pic_gudang"}
	case "warehouse_head":
		return []string{"pic_gudang"}
	case "approval":
		return []string{"manager"}
	default:
		return nil
	}
}

func displayDocType(docType string) string {
	switch docType {
	case "TUG3_4_PENERIMAAN":
		return "TUG 3/4"
	case "TUG8_MUTASI_KELUAR":
		return "TUG 8"
	case "TUG9_PEMAKAIAN":
		return "TUG 9"
	case "TUG10_RETURN":
		return "TUG 10"
	default:
		return strings.ReplaceAll(strings.TrimPrefix(docType, "TUG"), "_", " ")
	}
}

func displaySignatureStage(stage string) string {
	switch stage {
	case "warehouse_head":
		return "Kepala Gudang"
	case "inspector", "verification":
		return "Pemeriksa"
	case "recipient":
		return "Penerima"
	case "approval":
		return "Manager"
	default:
		index := strings.TrimPrefix(stage, "committee_member_")
		return "Anggota " + index
	}
}

func parsePositiveInt(value string, fallback int) int {
	parsed, err := strconv.Atoi(value)
	if err != nil || parsed <= 0 {
		return fallback
	}
	return parsed
}

func nextSignatureReminder(now time.Time) time.Time {
	location, err := time.LoadLocation("Asia/Makassar")
	if err != nil {
		location = time.FixedZone("WITA", 8*60*60)
	}
	local := now.In(location)
	for day := 0; day < 8; day++ {
		date := local.AddDate(0, 0, day)
		for _, hour := range []int{9, 11, 13, 15} {
			candidate := time.Date(date.Year(), date.Month(), date.Day(), hour, 0, 0, 0, location)
			if candidate.After(local) {
				return candidate.UTC()
			}
		}
	}
	return time.Date(local.Year(), local.Month(), local.Day()+1, 9, 0, 0, 0, location).UTC()
}

func firstSignatureReminder(activatedAt time.Time) time.Time {
	return nextSignatureReminder(activatedAt.Add(2 * time.Hour))
}

func (h *NotificationHandler) Start(ctx context.Context) {
	if h == nil || h.db == nil {
		return
	}
	go h.Run(ctx)
}

func (h *NotificationHandler) Run(ctx context.Context) {
	if h == nil || h.db == nil {
		return
	}
	for _, table := range []string{"notification_devices", "app_notifications", "notification_outbox"} {
		if !h.db.Migrator().HasTable(table) {
			slog.Error("signature notifications are unavailable; apply migrations/024_signature_notifications.sql",
				"missing_table", table,
			)
			return
		}
	}
	tug5DispatchesAvailable := h.db.Migrator().HasTable("tug5_notification_dispatches")
	if !tug5DispatchesAvailable {
		slog.Error("TUG 5 request notifications are unavailable; apply migrations/029_tug5_request_notifications.sql")
	}
	h.syncOpenTransactions(ctx)
	if tug5DispatchesAvailable {
		h.syncNewTUG5Requests(ctx)
	}
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			h.syncOpenTransactions(ctx)
			if tug5DispatchesAvailable {
				h.syncNewTUG5Requests(ctx)
			}
			h.enqueueDueReminders(ctx)
			if h.sender != nil {
				h.deliverOutbox(ctx)
			}
		}
	}
}

func (h *NotificationHandler) syncOpenTransactions(ctx context.Context) {
	var ids []uuid.UUID
	err := h.db.WithContext(ctx).Model(&model.Transaction{}).
		Where("status IN ?", []string{"DRAFT", "SUBMITTED", "VERIFIED", "APPROVED", "NEEDS_CORRECTION"}).
		Order("id").
		Pluck("id", &ids).Error
	if err != nil {
		slog.Error("failed to find transactions needing notification sync", "error", err)
		return
	}
	for _, id := range ids {
		if ctx.Err() != nil {
			return
		}
		if err := h.reconcileTransaction(id); err != nil {
			slog.Error("failed to sync transaction signer notifications", "transaction_id", id, "error", err)
		}
	}
}

func (h *NotificationHandler) enqueueDueReminders(ctx context.Context) {
	err := h.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var rows []struct {
			ID         uuid.UUID `gorm:"column:id"`
			UserID     uuid.UUID `gorm:"column:user_id"`
			TransID    uuid.UUID `gorm:"column:transaction_id"`
			Stage      string    `gorm:"column:stage"`
			Title      string    `gorm:"column:title"`
			Body       string    `gorm:"column:body"`
			Count      int       `gorm:"column:activation_count"`
			ReminderAt time.Time `gorm:"column:next_reminder_at"`
		}
		if err := tx.Table("app_notifications").
			Clauses(clause.Locking{Strength: "UPDATE", Options: "SKIP LOCKED"}).
			Where("resolved_at IS NULL AND next_reminder_at IS NOT NULL AND next_reminder_at <= now()").
			Order("next_reminder_at").
			Limit(100).
			Find(&rows).Error; err != nil {
			return err
		}
		now := time.Now()
		for _, row := range rows {
			dedupeKey := fmt.Sprintf("%s:activation:%d:reminder:%d", row.ID, row.Count, row.ReminderAt.Unix())
			if err := tx.Exec(`
				INSERT INTO public.notification_outbox (
					user_id, notification_id, dedupe_key, title, body, transaction_id, stage
				)
				VALUES (?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT (dedupe_key) DO NOTHING`,
				row.UserID, row.ID, dedupeKey, row.Title, row.Body, row.TransID, row.Stage,
			).Error; err != nil {
				return err
			}
			if err := tx.Table("app_notifications").Where("id = ?", row.ID).
				Update("next_reminder_at", nextSignatureReminder(now)).Error; err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		slog.Error("failed to enqueue signer reminders", "error", err)
	}
}

func (h *NotificationHandler) deliverOutbox(ctx context.Context) {
	for i := 0; i < 50 && ctx.Err() == nil; i++ {
		var row notificationOutbox
		err := h.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			return tx.Raw(`
				UPDATE public.notification_outbox
				SET status = 'sending', locked_until = now() + interval '2 minutes'
				WHERE id = (
					SELECT id FROM public.notification_outbox
					WHERE (status = 'queued' AND next_attempt_at <= now())
					   OR (status = 'sending' AND locked_until < now())
					ORDER BY next_attempt_at, created_at
					FOR UPDATE SKIP LOCKED
					LIMIT 1
				)
				RETURNING id, user_id, notification_id, title, body, transaction_id, stage, attempts
			`).Scan(&row).Error
		})
		if err != nil {
			slog.Error("failed to claim notification push", "error", err)
			return
		}
		if row.ID == uuid.Nil {
			return
		}
		var active bool
		if err := h.db.WithContext(ctx).Raw(
			"SELECT EXISTS (SELECT 1 FROM public.app_notifications WHERE id = ? AND resolved_at IS NULL)",
			row.NotificationID,
		).Scan(&active).Error; err != nil {
			slog.Error("failed to validate queued signer notification", "notification_outbox_id", row.ID, "error", err)
			return
		}
		if !active {
			if err := h.db.WithContext(ctx).Exec(`
				UPDATE public.notification_outbox
				SET status = 'cancelled', locked_until = NULL
				WHERE id = ?`, row.ID).Error; err != nil {
				slog.Error("failed to cancel stale signer push", "notification_outbox_id", row.ID, "error", err)
				return
			}
			continue
		}
		if err := h.sendToUser(ctx, row); err != nil {
			attempts := row.Attempts + 1
			delay := time.Duration(1<<minInt(attempts, 8)) * time.Minute
			slog.Warn("signer push delivery failed; retry scheduled",
				"notification_outbox_id", row.ID,
				"attempt", attempts,
				"error", err,
			)
			updateErr := h.db.WithContext(ctx).Exec(`
				UPDATE public.notification_outbox
				SET status = 'queued', attempts = ?, next_attempt_at = now() + (? * interval '1 minute'),
				    locked_until = NULL, last_error = ?
				WHERE id = ?`,
				attempts, int(delay.Minutes()), truncateNotificationError(err.Error()), row.ID,
			).Error
			if updateErr != nil {
				slog.Error("failed to reschedule notification push", "notification_outbox_id", row.ID, "error", updateErr)
			}
			continue
		}
		if err := h.db.WithContext(ctx).Exec(`
			UPDATE public.notification_outbox
			SET status = 'sent', attempts = attempts + 1, sent_at = now(), locked_until = NULL, last_error = NULL
			WHERE id = ?`, row.ID).Error; err != nil {
			slog.Error("failed to mark notification push sent", "notification_outbox_id", row.ID, "error", err)
			return
		}
	}
}

func (h *NotificationHandler) sendToUser(ctx context.Context, row notificationOutbox) error {
	var tokens []string
	if err := h.db.WithContext(ctx).Table("notification_devices").
		Where("user_id = ?", row.UserID).
		Pluck("token", &tokens).Error; err != nil {
		return fmt.Errorf("load registered device tokens: %w", err)
	}
	if len(tokens) == 0 {
		return errors.New("no registered Android device for signer")
	}
	var sendErrors []string
	successes := 0
	for _, token := range tokens {
		sendCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
		_, err := h.sender.Send(sendCtx, &messaging.Message{
			Token: token,
			Notification: &messaging.Notification{
				Title: row.Title,
				Body:  row.Body,
			},
			Data: map[string]string{
				"notification_id": row.NotificationID.String(),
				"transaction_id":  row.TransactionID.String(),
				"stage":           row.Stage,
			},
			Android: &messaging.AndroidConfig{
				Priority: "high",
			},
		})
		cancel()
		if err == nil {
			successes++
			continue
		}
		if messaging.IsUnregistered(err) {
			if deleteErr := h.db.WithContext(ctx).Exec("DELETE FROM public.notification_devices WHERE token = ?", token).Error; deleteErr != nil {
				slog.Error("failed to remove invalid FCM device token", "error", deleteErr)
			}
		}
		sendErrors = append(sendErrors, err.Error())
	}
	if successes > 0 {
		return nil
	}
	return fmt.Errorf("FCM delivery failed: %s", strings.Join(sendErrors, "; "))
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

func truncateNotificationError(value string) string {
	if len(value) > 1000 {
		return value[:1000]
	}
	return value
}
