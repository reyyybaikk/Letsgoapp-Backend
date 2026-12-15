// Package storage memusatkan konvensi penyimpanan berkas LetsGo.
//
// Aplikasi menyimpan referensi berformat `storage://<bucket>/<path>` di kolom
// database (agar kompatibel dengan RPC Postgres yang memvalidasi pola tersebut).
// Berkas persisten disimpan di object storage dan disajikan melalui rute API
// /uploads; filesystem lokal hanya menjadi fallback untuk pengembangan.
//
// Package ini menerjemahkan referensi tersebut menjadi URL publik yang dapat
// langsung dipakai klien Android.
package storage

import (
	"context"
	"errors"
	"fmt"
	"mime"
	"os"
	pathutil "path"
	"path/filepath"
	"strings"
	"sync"
)

const (
	// Prefix referensi yang disimpan di kolom database.
	RefSignature  = "storage://transaction-signatures/"
	RefDocument   = "storage://transaction-documents/"
	RefInspection = "storage://transaction-inspection/"

	// Lokasi sementara yang dipakai sebelum file diunggah ke penyimpanan persisten.
	defaultLocalRoot = "uploads"
)

var (
	localStorageRoot = defaultLocalRoot
	DirSignature     = filepath.Join(localStorageRoot, "signatures")
	DirDocument      = filepath.Join(localStorageRoot, "documents")
	DirInspection    = filepath.Join(localStorageRoot, "inspections")
	supabaseStoreMu  sync.RWMutex
	defaultSupabase  *SupabaseStorageStore
)

func SetSupabaseStorageStore(store *SupabaseStorageStore) {
	supabaseStoreMu.Lock()
	defer supabaseStoreMu.Unlock()
	defaultSupabase = store
	if store != nil {
		SetLocalStorageRoot(filepath.Join(os.TempDir(), "letsgo-uploads"))
	}
}

func supabaseStorageStore() *SupabaseStorageStore {
	supabaseStoreMu.RLock()
	defer supabaseStoreMu.RUnlock()
	return defaultSupabase
}

func CloudStorageEnabled() bool {
	return supabaseStorageStore() != nil || driveStore() != nil
}

// DriveEnabled is kept for compatibility with code that used this as the
// persistent-storage check before Supabase Storage was added.
func DriveEnabled() bool {
	return CloudStorageEnabled()
}

// AllDirs mengembalikan seluruh direktori yang harus ada saat startup.
func AllDirs() []string {
	return []string{DirSignature, DirDocument, DirInspection}
}

// EnsureDirs membuat seluruh direktori unggahan bila belum ada.
// Dipanggil sekali saat server start agar penyimpanan berkas tidak pernah
// gagal hanya karena direktori belum dibuat.
func EnsureDirs() error {
	for _, dir := range AllDirs() {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return fmt.Errorf("gagal membuat direktori %s: %w", dir, err)
		}
	}
	return nil
}

// SignatureReference membentuk referensi tanda tangan sesuai pola yang
// divalidasi oleh RPC record_transaction_signature / record_tug9_signature.
func SignatureReference(transactionID, filename string) string {
	return RefSignature + transactionID + "/" + filename
}

// DocumentReference membentuk referensi dokumen PDF resmi.
func DocumentReference(transactionID, filename string) string {
	return RefDocument + transactionID + "/" + filename
}

// InspectionReference membentuk referensi foto inspeksi.
func InspectionReference(transactionID, filename string) string {
	return RefInspection + transactionID + "/" + filename
}

// LocalPath mengubah referensi storage:// menjadi path fisik di disk.
// Mengembalikan string kosong bila referensi tidak dikenali.
func LocalPath(reference string) string {
	var dir, relative string
	switch {
	case strings.HasPrefix(reference, RefSignature):
		dir, relative = DirSignature, strings.TrimPrefix(reference, RefSignature)
	case strings.HasPrefix(reference, RefDocument):
		dir, relative = DirDocument, strings.TrimPrefix(reference, RefDocument)
	case strings.HasPrefix(reference, RefInspection):
		dir, relative = DirInspection, strings.TrimPrefix(reference, RefInspection)
	default:
		return ""
	}
	clean := filepath.Clean(relative)
	if clean == "." || clean == ".." || strings.HasPrefix(clean, ".."+string(filepath.Separator)) || filepath.IsAbs(clean) {
		return ""
	}
	return filepath.Join(dir, clean)
}

// SignedURL mengubah referensi storage:// menjadi URL absolut yang dapat
// dibuka perangkat Android. Nilai yang sudah berupa URL http/https atau yang
// tidak dikenali dikembalikan apa adanya agar aman terhadap data lama.
func SignedURL(reference, baseURL string) string {
	if reference == "" {
		return ""
	}
	if strings.HasPrefix(reference, "http://") || strings.HasPrefix(reference, "https://") {
		return reference
	}

	var rel string
	switch {
	case strings.HasPrefix(reference, RefSignature):
		rel = "uploads/signatures/" + strings.TrimPrefix(reference, RefSignature)
	case strings.HasPrefix(reference, RefDocument):
		rel = "uploads/documents/" + strings.TrimPrefix(reference, RefDocument)
	case strings.HasPrefix(reference, RefInspection):
		rel = "uploads/inspections/" + strings.TrimPrefix(reference, RefInspection)
	default:
		return reference
	}

	return strings.TrimRight(baseURL, "/") + "/" + rel
}

// SignedURLPtr adalah varian SignedURL untuk kolom bertipe *string.
func SignedURLPtr(reference *string, baseURL string) *string {
	if reference == nil || *reference == "" {
		return nil
	}
	out := SignedURL(*reference, baseURL)
	if out == "" {
		return nil
	}
	return &out
}

func SetLocalStorageRoot(root string) {
	root = strings.TrimSpace(root)
	if root == "" {
		root = defaultLocalRoot
	}
	localStorageRoot = root
	DirSignature = filepath.Join(root, "signatures")
	DirDocument = filepath.Join(root, "documents")
	DirInspection = filepath.Join(root, "inspections")
}

func localRoot() string {
	return localStorageRoot
}

func DownloadToTemp(ctx context.Context, reference string) (string, func(), error) {
	return Materialize(ctx, reference)
}

func ReferenceFromUploadPath(rawPath string) (string, bool) {
	rawPath = strings.ReplaceAll(strings.TrimSpace(rawPath), "\\", "/")
	for _, part := range strings.Split(rawPath, "/") {
		if part == ".." {
			return "", false
		}
	}
	clean := pathutil.Clean("/" + rawPath)
	switch {
	case strings.HasPrefix(clean, "/signatures/"):
		return RefSignature + strings.TrimPrefix(clean, "/signatures/"), true
	case strings.HasPrefix(clean, "/documents/"):
		return RefDocument + strings.TrimPrefix(clean, "/documents/"), true
	case strings.HasPrefix(clean, "/inspections/"):
		return RefInspection + strings.TrimPrefix(clean, "/inspections/"), true
	default:
		if !strings.Contains(strings.TrimPrefix(clean, "/"), "/") &&
			strings.TrimPrefix(clean, "/") != "" && strings.TrimPrefix(clean, "/") != "." {
			return RefInspection + "legacy/" + strings.TrimPrefix(clean, "/"), true
		}
		return "", false
	}
}

func ReadFile(ctx context.Context, reference string) ([]byte, string, error) {
	if normalized, ok := normalizeReference(reference); ok {
		reference = normalized
	}
	if store := supabaseStorageStore(); store != nil {
		data, file, err := store.DownloadReference(ctx, reference)
		if err != nil {
			if !errors.Is(err, ErrSupabaseObjectNotFound) {
				return nil, "", err
			}
			if legacyStore := driveStore(); legacyStore != nil {
				legacyData, legacyFile, legacyErr := legacyStore.DownloadReference(ctx, reference)
				if legacyErr != nil {
					return nil, "", legacyErr
				}
				data = legacyData
				file = legacyFile
			} else {
				return nil, "", err
			}
		}
		if file.MimeType == "" {
			file.MimeType = mime.TypeByExtension(filepath.Ext(file.Name))
		}
		return data, file.MimeType, nil
	}
	if store := driveStore(); store != nil {
		data, file, err := store.DownloadReference(ctx, reference)
		if err != nil {
			return nil, "", err
		}
		if file.MimeType == "" {
			file.MimeType = mime.TypeByExtension(filepath.Ext(file.Name))
		}
		return data, file.MimeType, nil
	}
	path := LocalPath(reference)
	if path == "" {
		return nil, "", fmt.Errorf("unsupported storage reference")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, "", err
	}
	return data, mime.TypeByExtension(filepath.Ext(path)), nil
}

func normalizeReference(reference string) (string, bool) {
	if strings.HasPrefix(reference, RefSignature) ||
		strings.HasPrefix(reference, RefDocument) ||
		strings.HasPrefix(reference, RefInspection) {
		return reference, true
	}
	if strings.HasPrefix(reference, "/uploads/") {
		return ReferenceFromUploadPath(strings.TrimPrefix(reference, "/uploads/"))
	}
	if strings.HasPrefix(reference, "uploads/") {
		return ReferenceFromUploadPath(strings.TrimPrefix(reference, "uploads/"))
	}
	return "", false
}
