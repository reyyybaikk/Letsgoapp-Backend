package handler

import (
	"reflect"
	"strings"
	"testing"

	"github.com/google/uuid"
	"letsgo-backend-go/internal/model"
)

func TestVersionTwoSignerRecipientQueryManagerKeepsTUG34ArgsAligned(t *testing.T) {
	warehouseID := uuid.MustParse("ff99ce34-5968-4006-9e57-116535782029")
	version := int16(2)
	tx := &model.Transaction{
		DocType:             "TUG3_4_PENERIMAAN",
		Tug9WorkflowVersion: &version,
	}
	task := notificationTask{
		stage:        "approval",
		roleKey:      "manager",
		positionType: "MANAGER",
		warehouseID:  &warehouseID,
	}

	query, args := versionTwoSignerRecipientQuery(tx, task)
	wantArgs := []interface{}{"manager", warehouseID, warehouseID, "MANAGER", warehouseID, "MANAGER"}
	if !reflect.DeepEqual(args, wantArgs) {
		t.Fatalf("query args = %#v, want %#v", args, wantArgs)
	}
	if strings.Contains(query, "global_warehouse_officer_roles") {
		t.Fatal("manager query should not include global warehouse officer roles")
	}
	if !strings.Contains(query, "assigned.warehouse_id = ?") ||
		!strings.Contains(query, "assigned.position_type = ?") {
		t.Fatal("TUG3/4 approval query should retain Norman's warehouse assignment check")
	}
	if count := strings.Count(query, "?"); count != len(args) {
		t.Fatalf("query has %d placeholders for %d args", count, len(args))
	}
}

func TestVersionTwoSignerRecipientQueryInspectorKeepsGlobalRoleArg(t *testing.T) {
	warehouseID := uuid.MustParse("ff99ce34-5968-4006-9e57-116535782029")
	version := int16(2)
	tx := &model.Transaction{
		DocType:             "TUG3_4_PENERIMAAN",
		Tug9WorkflowVersion: &version,
	}
	task := notificationTask{
		stage:        "inspector",
		roleKey:      "pemeriksa",
		positionType: "PEMERIKSA",
		warehouseID:  &warehouseID,
	}

	query, args := versionTwoSignerRecipientQuery(tx, task)
	wantArgs := []interface{}{"pemeriksa", warehouseID, warehouseID, "PEMERIKSA", "PEMERIKSA", warehouseID, "PEMERIKSA"}
	if !reflect.DeepEqual(args, wantArgs) {
		t.Fatalf("query args = %#v, want %#v", args, wantArgs)
	}
	if !strings.Contains(query, "global_warehouse_officer_roles") {
		t.Fatal("inspector query should include global warehouse officer roles")
	}
	if count := strings.Count(query, "?"); count != len(args) {
		t.Fatalf("query has %d placeholders for %d args", count, len(args))
	}
}

func TestTUG10SignerRecipientQueryTargetsNamedSignersAndManagerUnit(t *testing.T) {
	warehouseID := uuid.MustParse("ff99ce34-5968-4006-9e57-116535782029")
	version := int16(2)
	tx := &model.Transaction{
		DocType:              "TUG10_RETURN",
		Tug10WorkflowVersion: &version,
	}

	inspectorQuery, inspectorArgs := versionTwoSignerRecipientQuery(tx, notificationTask{
		stage:        "inspector",
		roleKey:      "pemeriksa",
		positionType: "PEMERIKSA",
		warehouseID:  &warehouseID,
		signerName:   "Norman",
	})
	if !strings.Contains(inspectorQuery, "account.full_name") ||
		!reflect.DeepEqual(inspectorArgs[len(inspectorArgs)-1], "Norman") {
		t.Fatal("TUG-10 inspector notification should target the assigned full name")
	}
	if !strings.Contains(inspectorQuery, "role.role_key IN ('pemeriksa', 'pic_gudang')") ||
		!strings.Contains(inspectorQuery, "global_warehouse_officer_roles") ||
		!strings.Contains(inspectorQuery, "position_type IN ('PEMERIKSA', 'PIC_GUDANG')") {
		t.Fatal("TUG-10 inspector notification should include assigned global and warehouse PICs")
	}
	if count := strings.Count(inspectorQuery, "?"); count != len(inspectorArgs) {
		t.Fatalf("inspector query has %d placeholders for %d args", count, len(inspectorArgs))
	}

	managerQuery, managerArgs := versionTwoSignerRecipientQuery(tx, notificationTask{
		stage:        "approval",
		roleKey:      "manager",
		positionType: "MANAGER",
		warehouseID:  &warehouseID,
	})
	if !strings.Contains(managerQuery, "officer.position_type IN ('MANAGER', 'MANAGER_UNIT')") {
		t.Fatal("TUG-10 manager notification should include MANAGER_UNIT assignments")
	}
	if count := strings.Count(managerQuery, "?"); count != len(managerArgs) {
		t.Fatalf("manager query has %d placeholders for %d args", count, len(managerArgs))
	}
}
