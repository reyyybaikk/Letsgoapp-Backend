package handler

import (
	"errors"
	"fmt"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"letsgo-backend-go/pkg/storage"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

type UploadHandler struct{}

func NewUploadHandler() *UploadHandler {
	return &UploadHandler{}
}

// UploadFile menangani POST /api/upload
func (h *UploadHandler) UploadFile(c *gin.Context) {
	file, err := c.FormFile("file")
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "File wajib diunggah (multipart 'file')."})
		return
	}

	ext := filepath.Ext(file.Filename)
	uniqueFilename := fmt.Sprintf("upload_%d%s", time.Now().UnixNano(), ext)
	if storage.CloudStorageEnabled() {
		opened, err := file.Open()
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Gagal membuka file unggahan."})
			return
		}
		defer opened.Close()
		fileURL, err := storage.UploadStandalone(c.Request.Context(), uniqueFilename, mime.TypeByExtension(ext), opened)
		if err != nil {
			_ = c.Error(err)
			c.JSON(http.StatusBadGateway, gin.H{"success": false, "message": "Gagal mengunggah file ke penyimpanan."})
			return
		}
		c.JSON(http.StatusOK, gin.H{
			"success":  true,
			"message":  "File berhasil diunggah.",
			"file_url": fileURL,
			"filename": file.Filename,
			"size":     file.Size,
		})
		return
	}
	reference := storage.InspectionReference("standalone-"+uuid.NewString(), uniqueFilename)
	targetPath := storage.LocalPath(reference)
	if err := os.MkdirAll(filepath.Dir(targetPath), 0755); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Gagal menyiapkan folder unggahan."})
		return
	}
	if err := c.SaveUploadedFile(file, targetPath); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Gagal menyimpan file: " + err.Error()})
		return
	}

	fileURL := storage.SignedURL(reference, "")

	c.JSON(http.StatusOK, gin.H{
		"success":  true,
		"message":  "File berhasil diunggah.",
		"file_url": fileURL,
		"filename": file.Filename,
		"size":     file.Size,
	})
}

func (h *UploadHandler) ServeFile(c *gin.Context) {
	reference, ok := storage.ReferenceFromUploadPath(c.Param("path"))
	if !ok {
		c.JSON(http.StatusNotFound, gin.H{"success": false, "message": "File tidak ditemukan."})
		return
	}
	data, contentType, err := storage.ReadFile(c.Request.Context(), reference)
	if err != nil {
		if errors.Is(err, storage.ErrDriveFileNotFound) ||
			errors.Is(err, storage.ErrSupabaseObjectNotFound) ||
			errors.Is(err, os.ErrNotExist) {
			c.JSON(http.StatusNotFound, gin.H{"success": false, "message": "File tidak ditemukan."})
			return
		}
		_ = c.Error(err)
		c.JSON(http.StatusBadGateway, gin.H{"success": false, "message": "File belum dapat dibaca dari penyimpanan."})
		return
	}
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	c.Header("X-Content-Type-Options", "nosniff")
	c.Header("Cache-Control", "public, max-age=300")
	c.Data(http.StatusOK, contentType, data)
}
