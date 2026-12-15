package main

import (
	"context"
	"crypto/sha256"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"mime"
	"os"
	"path/filepath"
	"strings"
	"time"

	"letsgo-backend-go/pkg/storage"

	"github.com/joho/godotenv"
)

func main() {
	uploadsDir := flag.String("uploads-dir", "uploads", "path to the existing uploads directory")
	flag.Parse()

	if err := godotenv.Load(); err != nil && !os.IsNotExist(err) {
		log.Fatalf("load .env: %v", err)
	}
	driveConfig := storage.GoogleDriveConfig{
		ClientID:     os.Getenv("GOOGLE_DRIVE_CLIENT_ID"),
		ClientSecret: os.Getenv("GOOGLE_DRIVE_CLIENT_SECRET"),
		RefreshToken: os.Getenv("GOOGLE_DRIVE_REFRESH_TOKEN"),
		FolderID:     os.Getenv("GOOGLE_DRIVE_FOLDER_ID"),
	}
	driveStore, err := storage.NewGoogleDriveStore(context.Background(), driveConfig)
	if err != nil {
		log.Fatalf("configure Google Drive: %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err := driveStore.ValidateFolder(ctx); err != nil {
		log.Fatalf("validate Google Drive folder: %v", err)
	}

	root, err := filepath.Abs(*uploadsDir)
	if err != nil {
		log.Fatalf("resolve uploads directory: %v", err)
	}
	var migrated int
	err = filepath.WalkDir(root, func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if entry.IsDir() {
			return nil
		}
		if entry.Type()&os.ModeSymlink != 0 {
			return fmt.Errorf("refusing to migrate symlink %q", path)
		}

		reference, err := storageReference(root, path)
		if err != nil {
			return err
		}
		file, err := os.Open(path)
		if err != nil {
			return fmt.Errorf("open %q: %w", path, err)
		}
		contentType := mime.TypeByExtension(filepath.Ext(path))
		fileCtx, fileCancel := context.WithTimeout(context.Background(), 5*time.Minute)
		_, uploadErr := driveStore.UploadFile(fileCtx, reference, filepath.Base(path), contentType, file)
		closeErr := file.Close()
		if uploadErr != nil {
			fileCancel()
			return fmt.Errorf("upload %q: %w", path, uploadErr)
		}
		if closeErr != nil {
			fileCancel()
			return fmt.Errorf("close %q: %w", path, closeErr)
		}

		localBytes, err := os.ReadFile(path)
		if err != nil {
			fileCancel()
			return fmt.Errorf("read %q for verification: %w", path, err)
		}
		remoteBytes, _, err := driveStore.DownloadReference(fileCtx, reference)
		fileCancel()
		if err != nil {
			return fmt.Errorf("verify Google Drive file for %q: %w", path, err)
		}
		localHash := sha256.Sum256(localBytes)
		remoteHash := sha256.Sum256(remoteBytes)
		if localHash != remoteHash {
			return fmt.Errorf("SHA-256 mismatch after migrating %q", path)
		}
		migrated++
		fmt.Printf("migrated %s\n", reference)
		return nil
	})
	if err != nil {
		log.Fatalf("Google Drive migration stopped after %d files: %v", migrated, err)
	}
	fmt.Printf("verified %d files in Google Drive folder %s\n", migrated, driveConfig.FolderID)
}

func storageReference(root, path string) (string, error) {
	relative, err := filepath.Rel(root, path)
	if err != nil {
		return "", fmt.Errorf("resolve uploads path: %w", err)
	}
	parts := strings.Split(filepath.ToSlash(relative), "/")
	if len(parts) == 1 {
		return storage.RefInspection + "legacy/" + parts[0], nil
	}
	if len(parts) < 1 {
		return "", fmt.Errorf("unsupported file path: %s", path)
	}
	name := strings.Join(parts[1:], "/")
	switch parts[0] {
	case "signatures":
		return storage.RefSignature + name, nil
	case "documents":
		return storage.RefDocument + name, nil
	case "inspections":
		return storage.RefInspection + name, nil
	default:
		return "", fmt.Errorf("unsupported uploads category %q in %s", parts[0], path)
	}
}
