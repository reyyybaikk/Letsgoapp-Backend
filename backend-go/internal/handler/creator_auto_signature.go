package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"letsgo-backend-go/internal/model"
	"letsgo-backend-go/pkg/storage"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

type creatorSignatureStage struct {
	Name   string
	Column string
	Title  string
}

func creatorAutoSignatureStages(tx *model.Transaction) []creatorSignatureStage {
	if tx == nil {
		return nil
	}
	switch tx.DocType {
	case "TUG3_4_PENERIMAAN":
		if !isTUG34VersionTwo(tx) {
			return nil
		}
		return []creatorSignatureStage{
			{Name: "warehouse_head", Column: "sig_warehouse_head_url", Title: "Kepala Gudang"},
			{Name: "inspector", Column: "sig_inspector_url", Title: "Pemeriksa"},
			{Name: "recipient", Column: "sig_recipient_url", Title: "Penerima"},
			{Name: "approval", Column: "sig_approval_url", Title: "Manager"},
		}
	case "TUG8_MUTASI_KELUAR":
		if !isTUG8VersionTwo(tx) {
			return nil
		}
		return []creatorSignatureStage{
			{Name: "warehouse_head", Column: "sig_warehouse_head_url", Title: "Kepala Gudang"},
			{Name: "inspector", Column: "sig_inspector_url", Title: "Pemeriksa"},
			{Name: "approval", Column: "sig_approval_url", Title: "Manager"},
		}
	case "TUG9_PEMAKAIAN":
		if !isTUG9VersionTwo(tx) {
			return nil
		}
		return []creatorSignatureStage{
			{Name: "warehouse_head", Column: "sig_warehouse_head_url", Title: "Kepala Gudang"},
			{Name: "inspector", Column: "sig_inspector_url", Title: "Pemeriksa"},
			{Name: "approval", Column: "sig_approval_url", Title: "Manager"},
		}
	case "TUG10_RETURN":
		if !isTUG10VersionTwo(tx) {
			return nil
		}
		return []creatorSignatureStage{
			{Name: "inspector", Column: "sig_inspector_url", Title: "Pemeriksa"},
			{Name: "warehouse_head", Column: "sig_warehouse_head_url", Title: "Kepala Gudang"},
			{Name: "approval", Column: "sig_approval_url", Title: "Manager"},
		}
	default:
		return nil
	}
}

func (h *TransactionHandler) autoSignCreatorAtCreation(
	ctx context.Context,
	c *gin.Context,
	dbTx *gorm.DB,
	tx *model.Transaction,
) ([]string, string, error) {
	if tx == nil || len(creatorAutoSignatureStages(tx)) == 0 {
		return nil, "", nil
	}
	actorID := actorID(c)
	if actorID == nil || tx.SubmittedBy == nil || *tx.SubmittedBy != *actorID {
		return nil, "", nil
	}
	claims := currentClaims(c)
	if claims == nil || claims.HasRole("admin") {
		return nil, "", nil
	}

	var alreadyApplied bool
	if err := dbTx.Raw(`
		SELECT creator_auto_signatures_applied_at IS NOT NULL
		FROM public.transactions
		WHERE id = ?
	`, tx.ID).Scan(&alreadyApplied).Error; err != nil {
		return nil, "", fmt.Errorf("check creator auto-signature state: %w", err)
	}
	if alreadyApplied {
		return nil, "", nil
	}

	var creator struct {
		FullName string `gorm:"column:full_name"`
		Username string `gorm:"column:username"`
	}
	if err := dbTx.Raw(`
		SELECT COALESCE(NULLIF(btrim(full_name), ''), username) AS full_name, username
		FROM public.users
		WHERE id = ? AND is_active
	`, *actorID).Scan(&creator).Error; err != nil {
		return nil, "", fmt.Errorf("load creator account for auto-signature: %w", err)
	}
	if creator.Username == "" {
		return nil, "", nil
	}
	if strings.TrimSpace(creator.FullName) == "" {
		creator.FullName = creator.Username
	}

	eligible := make([]creatorSignatureStage, 0, 4)
	for _, stage := range creatorAutoSignatureStages(tx) {
		if transactionHasSignature(tx, stage.Name) {
			continue
		}
		allowed, err := h.creatorMaySignStage(c, dbTx, tx, stage.Name)
		if err != nil {
			return nil, "", err
		}
		if !allowed {
			continue
		}
		roleTitle, err := h.creatorRoleTitle(dbTx, tx, *actorID, stage.Name)
		if err != nil {
			return nil, "", err
		}
		if roleTitle != "" {
			stage.Title = roleTitle
		}
		eligible = append(eligible, stage)
	}

	committeeStages, err := h.creatorTUG4CommitteeStages(dbTx, tx, *actorID, creator.FullName, eligible)
	if err != nil {
		return nil, "", err
	}
	eligible = append(eligible, committeeStages...)
	now := time.Now().UTC()
	updates := map[string]interface{}{
		"creator_auto_signatures_applied_at": now,
	}
	var reference string
	if len(eligible) > 0 {
		placeholder, err := digitalSignaturePlaceholder()
		if err != nil {
			return nil, "", fmt.Errorf("create transparent digital signature placeholder: %w", err)
		}
		filename := "creator-auto-" + uuid.NewString() + ".png"
		reference = storage.SignatureReference(tx.ID.String(), filename)
		reference, err = storage.UploadBytes(ctx, reference, filename, "image/png", placeholder)
		if err != nil {
			return nil, "", fmt.Errorf("upload creator digital signature reference: %w", err)
		}
		for _, stage := range eligible {
			if stage.Column != "" {
				updates[stage.Column] = reference
			}
			if stage.Name == "approval" {
				updates["known_by_name"] = creator.FullName
				if stage.Title != "" {
					updates["known_by_title"] = stage.Title
				}
			}
		}
	}
	update := dbTx.Model(&model.Transaction{}).Where("id = ?", tx.ID).Updates(updates)
	if update.Error != nil {
		return nil, reference, fmt.Errorf("persist creator auto-signature fields: %w", update.Error)
	}
	if update.RowsAffected != 1 {
		return nil, reference, fmt.Errorf("transaction disappeared while saving creator auto-signatures")
	}

	var updated model.Transaction
	if err := dbTx.First(&updated, "id = ?", tx.ID).Error; err != nil {
		return nil, reference, fmt.Errorf("reload transaction after creator auto-signatures: %w", err)
	}
	signedAt := now
	for _, stage := range eligible {
		newValues := map[string]interface{}{
			"actor_type":              "internal_user",
			"signer_name":             creator.FullName,
			"role_title":              stage.Title,
			"signature_reference":     reference,
			"workflow_stage":          transactionWorkflowStage(&updated),
			"status":                  updated.Status,
			"auto_signed_at_creation": true,
		}
		rawNewValues, err := json.Marshal(newValues)
		if err != nil {
			return nil, reference, fmt.Errorf("encode creator auto-signature audit record: %w", err)
		}
		rawPreviousValues, err := json.Marshal(map[string]interface{}{
			"workflow_stage": transactionWorkflowStage(tx),
			"status":         tx.Status,
		})
		if err != nil {
			return nil, reference, fmt.Errorf("encode previous creator auto-signature state: %w", err)
		}
		stageName := stage.Name
		if err := dbTx.Create(&model.TransactionAuditEvent{
			TransactionID:  tx.ID,
			ActorID:        actorID,
			EventType:      "SIGNED",
			Reason:         &stageName,
			PreviousValues: stringPointer(string(rawPreviousValues)),
			NewValues:      stringPointer(string(rawNewValues)),
			CreatedAt:      signedAt,
		}).Error; err != nil {
			return nil, reference, fmt.Errorf("write creator auto-signature audit record: %w", err)
		}
	}

	signedStages := make([]string, 0, len(eligible))
	for _, stage := range eligible {
		signedStages = append(signedStages, stage.Name)
	}
	*tx = updated
	return signedStages, reference, nil
}

func transactionHasSignature(tx *model.Transaction, stage string) bool {
	if tx == nil {
		return false
	}
	var reference *string
	switch stage {
	case "warehouse_head":
		reference = tx.SigWarehouseHeadURL
	case "inspector":
		reference = tx.SigInspectorURL
	case "recipient":
		reference = tx.SigRecipientURL
	case "verification":
		reference = tx.SigVerificationURL
	case "approval":
		reference = tx.SigApprovalURL
	default:
		return false
	}
	return reference != nil && strings.TrimSpace(*reference) != ""
}

func transactionWorkflowStage(tx *model.Transaction) string {
	if tx == nil {
		return ""
	}
	for _, stage := range []*string{tx.Tug10WorkflowStage, tx.Tug8WorkflowStage, tx.Tug9WorkflowStage} {
		if stage != nil {
			return strings.TrimSpace(*stage)
		}
	}
	if tx.CorrectionStage != nil {
		return strings.TrimSpace(*tx.CorrectionStage)
	}
	return ""
}

func (h *TransactionHandler) creatorMaySignStage(
	c *gin.Context,
	db *gorm.DB,
	tx *model.Transaction,
	stage string,
) (bool, error) {
	switch tx.DocType {
	case "TUG3_4_PENERIMAAN":
		return h.canSignTUG34Stage(c, tx, stage), nil
	case "TUG8_MUTASI_KELUAR":
		return h.canSignTUG8Stage(c, tx, stage), nil
	case "TUG9_PEMAKAIAN":
		return canCreatorSignTUG9Stage(db, actorID(c), tx, stage)
	case "TUG10_RETURN":
		return canCreatorSignTUG10Stage(db, actorID(c), tx, stage)
	default:
		return false, nil
	}
}

func canCreatorSignTUG9Stage(db *gorm.DB, actorID *uuid.UUID, tx *model.Transaction, stage string) (bool, error) {
	if actorID == nil || !isTUG9VersionTwo(tx) {
		return false, nil
	}
	var allowed bool
	var err error
	switch stage {
	case "warehouse_head":
		err = db.Raw(`
			SELECT EXISTS (
				SELECT 1
				FROM public.users AS account
				JOIN public.roles AS role ON role.id = account.role_id
				JOIN public.transaction_workflow_approvers AS approver
				  ON approver.user_id = account.id
				 AND approver.doc_type = 'TUG9_PEMAKAIAN'
				 AND approver.stage = 'warehouse_head'
				 AND approver.warehouse_id = ?
				 AND approver.is_active
				WHERE account.id = ?
				  AND account.is_active
				  AND role.role_key = 'pic_gudang'
			)`, tx.SourceWarehouseID, *actorID).Scan(&allowed).Error
	case "inspector":
		err = db.Raw(`
			SELECT EXISTS (
				SELECT 1
				FROM public.users AS account
				JOIN public.roles AS role ON role.id = account.role_id
				WHERE account.id = ?
				  AND account.is_active
				  AND role.role_key = 'pemeriksa'
				  AND (
				      EXISTS (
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
			)`, *actorID, tx.SourceWarehouseID).Scan(&allowed).Error
	case "approval":
		err = db.Raw(`
			SELECT EXISTS (
				SELECT 1
				FROM public.users AS account
				JOIN public.roles AS role ON role.id = account.role_id
				LEFT JOIN public.operational_units AS target_unit
				  ON target_unit.id = ?
				WHERE account.id = ?
				  AND account.is_active
				  AND role.role_key = 'manager'
				  AND (
				      public.manager_has_tug9_work_assignment(
				          account.id, COALESCE(target_unit.warehouse_id, ?), ?
				      )
				      OR public.manager_has_tug9_work_assignment(
				          account.id, ?, ?
				      )
				  )
			)`, tx.TargetUnitID, *actorID, tx.TargetWarehouseID, tx.WorkName,
			tx.SourceWarehouseID, tx.WorkName).Scan(&allowed).Error
	}
	if err != nil {
		return false, fmt.Errorf("check TUG 9 creator signer assignment: %w", err)
	}
	return allowed, nil
}

func canCreatorSignTUG10Stage(db *gorm.DB, actorID *uuid.UUID, tx *model.Transaction, stage string) (bool, error) {
	if actorID == nil || !isTUG10VersionTwo(tx) || tx.TargetWarehouseID == nil {
		return false, nil
	}
	var allowed bool
	var err error
	switch stage {
	case "inspector":
		err = db.Raw(`
			SELECT EXISTS (
				SELECT 1
				FROM public.users AS account
				JOIN public.roles AS role ON role.id = account.role_id
				WHERE account.id = ?
				  AND account.is_active
				  AND role.role_key = 'pemeriksa'
				  AND regexp_replace(lower(btrim(COALESCE(NULLIF(account.full_name, ''), account.username))), '\s+', ' ', 'g')
				      = regexp_replace(lower(btrim(COALESCE(?, ''))), '\s+', ' ', 'g')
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
			)`, *actorID, tx.InspectorName, *tx.TargetWarehouseID,
			*tx.TargetWarehouseID).Scan(&allowed).Error
	case "warehouse_head":
		err = db.Raw(`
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
			)`, *actorID, *tx.TargetWarehouseID, *tx.TargetWarehouseID).Scan(&allowed).Error
	case "approval":
		err = db.Raw(`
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
			)`, *actorID, *tx.TargetWarehouseID, *tx.TargetWarehouseID).Scan(&allowed).Error
	}
	if err != nil {
		return false, fmt.Errorf("check TUG 10 creator signer assignment: %w", err)
	}
	return allowed, nil
}

func (h *TransactionHandler) creatorTUG4CommitteeStages(
	db *gorm.DB,
	tx *model.Transaction,
	actorID uuid.UUID,
	creatorName string,
	coreStages []creatorSignatureStage,
) ([]creatorSignatureStage, error) {
	if !isTUG34VersionTwo(tx) || tx.ProjectCategory == nil {
		return nil, nil
	}
	members, err := tug34CommitteeForProject(strings.ToUpper(strings.TrimSpace(*tx.ProjectCategory)))
	if err != nil {
		return nil, fmt.Errorf("resolve TUG-4 committee for creator auto-signature: %w", err)
	}

	coreSigners := make(map[string]tug34CoreSignerSnapshot)
	for _, stage := range coreStages {
		if stage.Name == "inspector" || stage.Name == "approval" {
			coreSigners[stage.Name] = tug34CoreSignerSnapshot{
				ActorID:  &actorID,
				Name:     creatorName,
				Title:    stage.Title,
				SignedAt: time.Now().UTC(),
			}
		}
	}
	reused := reusedTUG34CommitteeSignatures(members, coreSigners)
	signatures, err := loadTUG34SecondarySignatures(db, tx.ID)
	if err != nil {
		return nil, err
	}

	eligible := make([]creatorSignatureStage, 0, len(members))
	for index, member := range members {
		if index == 1 || normalizeSignerName(member.Name) != normalizeSignerName(creatorName) {
			continue
		}
		stage := fmt.Sprintf("committee_member_%d", index+1)
		if _, exists := signatures[stage]; exists {
			continue
		}
		if _, exists := reused[stage]; exists {
			continue
		}
		if normalizeSignerName(member.Name) == normalizeSignerName("Norman") {
			var assigned bool
			if err := db.Raw(`
				SELECT EXISTS (
					SELECT 1
					FROM public.warehouse_officers AS officer
					WHERE officer.user_id = ?
					  AND officer.warehouse_id = ?
					  AND officer.is_active
				)
			`, actorID, tx.TargetWarehouseID).Scan(&assigned).Error; err != nil {
				return nil, fmt.Errorf("check TUG-4 committee assignment: %w", err)
			}
			if !assigned {
				continue
			}
		}
		eligible = append(eligible, creatorSignatureStage{
			Name:  stage,
			Title: strings.TrimSpace(member.Position),
		})
	}
	return eligible, nil
}

func (h *TransactionHandler) creatorRoleTitle(
	db *gorm.DB,
	tx *model.Transaction,
	actorID uuid.UUID,
	stage string,
) (string, error) {
	warehouseID := tx.TargetWarehouseID
	position := ""
	switch stage {
	case "warehouse_head":
		position = "PIC_GUDANG"
		if tx.DocType == "TUG8_MUTASI_KELUAR" || isTUG9VersionTwo(tx) {
			warehouseID = tx.SourceWarehouseID
		}
	case "inspector":
		position = "PEMERIKSA"
		if tx.DocType == "TUG8_MUTASI_KELUAR" || isTUG9VersionTwo(tx) {
			warehouseID = tx.SourceWarehouseID
		}
	case "approval":
		position = "MANAGER"
	}
	if warehouseID == nil {
		return "", nil
	}
	positions := []string{position}
	if stage == "approval" {
		positions = append(positions, "MANAGER_UNIT")
	}
	var title string
	err := db.Raw(`
		SELECT role_title
		FROM public.warehouse_officers
		WHERE user_id = ?
		  AND warehouse_id = ?
		  AND position_type IN ?
		  AND is_active
		  AND NULLIF(btrim(role_title), '') IS NOT NULL
		ORDER BY id
		LIMIT 1
	`, actorID, *warehouseID, positions).Scan(&title).Error
	if err != nil {
		return "", fmt.Errorf("load creator role title for stage %s: %w", stage, err)
	}
	return strings.TrimSpace(title), nil
}
