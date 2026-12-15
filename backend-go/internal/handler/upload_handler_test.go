package handler

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"letsgo-backend-go/pkg/storage"

	"github.com/gin-gonic/gin"
)

func TestServeFileResolvesExistingUploadURL(t *testing.T) {
	storage.SetGoogleDriveStore(nil)
	storage.SetSupabaseStorageStore(nil)
	storage.SetLocalStorageRoot(t.TempDir())
	t.Cleanup(func() {
		storage.SetLocalStorageRoot("uploads")
	})
	if err := storage.EnsureDirs(); err != nil {
		t.Fatalf("EnsureDirs() error = %v", err)
	}

	reference := storage.DocumentReference("transaction-1", "report.pdf")
	path := storage.LocalPath(reference)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("create upload directory: %v", err)
	}
	const contents = "%PDF-test"
	if err := os.WriteFile(path, []byte(contents), 0o600); err != nil {
		t.Fatalf("write test upload: %v", err)
	}

	gin.SetMode(gin.TestMode)
	router := gin.New()
	router.GET("/uploads/*path", NewUploadHandler().ServeFile)
	response := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/uploads/documents/transaction-1/report.pdf", nil)
	router.ServeHTTP(response, request)

	if response.Code != http.StatusOK {
		t.Fatalf("ServeFile() status = %d, want %d; body = %s", response.Code, http.StatusOK, response.Body.String())
	}
	if got := response.Body.String(); got != contents {
		t.Fatalf("ServeFile() body = %q, want %q", got, contents)
	}
	if got := response.Header().Get("Content-Type"); got != "application/pdf" {
		t.Fatalf("ServeFile() Content-Type = %q, want application/pdf", got)
	}
}

func TestServeFileReturnsNotFoundForMissingSupabaseObject(t *testing.T) {
	server := httptest.NewServer(http.NotFoundHandler())
	defer server.Close()
	store, err := storage.NewSupabaseStorageStore(storage.SupabaseStorageConfig{
		URL:        server.URL,
		ServiceKey: "test-key",
		Bucket:     "letsgo-files",
	})
	if err != nil {
		t.Fatalf("NewSupabaseStorageStore() error = %v", err)
	}
	storage.SetGoogleDriveStore(nil)
	storage.SetSupabaseStorageStore(store)
	t.Cleanup(func() {
		storage.SetSupabaseStorageStore(nil)
	})

	gin.SetMode(gin.TestMode)
	router := gin.New()
	router.GET("/uploads/*path", NewUploadHandler().ServeFile)
	response := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/uploads/documents/transaction-1/missing.pdf", nil)
	router.ServeHTTP(response, request)

	if response.Code != http.StatusNotFound {
		t.Fatalf("ServeFile() status = %d, want %d", response.Code, http.StatusNotFound)
	}
}
