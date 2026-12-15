package middleware

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"letsgo-backend-go/pkg/utils"

	"github.com/gin-gonic/gin"
)

func TestGlobalWarehouseVisibilityAllowsReadFilterButKeepsWriteScope(t *testing.T) {
	gin.SetMode(gin.TestMode)
	warehouseID := "primary-warehouse"
	claims := &utils.JWTClaims{
		Role:                      "manager",
		ManagerUnit:               true,
		WarehouseID:               &warehouseID,
		GlobalWarehouseVisibility: true,
	}
	if IsGlobalRole(claims) {
		t.Fatal("visibility-only access must not be treated as global workflow access")
	}

	tests := []struct {
		name     string
		method   string
		queryWh  string
		wantWhID string
	}{
		{name: "GET can view all warehouses", method: http.MethodGet},
		{name: "GET can filter a warehouse", method: http.MethodGet, queryWh: "other-warehouse", wantWhID: "other-warehouse"},
		{name: "POST remains scoped", method: http.MethodPost, queryWh: "other-warehouse", wantWhID: warehouseID},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			router := gin.New()
			router.Use(func(c *gin.Context) {
				c.Set("user", claims)
				c.Next()
			}, WarehouseScope())
			router.Any("/resource", func(c *gin.Context) {
				c.String(http.StatusOK, c.Query("warehouse_id"))
			})

			target := "/resource"
			if test.queryWh != "" {
				target += "?warehouse_id=" + test.queryWh
			}
			request := httptest.NewRequest(test.method, target, nil)
			response := httptest.NewRecorder()
			router.ServeHTTP(response, request)

			if response.Code != http.StatusOK {
				t.Fatalf("status = %d; ingin %d", response.Code, http.StatusOK)
			}
			if got := response.Body.String(); got != test.wantWhID {
				t.Fatalf("warehouse_id = %q; ingin %q", got, test.wantWhID)
			}
		})
	}
}
