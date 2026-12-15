package storage

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/textproto"

	"github.com/google/uuid"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"golang.org/x/oauth2"
	"golang.org/x/oauth2/google"
)

const (
	driveFilesURL    = "https://www.googleapis.com/drive/v3/files"
	driveUploadURL   = "https://www.googleapis.com/upload/drive/v3/files"
	driveRefProperty = "letsgo_storage_ref"
)

var ErrDriveFileNotFound = errors.New("Google Drive file not found for storage reference")

type GoogleDriveConfig struct {
	ClientID     string
	ClientSecret string
	RefreshToken string
	FolderID     string
}

type GoogleDriveStore struct {
	client    *http.Client
	folderID  string
	filesURL  string
	uploadURL string
}

var (
	defaultDriveMu sync.RWMutex
	defaultDrive   *GoogleDriveStore
)

func NewGoogleDriveStore(ctx context.Context, cfg GoogleDriveConfig) (*GoogleDriveStore, error) {
	if strings.TrimSpace(cfg.ClientID) == "" ||
		strings.TrimSpace(cfg.ClientSecret) == "" ||
		strings.TrimSpace(cfg.RefreshToken) == "" ||
		strings.TrimSpace(cfg.FolderID) == "" {
		return nil, fmt.Errorf("Google Drive OAuth client, refresh token, and folder ID are required")
	}

	oauthConfig := &oauth2.Config{
		ClientID:     cfg.ClientID,
		ClientSecret: cfg.ClientSecret,
		Scopes:       []string{driveFileScope},
		Endpoint:     google.Endpoint,
	}
	tokenSource := oauthConfig.TokenSource(ctx, &oauth2.Token{RefreshToken: cfg.RefreshToken})
	return &GoogleDriveStore{
		client:    oauth2.NewClient(ctx, tokenSource),
		folderID:  cfg.FolderID,
		filesURL:  driveFilesURL,
		uploadURL: driveUploadURL,
	}, nil
}

const driveFileScope = "https://www.googleapis.com/auth/drive"

func SetGoogleDriveStore(store *GoogleDriveStore) {
	defaultDriveMu.Lock()
	defer defaultDriveMu.Unlock()
	defaultDrive = store
	if store != nil {
		SetLocalStorageRoot(filepath.Join(os.TempDir(), "letsgo-uploads"))
	}
}

func driveStore() *GoogleDriveStore {
	defaultDriveMu.RLock()
	defer defaultDriveMu.RUnlock()
	return defaultDrive
}

func (s *GoogleDriveStore) UploadFile(ctx context.Context, reference, filename, contentType string, source io.Reader) (string, error) {
	if strings.TrimSpace(reference) == "" {
		return "", fmt.Errorf("storage reference is required")
	}
	if fileID, err := s.findFileID(ctx, reference); err == nil {
		return fileID, nil
	} else if !errors.Is(err, ErrDriveFileNotFound) {
		return "", err
	}

	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	metadata, err := json.Marshal(map[string]interface{}{
		"name":          filename,
		"parents":       []string{s.folderID},
		"appProperties": map[string]string{driveRefProperty: storageReferenceHash(reference)},
	})
	if err != nil {
		return "", fmt.Errorf("encode Google Drive file metadata: %w", err)
	}
	metadataHeader := make(textproto.MIMEHeader)
	metadataHeader.Set("Content-Type", "application/json; charset=UTF-8")
	metadataPart, err := writer.CreatePart(metadataHeader)
	if err != nil {
		return "", fmt.Errorf("create Google Drive metadata part: %w", err)
	}
	if _, err := metadataPart.Write(metadata); err != nil {
		return "", fmt.Errorf("write Google Drive file metadata: %w", err)
	}
	mediaHeader := make(textproto.MIMEHeader)
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	mediaHeader.Set("Content-Type", contentType)
	part, err := writer.CreatePart(mediaHeader)
	if err != nil {
		return "", fmt.Errorf("create Google Drive upload part: %w", err)
	}
	if _, err := io.Copy(part, source); err != nil {
		return "", fmt.Errorf("copy file into Google Drive upload: %w", err)
	}
	if err := writer.Close(); err != nil {
		return "", fmt.Errorf("finish Google Drive upload body: %w", err)
	}

	endpoint := s.uploadURL + "?uploadType=multipart&fields=id"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, &body)
	if err != nil {
		return "", fmt.Errorf("create Google Drive upload request: %w", err)
	}
	req.Header.Set("Content-Type", mime.FormatMediaType("multipart/related", map[string]string{
		"boundary": writer.Boundary(),
	}))

	var response struct {
		ID string `json:"id"`
	}
	if err := s.doJSON(req, &response); err != nil {
		return "", fmt.Errorf("upload file to Google Drive: %w", err)
	}
	if response.ID == "" {
		return "", fmt.Errorf("Google Drive upload returned an empty file ID")
	}
	return response.ID, nil
}

func (s *GoogleDriveStore) FindFile(ctx context.Context, reference string) (DriveFile, error) {
	return s.findFile(ctx, reference)
}

type DriveFile struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	MimeType string `json:"mimeType"`
}

func (s *GoogleDriveStore) findFileID(ctx context.Context, reference string) (string, error) {
	file, err := s.findFile(ctx, reference)
	if err != nil {
		return "", err
	}
	return file.ID, nil
}

func (s *GoogleDriveStore) findFile(ctx context.Context, reference string) (DriveFile, error) {
	query := fmt.Sprintf(
		"appProperties has { key='%s' and value='%s' } and '%s' in parents and trashed=false",
		driveRefProperty,
		storageReferenceHash(reference),
		s.folderID,
	)
	endpoint := s.filesURL + "?" + url.Values{
		"q":      []string{query},
		"fields": []string{"files(id,name,mimeType)"},
		"spaces": []string{"drive"},
	}.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return DriveFile{}, fmt.Errorf("create Google Drive lookup request: %w", err)
	}
	var response struct {
		Files []DriveFile `json:"files"`
	}
	if err := s.doJSON(req, &response); err != nil {
		return DriveFile{}, fmt.Errorf("find Google Drive file: %w", err)
	}
	switch len(response.Files) {
	case 0:
		return DriveFile{}, ErrDriveFileNotFound
	case 1:
		return response.Files[0], nil
	default:
		return DriveFile{}, fmt.Errorf("multiple Google Drive files match one storage reference")
	}
}

func (s *GoogleDriveStore) getFileMetadata(ctx context.Context, fileID string) (DriveFile, error) {
	if !validDriveFileID(fileID) {
		return DriveFile{}, fmt.Errorf("invalid Google Drive file ID")
	}
	endpoint := s.filesURL + "/" + url.PathEscape(fileID) + "?fields=id,name,mimeType"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return DriveFile{}, fmt.Errorf("create Google Drive metadata request: %w", err)
	}
	var file DriveFile
	if err := s.doJSON(req, &file); err != nil {
		return DriveFile{}, fmt.Errorf("get Google Drive file metadata: %w", err)
	}
	return file, nil
}

func (s *GoogleDriveStore) DownloadFile(ctx context.Context, fileID string) ([]byte, error) {
	if !validDriveFileID(fileID) {
		return nil, fmt.Errorf("invalid Google Drive file ID")
	}
	endpoint := s.filesURL + "/" + url.PathEscape(fileID) + "?alt=media"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, fmt.Errorf("create Google Drive download request: %w", err)
	}
	response, err := s.client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("download file from Google Drive: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode < http.StatusOK || response.StatusCode >= http.StatusMultipleChoices {
		return nil, readDriveError(response)
	}
	data, err := io.ReadAll(response.Body)
	if err != nil {
		return nil, fmt.Errorf("read Google Drive download response: %w", err)
	}
	return data, nil
}

func (s *GoogleDriveStore) DownloadReference(ctx context.Context, reference string) ([]byte, DriveFile, error) {
	file, err := s.FindFile(ctx, reference)
	if err != nil {
		return nil, DriveFile{}, err
	}
	data, err := s.DownloadFile(ctx, file.ID)
	if err != nil {
		return nil, DriveFile{}, err
	}
	return data, file, nil
}

func (s *GoogleDriveStore) ValidateFolder(ctx context.Context) error {
	folder, err := s.getFileMetadata(ctx, s.folderID)
	if err != nil {
		return fmt.Errorf("access configured Google Drive folder: %w", err)
	}
	if folder.MimeType != "application/vnd.google-apps.folder" {
		return fmt.Errorf("configured Google Drive folder ID is not a folder")
	}
	return nil
}

func (s *GoogleDriveStore) DeleteFile(ctx context.Context, fileID string) error {
	if !validDriveFileID(fileID) {
		return fmt.Errorf("invalid Google Drive file ID")
	}
	return s.deleteFile(ctx, fileID)
}

func (s *GoogleDriveStore) deleteFile(ctx context.Context, fileID string) error {
	endpoint := s.filesURL + "/" + url.PathEscape(fileID)
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, endpoint, nil)
	if err != nil {
		return fmt.Errorf("create Google Drive delete request: %w", err)
	}
	response, err := s.client.Do(req)
	if err != nil {
		return fmt.Errorf("delete Google Drive file: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode < http.StatusOK || response.StatusCode >= http.StatusMultipleChoices {
		return readDriveError(response)
	}
	return nil
}

func (s *GoogleDriveStore) DeleteReference(ctx context.Context, reference string) error {
	fileID, err := s.findFileID(ctx, reference)
	if errors.Is(err, ErrDriveFileNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	return s.DeleteFile(ctx, fileID)
}

func (s *GoogleDriveStore) doJSON(req *http.Request, destination interface{}) error {
	response, err := s.client.Do(req)
	if err != nil {
		return fmt.Errorf("Google Drive API request failed: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode < http.StatusOK || response.StatusCode >= http.StatusMultipleChoices {
		return readDriveError(response)
	}
	if destination == nil {
		return nil
	}
	if err := json.NewDecoder(response.Body).Decode(destination); err != nil {
		return fmt.Errorf("decode Google Drive API response: %w", err)
	}
	return nil
}

func readDriveError(response *http.Response) error {
	body, err := io.ReadAll(io.LimitReader(response.Body, 4096))
	if err != nil {
		return fmt.Errorf("Google Drive returned HTTP %d and the error response could not be read: %w", response.StatusCode, err)
	}
	message := strings.TrimSpace(string(body))
	if message == "" {
		message = http.StatusText(response.StatusCode)
	}
	return fmt.Errorf("Google Drive returned HTTP %d: %s", response.StatusCode, message)
}

func uploadFile(ctx context.Context, reference, path, contentType string) (string, error) {
	if store := supabaseStorageStore(); store != nil {
		file, err := os.Open(path)
		if err != nil {
			return "", fmt.Errorf("open local file for Supabase Storage upload: %w", err)
		}
		defer file.Close()
		if _, err := store.UploadFile(ctx, reference, filepath.Base(path), contentType, file); err != nil {
			return "", err
		}
		return reference, nil
	}
	store := driveStore()
	if store == nil {
		return reference, nil
	}
	file, err := os.Open(path)
	if err != nil {
		return "", fmt.Errorf("open local file for Google Drive upload: %w", err)
	}
	defer file.Close()

	filename := filepath.Base(path)
	_, err = store.UploadFile(ctx, reference, filename, contentType, file)
	if err != nil {
		return "", err
	}
	return reference, nil
}

func UploadFile(ctx context.Context, reference, path, contentType string) (string, error) {
	return uploadFile(ctx, reference, path, contentType)
}

func uploadBytes(ctx context.Context, reference, filename, contentType string, data []byte) (string, error) {
	if store := supabaseStorageStore(); store != nil {
		if _, err := store.UploadFile(ctx, reference, filename, contentType, bytes.NewReader(data)); err != nil {
			return "", err
		}
		return reference, nil
	}
	store := driveStore()
	if store != nil {
		_, err := store.UploadFile(ctx, reference, filename, contentType, bytes.NewReader(data))
		if err != nil {
			return "", err
		}
		return reference, nil
	}

	path := LocalPath(reference)
	if path == "" {
		return "", fmt.Errorf("unsupported local storage reference")
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return "", fmt.Errorf("create local storage directory: %w", err)
	}
	if err := os.WriteFile(path, data, 0o600); err != nil {
		return "", fmt.Errorf("write local storage file: %w", err)
	}
	return reference, nil
}

func UploadBytes(ctx context.Context, reference, filename, contentType string, data []byte) (string, error) {
	return uploadBytes(ctx, reference, filename, contentType, data)
}

func materialize(ctx context.Context, reference string) (string, func(), error) {
	if normalized, ok := normalizeReference(reference); ok {
		reference = normalized
	}
	store := supabaseStorageStore()
	if store == nil {
		if legacyStore := driveStore(); legacyStore != nil {
			data, _, err := legacyStore.DownloadReference(ctx, reference)
			if err != nil {
				return "", nil, err
			}
			return writeMaterializedFile(reference, data, "Google Drive")
		}
		path := LocalPath(reference)
		if path == "" {
			return "", nil, fmt.Errorf("unsupported storage reference")
		}
		return path, func() {}, nil
	}

	data, _, err := store.DownloadReference(ctx, reference)
	if err != nil {
		if !errors.Is(err, ErrSupabaseObjectNotFound) {
			return "", nil, err
		}
		legacyStore := driveStore()
		if legacyStore == nil {
			return "", nil, err
		}
		data, _, err = legacyStore.DownloadReference(ctx, reference)
		if err != nil {
			return "", nil, err
		}
		return writeMaterializedFile(reference, data, "Google Drive")
	}
	return writeMaterializedFile(reference, data, "Supabase Storage")
}

func writeMaterializedFile(reference string, data []byte, storageName string) (string, func(), error) {
	extension := filepath.Ext(reference)
	file, err := os.CreateTemp(localRoot(), "letsgo-"+strings.ToLower(strings.ReplaceAll(storageName, " ", "-"))+"-*"+extension)
	if err != nil {
		return "", nil, fmt.Errorf("create temporary file for %s download: %w", storageName, err)
	}
	if _, err := file.Write(data); err != nil {
		_ = file.Close()
		_ = os.Remove(file.Name())
		return "", nil, fmt.Errorf("write temporary %s file: %w", storageName, err)
	}
	if err := file.Close(); err != nil {
		_ = os.Remove(file.Name())
		return "", nil, fmt.Errorf("close temporary %s file: %w", storageName, err)
	}
	return file.Name(), func() { _ = os.Remove(file.Name()) }, nil
}

func Materialize(ctx context.Context, reference string) (string, func(), error) {
	return materialize(ctx, reference)
}

func deleteReference(ctx context.Context, reference string) error {
	if normalized, ok := normalizeReference(reference); ok {
		reference = normalized
	}
	if store := supabaseStorageStore(); store != nil {
		if err := store.DeleteReference(ctx, reference); err != nil {
			if !errors.Is(err, ErrSupabaseObjectNotFound) {
				return err
			}
			if legacyStore := driveStore(); legacyStore != nil {
				return legacyStore.DeleteReference(ctx, reference)
			}
			return nil
		}
		return nil
	}
	store := driveStore()
	if store == nil {
		return nil
	}
	return store.DeleteReference(ctx, reference)
}

func DeleteReference(ctx context.Context, reference string) error {
	return deleteReference(ctx, reference)
}

func UploadStandalone(ctx context.Context, filename, contentType string, source io.Reader) (string, error) {
	if store := supabaseStorageStore(); store != nil {
		reference := InspectionReference("standalone-"+uuid.NewString(), filename)
		if _, err := store.UploadFile(ctx, reference, filename, contentType, source); err != nil {
			return "", err
		}
		return SignedURL(reference, ""), nil
	}
	store := driveStore()
	if store == nil {
		return "", fmt.Errorf("Google Drive is not configured")
	}
	reference := InspectionReference("standalone-"+uuid.NewString(), filename)
	_, err := store.UploadFile(ctx, reference, filename, contentType, source)
	if err != nil {
		return "", err
	}
	return SignedURL(reference, ""), nil
}

func validDriveFileID(fileID string) bool {
	if fileID == "" {
		return false
	}
	for _, char := range fileID {
		if !(char >= 'a' && char <= 'z') &&
			!(char >= 'A' && char <= 'Z') &&
			!(char >= '0' && char <= '9') &&
			char != '-' && char != '_' {
			return false
		}
	}
	return true
}

func storageReferenceHash(reference string) string {
	hash := sha256.Sum256([]byte(reference))
	return hex.EncodeToString(hash[:])
}
