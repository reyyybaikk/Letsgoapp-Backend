package storage

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
)

func TestGoogleDriveUploadAndMaterializeByStorageReference(t *testing.T) {
	const fileID = "file-123"
	const reference = "storage://transaction-inspection/transaction-1/photo.jpg"
	fileContents := []byte("test image bytes")
	var uploadedMetadata map[string]interface{}
	uploaded := false

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/drive/v3/files":
			if r.URL.Query().Get("q") == "" {
				t.Error("file lookup is missing the Drive query")
			}
			if uploaded {
				_, _ = io.WriteString(w, `{"files":[{"id":"file-123","name":"photo.jpg","mimeType":"image/jpeg"}]}`)
			} else {
				_, _ = io.WriteString(w, `{"files":[]}`)
			}
		case r.Method == http.MethodGet && r.URL.Path == "/drive/v3/files/"+fileID && r.URL.Query().Get("alt") == "media":
			w.Header().Set("Content-Type", "image/jpeg")
			_, _ = w.Write(fileContents)
		case r.Method == http.MethodGet && r.URL.Path == "/drive/v3/files/"+fileID:
			_, _ = io.WriteString(w, `{"id":"file-123","name":"photo.jpg","mimeType":"image/jpeg"}`)
		case r.Method == http.MethodPost && r.URL.Path == "/upload/drive/v3/files":
			mediaType, params, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
			if err != nil || mediaType != "multipart/related" || params["boundary"] == "" {
				t.Errorf("upload Content-Type = %q, err = %v; want multipart/related with boundary", r.Header.Get("Content-Type"), err)
				http.Error(w, "bad multipart", http.StatusBadRequest)
				return
			}
			reader := multipart.NewReader(r.Body, params["boundary"])
			metadataPart, err := reader.NextPart()
			if err != nil {
				t.Errorf("read metadata part: %v", err)
				http.Error(w, "missing metadata", http.StatusBadRequest)
				return
			}
			if metadataPart.Header.Get("Content-Type") != "application/json; charset=UTF-8" {
				t.Errorf("metadata Content-Type = %q", metadataPart.Header.Get("Content-Type"))
			}
			metadataBytes, err := io.ReadAll(metadataPart)
			if err != nil {
				t.Errorf("read metadata: %v", err)
				http.Error(w, "bad metadata", http.StatusBadRequest)
				return
			}
			if err := json.Unmarshal(metadataBytes, &uploadedMetadata); err != nil {
				t.Errorf("decode metadata: %v", err)
				http.Error(w, "bad metadata", http.StatusBadRequest)
				return
			}
			media, err := reader.NextPart()
			if err != nil {
				t.Errorf("read media part: %v", err)
				http.Error(w, "missing media", http.StatusBadRequest)
				return
			}
			if media.Header.Get("Content-Type") != "image/jpeg" {
				t.Errorf("media Content-Type = %q", media.Header.Get("Content-Type"))
			}
			mediaBytes, err := io.ReadAll(media)
			if err != nil {
				t.Errorf("read media: %v", err)
			}
			if string(mediaBytes) != string(fileContents) {
				t.Errorf("uploaded bytes = %q, want %q", mediaBytes, fileContents)
			}
			if _, err := reader.NextPart(); err != io.EOF {
				t.Errorf("unexpected extra multipart part, err = %v", err)
			}
			uploaded = true
			_, _ = io.WriteString(w, `{"id":"file-123"}`)
		case r.Method == http.MethodDelete && r.URL.Path == "/drive/v3/files/"+fileID:
			w.WriteHeader(http.StatusNoContent)
		default:
			http.Error(w, fmt.Sprintf("unexpected request %s %s", r.Method, r.URL.String()), http.StatusNotFound)
		}
	}))
	defer server.Close()

	store := &GoogleDriveStore{
		client:    server.Client(),
		folderID:  "folder-1",
		filesURL:  server.URL + "/drive/v3/files",
		uploadURL: server.URL + "/upload/drive/v3/files",
	}
	SetGoogleDriveStore(store)
	SetLocalStorageRoot(t.TempDir())
	t.Cleanup(func() {
		SetGoogleDriveStore(nil)
		SetSupabaseStorageStore(nil)
		SetLocalStorageRoot(defaultLocalRoot)
	})

	createdID, err := store.UploadFile(context.Background(), reference, "photo.jpg", "image/jpeg", strings.NewReader(string(fileContents)))
	if err != nil {
		t.Fatalf("UploadFile() error = %v", err)
	}
	if createdID != fileID {
		t.Fatalf("UploadFile() ID = %q, want %q", createdID, fileID)
	}
	if uploadedMetadata["name"] != "photo.jpg" {
		t.Fatalf("uploaded name = %#v", uploadedMetadata["name"])
	}
	properties, ok := uploadedMetadata["appProperties"].(map[string]interface{})
	if !ok || properties[driveRefProperty] != storageReferenceHash(reference) {
		t.Fatalf("uploaded appProperties = %#v", uploadedMetadata["appProperties"])
	}

	path, cleanup, err := DownloadToTemp(context.Background(), reference)
	if err != nil {
		t.Fatalf("DownloadToTemp() error = %v", err)
	}
	defer cleanup()
	got, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read downloaded file: %v", err)
	}
	if string(got) != string(fileContents) {
		t.Fatalf("downloaded bytes = %q, want %q", got, fileContents)
	}

	if err := store.DeleteReference(context.Background(), reference); err != nil {
		t.Fatalf("DeleteReference() error = %v", err)
	}
}

func TestReferenceFromUploadPath(t *testing.T) {
	tests := []struct {
		path string
		want string
		ok   bool
	}{
		{path: "/signatures/transaction-1/signature.png", want: RefSignature + "transaction-1/signature.png", ok: true},
		{path: "/documents/transaction-1/document.pdf", want: RefDocument + "transaction-1/document.pdf", ok: true},
		{path: "/inspections/transaction-1/photo.jpg", want: RefInspection + "transaction-1/photo.jpg", ok: true},
		{path: "/upload_123.pdf", want: RefInspection + "legacy/upload_123.pdf", ok: true},
		{path: "/../../secrets.txt", ok: false},
	}
	for _, test := range tests {
		got, ok := ReferenceFromUploadPath(test.path)
		if got != test.want || ok != test.ok {
			t.Errorf("ReferenceFromUploadPath(%q) = (%q, %t), want (%q, %t)", test.path, got, ok, test.want, test.ok)
		}
	}
}

func TestSignedURLKeepsExistingPublicUploadShape(t *testing.T) {
	reference := DocumentReference("transaction-1", "report.pdf")
	got := SignedURL(reference, "https://api.example.test/")
	want := "https://api.example.test/uploads/documents/transaction-1/report.pdf"
	if got != want {
		t.Fatalf("SignedURL() = %q, want %q", got, want)
	}
	if _, err := url.ParseRequestURI(got); err != nil {
		t.Fatalf("SignedURL() returned invalid URL: %v", err)
	}
}
