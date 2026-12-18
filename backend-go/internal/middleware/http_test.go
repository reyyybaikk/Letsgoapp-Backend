package middleware

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"letsgo-backend-go/internal/config"

	"github.com/gin-gonic/gin"
)

func TestAuthMiddlewareReturnsRequestIdentifiedError(t *testing.T) {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	router.Use(RequestID(), AuthMiddleware(&config.Config{JWTSecret: "test-secret-with-at-least-32-characters"}))
	router.GET("/protected", func(c *gin.Context) {
		c.Status(http.StatusOK)
	})

	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/protected", nil))

	if recorder.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusUnauthorized)
	}
	if recorder.Header().Get("X-Request-ID") == "" {
		t.Fatal("X-Request-ID header is empty")
	}
	var response map[string]interface{}
	if err := json.Unmarshal(recorder.Body.Bytes(), &response); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if response["success"] != false || response["request_id"] != recorder.Header().Get("X-Request-ID") {
		t.Fatalf("response does not match error contract: %#v", response)
	}
}

func TestLoginRateLimiterRejectsExcessRequests(t *testing.T) {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	router.Use(RequestID())
	failed := false
	router.POST("/login", NewLoginRateLimiter(1, time.Minute, 10).Middleware(), func(c *gin.Context) {
		if failed {
			c.Status(http.StatusUnauthorized)
			return
		}
		c.Status(http.StatusNoContent)
	})

	for i, wantStatus := range []int{http.StatusNoContent, http.StatusUnauthorized, http.StatusTooManyRequests} {
		if i == 1 {
			failed = true
		}
		recorder := httptest.NewRecorder()
		router.ServeHTTP(recorder, httptest.NewRequest(http.MethodPost, "/login", nil))
		if recorder.Code != wantStatus {
			t.Fatalf("request %d status = %d, want %d", i+1, recorder.Code, wantStatus)
		}
		if i == 2 && recorder.Header().Get("Retry-After") == "" {
			t.Fatal("rate limited response has no Retry-After header")
		}
	}
}

func TestLoginRateLimiterDoesNotCountSuccessfulLogins(t *testing.T) {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	router.POST("/login", NewLoginRateLimiter(1, time.Minute, 10).Middleware(), func(c *gin.Context) {
		c.Status(http.StatusNoContent)
	})

	for i := 0; i < 2; i++ {
		recorder := httptest.NewRecorder()
		router.ServeHTTP(recorder, httptest.NewRequest(http.MethodPost, "/login", nil))
		if recorder.Code != http.StatusNoContent {
			t.Fatalf("successful request %d status = %d, want %d", i+1, recorder.Code, http.StatusNoContent)
		}
	}
}

func TestConditionalETagReturnsNotModifiedForUnchangedJSON(t *testing.T) {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	router.Use(ConditionalETag())
	value := "unchanged"
	router.GET("/api/data", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"value": value})
	})

	first := httptest.NewRecorder()
	router.ServeHTTP(first, httptest.NewRequest(http.MethodGet, "/api/data", nil))
	if first.Code != http.StatusOK {
		t.Fatalf("first response status = %d, want %d", first.Code, http.StatusOK)
	}
	etag := first.Header().Get("ETag")
	if etag == "" {
		t.Fatal("first response has no ETag")
	}
	if got := first.Header().Get("Cache-Control"); got != "private, no-cache, must-revalidate" {
		t.Fatalf("unexpected Cache-Control: %q", got)
	}

	unchanged := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/api/data", nil)
	request.Header.Set("If-None-Match", etag)
	router.ServeHTTP(unchanged, request)
	if unchanged.Code != http.StatusNotModified {
		t.Fatalf("unchanged response status = %d, want %d", unchanged.Code, http.StatusNotModified)
	}
	if unchanged.Body.Len() != 0 {
		t.Fatalf("unchanged response body has %d bytes, want none", unchanged.Body.Len())
	}

	value = "updated"
	updated := httptest.NewRecorder()
	request = httptest.NewRequest(http.MethodGet, "/api/data", nil)
	request.Header.Set("If-None-Match", etag)
	router.ServeHTTP(updated, request)
	if updated.Code != http.StatusOK {
		t.Fatalf("updated response status = %d, want %d", updated.Code, http.StatusOK)
	}
	if updated.Header().Get("ETag") == etag {
		t.Fatal("updated response retained the old ETag")
	}
}
