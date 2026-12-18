package handler

import (
	"testing"

	"letsgo-backend-go/internal/model"
)

func TestCreatorAutoSignatureStages(t *testing.T) {
	version := int16(2)
	tests := []struct {
		name string
		tx   model.Transaction
		want []string
	}{
		{
			name: "TUG 3/4 includes internal recipient stage",
			tx: model.Transaction{
				DocType:             "TUG3_4_PENERIMAAN",
				Tug9WorkflowVersion: &version,
			},
			want: []string{"warehouse_head", "inspector", "recipient", "approval"},
		},
		{
			name: "TUG 8 excludes external recipient",
			tx: model.Transaction{
				DocType:             "TUG8_MUTASI_KELUAR",
				Tug8WorkflowVersion: &version,
			},
			want: []string{"warehouse_head", "inspector", "approval"},
		},
		{
			name: "TUG 9 excludes external recipient",
			tx: model.Transaction{
				DocType:             "TUG9_PEMAKAIAN",
				Tug9WorkflowVersion: &version,
			},
			want: []string{"warehouse_head", "inspector", "approval"},
		},
		{
			name: "TUG 10 follows its own stage order",
			tx: model.Transaction{
				DocType:              "TUG10_RETURN",
				Tug10WorkflowVersion: &version,
			},
			want: []string{"inspector", "warehouse_head", "approval"},
		},
		{
			name: "unsupported workflow has no auto-sign stages",
			tx: model.Transaction{
				DocType:             "TUG9_PEMAKAIAN",
				Tug9WorkflowVersion: int16Pointer(1),
			},
			want: nil,
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			got := creatorAutoSignatureStages(&test.tx)
			gotNames := make([]string, 0, len(got))
			for _, stage := range got {
				gotNames = append(gotNames, stage.Name)
			}
			if len(gotNames) != len(test.want) {
				t.Fatalf("creatorAutoSignatureStages() = %v; want %v", gotNames, test.want)
			}
			for index := range gotNames {
				if gotNames[index] != test.want[index] {
					t.Fatalf("creatorAutoSignatureStages() = %v; want %v", gotNames, test.want)
				}
			}
		})
	}
}

func int16Pointer(value int16) *int16 {
	return &value
}
