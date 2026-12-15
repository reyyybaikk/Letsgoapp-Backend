package main

import (
	"path/filepath"
	"testing"

	"letsgo-backend-go/pkg/storage"
)

func TestStorageReferenceMapsUploadsDirectories(t *testing.T) {
	root := filepath.Clean(`C:\existing\uploads`)
	tests := []struct {
		path string
		want string
	}{
		{path: filepath.Join(root, "signatures", "tx-1", "signed.png"), want: storage.RefSignature + "tx-1/signed.png"},
		{path: filepath.Join(root, "documents", "tx-1", "report.pdf"), want: storage.RefDocument + "tx-1/report.pdf"},
		{path: filepath.Join(root, "inspections", "tx-1", "photo.jpg"), want: storage.RefInspection + "tx-1/photo.jpg"},
		{path: filepath.Join(root, "upload_123.pdf"), want: storage.RefInspection + "legacy/upload_123.pdf"},
	}
	for _, test := range tests {
		got, err := storageReference(root, test.path)
		if err != nil {
			t.Errorf("storageReference(%q) error = %v", test.path, err)
			continue
		}
		if got != test.want {
			t.Errorf("storageReference(%q) = %q, want %q", test.path, got, test.want)
		}
	}
}
