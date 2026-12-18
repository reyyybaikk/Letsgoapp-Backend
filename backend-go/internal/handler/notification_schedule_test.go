package handler

import (
	"testing"
	"time"

	"github.com/google/uuid"
	"letsgo-backend-go/internal/model"
)

func TestNextSignatureReminderUsesWITABusinessHours(t *testing.T) {
	location, err := time.LoadLocation("Asia/Makassar")
	if err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		name string
		now  time.Time
		want time.Time
	}{
		{
			name: "next two-hour slot",
			now:  time.Date(2026, time.December, 9, 12, 30, 0, 0, location),
			want: time.Date(2026, time.December, 9, 13, 0, 0, 0, location),
		},
		{
			name: "next day after final slot",
			now:  time.Date(2026, time.December, 9, 15, 30, 0, 0, location),
			want: time.Date(2026, time.December, 10, 9, 0, 0, 0, location),
		},
		{
			name: "continue schedule on weekends",
			now:  time.Date(2026, time.December, 11, 15, 30, 0, 0, location),
			want: time.Date(2026, time.December, 12, 9, 0, 0, 0, location),
		},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			got := nextSignatureReminder(testCase.now)
			if !got.Equal(testCase.want.UTC()) {
				t.Fatalf("nextSignatureReminder() = %s, want %s", got, testCase.want.UTC())
			}
		})
	}
}

func TestFirstSignatureReminderWaitsAtLeastTwoHours(t *testing.T) {
	location, err := time.LoadLocation("Asia/Makassar")
	if err != nil {
		t.Fatal(err)
	}
	activatedAt := time.Date(2026, time.December, 9, 10, 30, 0, 0, location)
	want := time.Date(2026, time.December, 9, 13, 0, 0, 0, location).UTC()
	if got := firstSignatureReminder(activatedAt); !got.Equal(want) {
		t.Fatalf("firstSignatureReminder() = %s, want %s", got, want)
	}
}

func TestTasksForStageExcludesExternalRecipientFromPush(t *testing.T) {
	version := int16(2)
	tx := &model.Transaction{DocType: "TUG8_MUTASI_KELUAR", Tug8WorkflowVersion: &version}
	if tasks := tasksForStage(tx, "recipient"); len(tasks) != 0 {
		t.Fatalf("TUG-8 external recipient stage should not create app signers, got %v", tasks)
	}
}

func TestTUG10ThreeSignerNotificationsTargetSofyanAndReceivingWarehouse(t *testing.T) {
	version := int16(2)
	warehouseID := uuid.New()
	tx := &model.Transaction{
		DocType:              "TUG10_RETURN",
		Tug10WorkflowVersion: &version,
		TargetWarehouseID:    &warehouseID,
	}

	tasks := tasksForStage(tx, "warehouse_head")
	if len(tasks) != 1 {
		t.Fatalf("warehouse-head tasks = %v; want one task", tasks)
	}
	if tasks[0].signerName != "sofyan.hartopo" {
		t.Fatalf("warehouse-head signer = %q; want sofyan.hartopo", tasks[0].signerName)
	}
	if tasks[0].warehouseID == nil || *tasks[0].warehouseID != warehouseID {
		t.Fatalf("warehouse-head warehouse = %v; want receiving warehouse %s", tasks[0].warehouseID, warehouseID)
	}
}
