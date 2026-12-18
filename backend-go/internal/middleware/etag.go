package middleware

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"net"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
)

type etagResponseWriter struct {
	gin.ResponseWriter
	body      bytes.Buffer
	status    int
	streaming bool
}

func (w *etagResponseWriter) WriteHeader(code int) {
	if w.status == 0 {
		w.status = code
	}
}

func (w *etagResponseWriter) WriteHeaderNow() {
	if w.status == 0 {
		w.status = http.StatusOK
	}
}

func (w *etagResponseWriter) Write(body []byte) (int, error) {
	w.WriteHeaderNow()
	if w.streaming {
		return w.ResponseWriter.Write(body)
	}
	return w.body.Write(body)
}

func (w *etagResponseWriter) WriteString(body string) (int, error) {
	w.WriteHeaderNow()
	if w.streaming {
		return w.ResponseWriter.WriteString(body)
	}
	return w.body.WriteString(body)
}

func (w *etagResponseWriter) Status() int {
	if w.status == 0 {
		return http.StatusOK
	}
	return w.status
}

func (w *etagResponseWriter) Size() int {
	if w.streaming {
		return w.ResponseWriter.Size()
	}
	return w.body.Len()
}

func (w *etagResponseWriter) Written() bool {
	return w.status != 0
}

func (w *etagResponseWriter) Flush() {
	w.flushBufferedResponse()
	w.ResponseWriter.Flush()
}

func (w *etagResponseWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	w.flushBufferedResponse()
	return w.ResponseWriter.Hijack()
}

func (w *etagResponseWriter) flushBufferedResponse() {
	if w.streaming {
		return
	}
	w.streaming = true
	w.ResponseWriter.WriteHeader(w.Status())
	if w.body.Len() > 0 {
		_, _ = w.ResponseWriter.Write(w.body.Bytes())
	}
}

func ConditionalETag() gin.HandlerFunc {
	return func(c *gin.Context) {
		if c.Request.Method != http.MethodGet ||
			strings.Contains(strings.ToLower(c.Request.URL.Path), "/export") {
			c.Next()
			return
		}

		original := c.Writer
		writer := &etagResponseWriter{ResponseWriter: original}
		c.Writer = writer
		c.Next()
		c.Writer = original

		if writer.streaming {
			return
		}

		status := writer.Status()
		body := writer.body.Bytes()
		contentType := original.Header().Get("Content-Type")
		cacheable := status == http.StatusOK &&
			strings.HasPrefix(strings.ToLower(contentType), "application/json") &&
			len(body) > 0
		if !cacheable {
			original.WriteHeader(status)
			if len(body) > 0 {
				_, _ = original.Write(body)
			}
			return
		}

		digest := sha256.Sum256(body)
		etag := `"` + hex.EncodeToString(digest[:]) + `"`
		original.Header().Set("ETag", etag)
		if original.Header().Get("Cache-Control") == "" {
			original.Header().Set("Cache-Control", "private, no-cache, must-revalidate")
		}
		if matchesETag(c.GetHeader("If-None-Match"), etag) {
			original.Header().Del("Content-Length")
			original.WriteHeader(http.StatusNotModified)
			return
		}

		original.WriteHeader(status)
		_, _ = original.Write(body)
	}
}

func matchesETag(header, etag string) bool {
	for _, candidate := range strings.Split(header, ",") {
		candidate = strings.TrimSpace(candidate)
		if candidate == "*" || candidate == etag {
			return true
		}
		if strings.HasPrefix(candidate, "W/") && strings.TrimPrefix(candidate, "W/") == etag {
			return true
		}
	}
	return false
}
