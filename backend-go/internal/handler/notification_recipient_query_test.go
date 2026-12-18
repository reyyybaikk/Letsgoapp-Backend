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

func TestGenericNotificationRolesMatchSignerStage(t *testing.T) {
	tests := []struct {
		stage string
		want  []string
	}{
		{stage: "inspector", want: []string{"pemeriksa"}},
		{stage: "verification", want: []string{"pemeriksa", "pic_gudang"}},
		{stage: "recipient", want: []string{"lapangan", "pic_gudang"}},
		{stage: "warehouse_head", want: []string{"pic_gudang"}},
		{stage: "approval", want: []string{"manager"}},
		{stage: "unknown", want: nil},
	}
	for _, test := range tests {
		t.Run(test.stage, func(t *testing.T) {
			got := notificationRoleKeys(test.stage)
			if !reflect.DeepEqual(got, test.want) {
				t.Fatalf("notificationRoleKeys(%q) = %#v, want %#v", test.stage, got, test.want)
			}
		})
	}
}

func TestTUG5NotificationRecipientsAreScopedToAssignedWarehouseRoles(t *testing.T) {
	warehouseID := uuid.MustParse("ff99ce34-5968-4006-9e57-116535782029")
	query, args := tug5NotificationRecipientQuery(warehouseID)
	if count := strings.Count(query, "?"); count != len(args) {
		t.Fatalf("TUG 5 recipient query has %d placeholders for %d args", count, len(args))
	}
	if !reflect.DeepEqual(args, []interface{}{
		warehouseID, warehouseID,
		warehouseID, warehouseID,
		warehouseID, warehouseID,
	}) {
		t.Fatalf("TUG 5 recipient query args = %#v, want the request warehouse for every role scope", args)
	}
	for _, role := range []string{"pic_gudang", "pemeriksa", "manager"} {
		if !strings.Contains(query, "role.role_key = '"+role+"'") {
			t.Errorf("TUG 5 recipient query does not include role %q", role)
		}
	}
	for _, assignment := range []string{"PIC_GUDANG", "PEMERIKSA", "MANAGER", "MANAGER_UNIT"} {
		if !strings.Contains(query, assignment) {
			t.Errorf("TUG 5 recipient query does not include assignment %q", assignment)
		}
	}
	if !strings.Contains(query, "account.is_active") {
		t.Fatal("TUG 5 recipient query should exclude inactive accounts")
	}
}

func TestGenericDraftNotificationsOnlyTargetNextSignerStage(t *testing.T) {
	tests := []struct {
		name        string
		inspector   *string
		recipient   *string
		wantStage   string
		wantNoTasks bool
	}{
		{name: "inspector goes first", wantStage: "inspector"},
		{name: "recipient follows inspector", inspector: notificationTestStringPointer("inspector.png"), wantStage: "recipient"},
		{
			name:        "completed draft signatures have no active notification",
			inspector:   notificationTestStringPointer("inspector.png"),
			recipient:   notificationTestStringPointer("recipient.png"),
			wantNoTasks: true,
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			handler := &NotificationHandler{}
			tasks, err := handler.notificationTasks(&model.Transaction{
				DocType:         "TUG4_PENERIMAAN",
				Status:          "DRAFT",
				SigInspectorURL: test.inspector,
				SigRecipientURL: test.recipient,
			})
			if err != nil {
				t.Fatalf("notificationTasks() error = %v", err)
			}
			if test.wantNoTasks {
				if len(tasks) != 0 {
					t.Fatalf("notificationTasks() returned %v, want none", tasks)
				}
				return
			}
			if len(tasks) != 1 || tasks[0].stage != test.wantStage {
				t.Fatalf("notificationTasks() = %v, want only %q", tasks, test.wantStage)
			}
		})
	}
}

func TestTUG5RequestDoesNotCreateSignatureReminderTasks(t *testing.T) {
	handler := &NotificationHandler{}
	tasks, err := handler.notificationTasks(&model.Transaction{
		DocType: "TUG5_PERMINTAAN",
		Status:  "DRAFT",
	})
	if err != nil {
		t.Fatalf("notificationTasks() error = %v", err)
	}
	if len(tasks) != 0 {
		t.Fatalf("notificationTasks() for TUG 5 = %v, want no signature reminder tasks", tasks)
	}
}

func TestLegacyTUG10NotificationsOnlyTargetNamedSigner(t *testing.T) {
	inspectorName := "Ayu Pemeriksa"
	recipientName := "Budi Lapangan"
	handler := &NotificationHandler{}
	tx := &model.Transaction{
		DocType:       "TUG10_RETURN",
		Status:        "DRAFT",
		InspectorName: &inspectorName,
		RecipientName: &recipientName,
	}

	tasks, err := handler.notificationTasks(tx)
	if err != nil {
		t.Fatalf("notificationTasks() error = %v", err)
	}
	if len(tasks) != 1 || tasks[0].stage != "inspector" || tasks[0].signerName != inspectorName {
		t.Fatalf("first TUG-10 legacy notification = %v, want assigned inspector only", tasks)
	}

	tx.SigInspectorURL = notificationTestStringPointer("inspector.png")
	tasks, err = handler.notificationTasks(tx)
	if err != nil {
		t.Fatalf("notificationTasks() after inspector signature error = %v", err)
	}
	if len(tasks) != 1 || tasks[0].stage != "recipient" || tasks[0].signerName != recipientName {
		t.Fatalf("next TUG-10 legacy notification = %v, want assigned recipient only", tasks)
	}
}

func notificationTestStringPointer(value string) *string { return &value }
