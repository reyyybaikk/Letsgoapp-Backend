package storage

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"strings"
)

const supabaseStorageObjectNotFoundMessage = "Supabase Storage object not found"

var ErrSupabaseObjectNotFound = errors.New(supabaseStorageObjectNotFoundMessage)

type SupabaseStorageConfig struct {
	URL        string
	ServiceKey string
}

type SupabaseStorageStore struct {
	client     *http.Client
	baseURL    *url.URL
	serviceKey string
}

func NewSupabaseStorageStore(cfg SupabaseStorageConfig) (*SupabaseStorageStore, error) {
	baseURL, err := url.Parse(strings.TrimSuffix(strings.TrimSpace(cfg.URL), "/"))
	if err != nil {
		return nil, fmt.Errorf("parse Supabase URL: %w", err)
	}
	if (baseURL.Scheme != "https" && baseURL.Scheme != "http") ||
		baseURL.Host == "" ||
		baseURL.User != nil ||
		baseURL.Path != "" ||
		baseURL.RawQuery != "" ||
		baseURL.Fragment != "" {
		return nil, fmt.Errorf("Supabase URL must be an absolute HTTP(S) origin without path, credentials, query, or fragment")
	}
	if strings.TrimSpace(cfg.ServiceKey) == "" {
		return nil, fmt.Errorf("Supabase service role key is required for file storage")
	}
	return &SupabaseStorageStore{
		client:     &http.Client{},
		baseURL:    baseURL,
		serviceKey: strings.TrimSpace(cfg.ServiceKey),
	}, nil
}

func (s *SupabaseStorageStore) UploadFile(ctx context.Context, reference, filename, contentType string, source io.Reader) (string, error) {
	bucket, objectName, err := supabaseObjectLocation(reference)
	if err != nil {
		return "", err
	}
	objectURL := s.objectURL(bucket, objectName)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, objectURL, source)
	if err != nil {
		return "", fmt.Errorf("create Supabase Storage upload request: %w", err)
	}
	if contentType == "" {
		contentType = mime.TypeByExtension(strings.ToLower(extensionFromName(filename)))
	}
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	req.Header.Set("Content-Type", contentType)
	req.Header.Set("x-upsert", "true")
	s.authorize(req)

	response, err := s.client.Do(req)
	if err != nil {
		return "", fmt.Errorf("upload file to Supabase Storage: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode < http.StatusOK || response.StatusCode >= http.StatusMultipleChoices {
		return "", readSupabaseStorageError(response)
	}
	return reference, nil
}

func (s *SupabaseStorageStore) DownloadReference(ctx context.Context, reference string) ([]byte, DriveFile, error) {
	bucket, objectName, err := supabaseObjectLocation(reference)
	if err != nil {
		return nil, DriveFile{}, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.objectURL(bucket, objectName), nil)
	if err != nil {
		return nil, DriveFile{}, fmt.Errorf("create Supabase Storage download request: %w", err)
	}
	s.authorize(req)

	response, err := s.client.Do(req)
	if err != nil {
		return nil, DriveFile{}, fmt.Errorf("download file from Supabase Storage: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusNotFound {
		return nil, DriveFile{}, ErrSupabaseObjectNotFound
	}
	if response.StatusCode < http.StatusOK || response.StatusCode >= http.StatusMultipleChoices {
		return nil, DriveFile{}, readSupabaseStorageError(response)
	}
	data, err := io.ReadAll(response.Body)
	if err != nil {
		return nil, DriveFile{}, fmt.Errorf("read Supabase Storage download response: %w", err)
	}
	return data, DriveFile{
		ID:       bucket + "/" + objectName,
		Name:     pathBase(objectName),
		MimeType: response.Header.Get("Content-Type"),
	}, nil
}

func (s *SupabaseStorageStore) DeleteReference(ctx context.Context, reference string) error {
	bucket, objectName, err := supabaseObjectLocation(reference)
	if err != nil {
		return err
	}
	payload, err := json.Marshal(map[string][]string{"prefixes": {objectName}})
	if err != nil {
		return fmt.Errorf("encode Supabase Storage delete request: %w", err)
	}
	endpoint := *s.baseURL
	endpoint.Path = strings.TrimRight(endpoint.Path, "/") + "/storage/v1/object/" + bucket
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, endpoint.String(), bytes.NewReader(payload))
	if err != nil {
		return fmt.Errorf("create Supabase Storage delete request: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	s.authorize(req)

	response, err := s.client.Do(req)
	if err != nil {
		return fmt.Errorf("delete file from Supabase Storage: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusNotFound {
		return ErrSupabaseObjectNotFound
	}
	if response.StatusCode < http.StatusOK || response.StatusCode >= http.StatusMultipleChoices {
		return readSupabaseStorageError(response)
	}
	return nil
}

func (s *SupabaseStorageStore) objectURL(bucket, objectName string) string {
	endpoint := *s.baseURL
	endpoint.Path = strings.TrimRight(endpoint.Path, "/") + "/storage/v1/object/" + bucket + "/" + objectName
	return endpoint.String()
}

func (s *SupabaseStorageStore) authorize(req *http.Request) {
	req.Header.Set("apikey", s.serviceKey)
	req.Header.Set("Authorization", "Bearer "+s.serviceKey)
}

func supabaseObjectLocation(reference string) (string, string, error) {
	buckets := []struct {
		referencePrefix string
		bucket          string
	}{
		{referencePrefix: RefSignature, bucket: "transaction-signatures"},
		{referencePrefix: RefDocument, bucket: "transaction-documents"},
		{referencePrefix: RefInspection, bucket: "transaction-inspection"},
	}
	for _, mapping := range buckets {
		if !strings.HasPrefix(reference, mapping.referencePrefix) {
			continue
		}
		objectName := strings.TrimPrefix(reference, mapping.referencePrefix)
		segments := strings.Split(objectName, "/")
		if objectName == "" {
			break
		}
		for _, segment := range segments {
			if segment == "" || segment == "." || segment == ".." {
				return "", "", fmt.Errorf("invalid Supabase Storage reference")
			}
		}
		return mapping.bucket, objectName, nil
	}
	return "", "", fmt.Errorf("unsupported Supabase Storage reference")
}

func readSupabaseStorageError(response *http.Response) error {
	body, err := io.ReadAll(io.LimitReader(response.Body, 4096))
	if err != nil {
		return fmt.Errorf("Supabase Storage returned HTTP %d and the error response could not be read: %w", response.StatusCode, err)
	}
	message := strings.TrimSpace(string(body))
	if message == "" {
		message = http.StatusText(response.StatusCode)
	}
	return fmt.Errorf("Supabase Storage returned HTTP %d: %s", response.StatusCode, message)
}

func extensionFromName(filename string) string {
	index := strings.LastIndex(filename, ".")
	if index < 0 {
		return ""
	}
	return filename[index:]
}

func pathBase(objectName string) string {
	index := strings.LastIndex(objectName, "/")
	if index < 0 {
		return objectName
	}
	return objectName[index+1:]
}
