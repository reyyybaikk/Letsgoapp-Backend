package storage

import (
	"context"
	"encoding/json"
	"io"
	"mime"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestSupabaseStorageUploadDownloadAndDelete(t *testing.T) {
	const serviceKey = "test-service-role-key"
	const reference = "storage://transaction-inspection/transaction-1/photo test.jpg"
	const fileContents = "photo bytes"
	objectExists := false

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("apikey") != serviceKey ||
			r.Header.Get("Authorization") != "Bearer "+serviceKey {
			t.Errorf("missing Supabase service authorization headers")
		}

		switch {
		case r.Method == http.MethodPost &&
			r.URL.Path == "/storage/v1/object/transaction-inspection/transaction-1/photo test.jpg":
			if r.Header.Get("Content-Type") != "image/jpeg" {
				t.Errorf("upload Content-Type = %q, want image/jpeg", r.Header.Get("Content-Type"))
			}
			if r.Header.Get("x-upsert") != "true" {
				t.Errorf("upload x-upsert = %q, want true", r.Header.Get("x-upsert"))
			}
			data, err := io.ReadAll(r.Body)
			if err != nil {
				t.Errorf("read upload body: %v", err)
			}
			if string(data) != fileContents {
				t.Errorf("uploaded content = %q, want %q", data, fileContents)
			}
			objectExists = true
			w.WriteHeader(http.StatusOK)
		case r.Method == http.MethodGet &&
			r.URL.Path == "/storage/v1/object/transaction-inspection/transaction-1/photo test.jpg":
			if !objectExists {
				http.NotFound(w, r)
				return
			}
			w.Header().Set("Content-Type", "image/jpeg")
			_, _ = io.WriteString(w, fileContents)
		case r.Method == http.MethodDelete && r.URL.Path == "/storage/v1/object/transaction-inspection":
			var request struct {
				Prefixes []string `json:"prefixes"`
			}
			if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
				t.Errorf("decode delete request: %v", err)
			}
			if len(request.Prefixes) != 1 ||
				request.Prefixes[0] != "transaction-1/photo test.jpg" {
				t.Errorf("delete prefixes = %#v", request.Prefixes)
			}
			objectExists = false
			w.WriteHeader(http.StatusOK)
		default:
			http.Error(w, "unexpected request", http.StatusNotFound)
		}
	}))
	defer server.Close()

	store, err := NewSupabaseStorageStore(SupabaseStorageConfig{
		URL:        server.URL,
		ServiceKey: serviceKey,
	})
	if err != nil {
		t.Fatalf("NewSupabaseStorageStore() error = %v", err)
	}

	if _, err := store.UploadFile(context.Background(), reference, "photo test.jpg", "image/jpeg", strings.NewReader(fileContents)); err != nil {
		t.Fatalf("UploadFile() error = %v", err)
	}
	data, file, err := store.DownloadReference(context.Background(), reference)
	if err != nil {
		t.Fatalf("DownloadReference() error = %v", err)
	}
	if string(data) != fileContents {
		t.Errorf("downloaded content = %q, want %q", data, fileContents)
	}
	if file.Name != "photo test.jpg" || file.MimeType != "image/jpeg" {
		t.Errorf("downloaded file metadata = %#v", file)
	}
	if err := store.DeleteReference(context.Background(), reference); err != nil {
		t.Fatalf("DeleteReference() error = %v", err)
	}
}

func TestSupabaseStorageMissingObjectIsRecognized(t *testing.T) {
	server := httptest.NewServer(http.NotFoundHandler())
	defer server.Close()
	store, err := NewSupabaseStorageStore(SupabaseStorageConfig{
		URL:        server.URL,
		ServiceKey: "test-key",
	})
	if err != nil {
		t.Fatalf("NewSupabaseStorageStore() error = %v", err)
	}
	_, _, err = store.DownloadReference(context.Background(), DocumentReference("transaction-1", "report.pdf"))
	if err != ErrSupabaseObjectNotFound {
		t.Fatalf("DownloadReference() error = %v, want ErrSupabaseObjectNotFound", err)
	}
}

func TestSupabaseObjectLocationMapsReferencesToExistingBuckets(t *testing.T) {
	tests := []struct {
		reference string
		bucket    string
		object    string
	}{
		{
			reference: DocumentReference("transaction-1", "report.pdf"),
			bucket:    "transaction-documents",
			object:    "transaction-1/report.pdf",
		},
		{
			reference: SignatureReference("transaction-1", "approval.png"),
			bucket:    "transaction-signatures",
			object:    "transaction-1/approval.png",
		},
		{
			reference: InspectionReference("transaction-1", "photo.webp"),
			bucket:    "transaction-inspection",
			object:    "transaction-1/photo.webp",
		},
	}
	for _, test := range tests {
		bucket, object, err := supabaseObjectLocation(test.reference)
		if err != nil {
			t.Errorf("supabaseObjectLocation(%q) error = %v", test.reference, err)
			continue
		}
		if bucket != test.bucket || object != test.object {
			t.Errorf("supabaseObjectLocation(%q) = (%q, %q), want (%q, %q)",
				test.reference, bucket, object, test.bucket, test.object)
		}
	}
}

func TestSupabaseObjectLocationRejectsUnsafeReferences(t *testing.T) {
	for _, reference := range []string{
		"storage://transaction-documents/../secret.pdf",
		"storage://transaction-inspection/transaction-1/",
		"storage://unknown/transaction-1/photo.jpg",
	} {
		if _, _, err := supabaseObjectLocation(reference); err == nil {
			t.Errorf("supabaseObjectLocation(%q) error = nil, want error", reference)
		}
	}
}

func TestSupabaseUploadInfersContentTypeFromFilename(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if got := r.Header.Get("Content-Type"); got != mime.TypeByExtension(".pdf") {
			t.Errorf("Content-Type = %q, want %q", got, mime.TypeByExtension(".pdf"))
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()
	store, err := NewSupabaseStorageStore(SupabaseStorageConfig{
		URL:        server.URL,
		ServiceKey: "test-key",
	})
	if err != nil {
		t.Fatalf("NewSupabaseStorageStore() error = %v", err)
	}
	if _, err := store.UploadFile(
		context.Background(),
		DocumentReference("transaction-1", "report.pdf"),
		"report.pdf",
		"",
		strings.NewReader("pdf"),
	); err != nil {
		t.Fatalf("UploadFile() error = %v", err)
	}
}
