package handler

import (
	"bytes"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestImageContentTypeMatchesSupportedExtensions(t *testing.T) {
	tests := []struct {
		extension string
		want      string
	}{
		{extension: "jpg", want: "image/jpeg"},
		{extension: ".jpeg", want: "image/jpeg"},
		{extension: "png", want: "image/png"},
		{extension: "webp", want: "image/webp"},
	}
	for _, test := range tests {
		if got := imageContentType(test.extension); got != test.want {
			t.Errorf("imageContentType(%q) = %q, want %q", test.extension, got, test.want)
		}
	}
}

func TestValidateImageUploadAppliesBucketMimeRestrictions(t *testing.T) {
	gin.SetMode(gin.TestMode)
	tests := []struct {
		name        string
		allowWebP   bool
		wantValid   bool
		wantMessage string
	}{
		{name: "inspection accepts WEBP", allowWebP: true, wantValid: true},
		{name: "signature rejects WEBP", allowWebP: false, wantValid: false, wantMessage: "Format berkas harus JPEG atau PNG."},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			var body bytes.Buffer
			writer := multipart.NewWriter(&body)
			header := make(textproto.MIMEHeader)
			header.Set("Content-Disposition", `form-data; name="file"; filename="photo.webp"`)
			header.Set("Content-Type", "image/webp")
			part, err := writer.CreatePart(header)
			if err != nil {
				t.Fatalf("create multipart image: %v", err)
			}
			if _, err := part.Write([]byte("image data")); err != nil {
				t.Fatalf("write multipart image: %v", err)
			}
			if err := writer.Close(); err != nil {
				t.Fatalf("close multipart writer: %v", err)
			}

			response := httptest.NewRecorder()
			context, _ := gin.CreateTestContext(response)
			context.Request = httptest.NewRequest(http.MethodPost, "/upload", &body)
			context.Request.Header.Set("Content-Type", writer.FormDataContentType())

			extension, valid := validateImageUpload(context, maxPhotoBytes, test.allowWebP)
			if valid != test.wantValid {
				t.Fatalf("validateImageUpload() valid = %t, want %t", valid, test.wantValid)
			}
			if test.wantValid && extension != "webp" {
				t.Errorf("validateImageUpload() extension = %q, want webp", extension)
			}
			if !test.wantValid {
				if response.Code != http.StatusBadRequest {
					t.Errorf("response status = %d, want %d", response.Code, http.StatusBadRequest)
				}
				if !bytes.Contains(response.Body.Bytes(), []byte(test.wantMessage)) {
					t.Errorf("response body %q does not contain %q", response.Body.String(), test.wantMessage)
				}
			}
		})
	}
}
