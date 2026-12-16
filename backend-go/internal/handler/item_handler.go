package handler

import (
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"letsgo-backend-go/internal/middleware"
	"letsgo-backend-go/internal/model"
	"letsgo-backend-go/pkg/cache"
	"letsgo-backend-go/pkg/utils"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

type ItemHandler struct {
	db *gorm.DB
}

func NewItemHandler(db *gorm.DB) *ItemHandler {
	return &ItemHandler{db: db}
}

func (h *ItemHandler) SearchItems(c *gin.Context) {
	q := c.Query("q")
	categoryIDStr := c.Query("category_id")
	page, limit, offset := searchItemsPagination(c.DefaultQuery("page", "1"), c.DefaultQuery("limit", "30"))

	var userRole string
	var userWarehouseID string
	var viewAllWarehouses bool
	if claims, ok := c.Get("user"); ok {
		jwtClaims := claims.(*utils.JWTClaims)
		userRole = jwtClaims.Role
		viewAllWarehouses = jwtClaims.GlobalWarehouseVisibility
		if jwtClaims.WarehouseID != nil {
			userWarehouseID = *jwtClaims.WarehouseID
		}
	}

	cacheKey := fmt.Sprintf(
		"items:%s:%s:%d:%d:%s:%s:%t",
		q, categoryIDStr, page, limit, userRole, userWarehouseID, viewAllWarehouses,
	)
	if cached, ok := cache.GlobalCache.Get(cacheKey); ok {
		c.JSON(http.StatusOK, cached)
		return
	}

	buildQuery := func() *gorm.DB {
		query := h.db.Model(&model.Item{}).Where("items.is_active = ?", true)
		if claims, ok := c.Get("user"); ok &&
			!middleware.IsGlobalRole(claims.(*utils.JWTClaims)) &&
			!claims.(*utils.JWTClaims).GlobalWarehouseVisibility {
			query = query.Joins("JOIN inventories scope_inventory ON scope_inventory.item_id = items.id AND scope_inventory.warehouse_id = ?", userWarehouseID)
		}

		if q != "" {
			search := "%" + q + "%"
			query = query.Where("items.name ILIKE ? OR items.item_code ILIKE ?", search, search)
		}

		if categoryIDStr != "" {
			if catID, err := strconv.Atoi(categoryIDStr); err == nil {
				query = query.Where("items.category_id = ?", catID)
			}
		}
		return query
	}

	var total int64
	if page == 1 {
		if err := buildQuery().Distinct("items.id").Count(&total).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Katalog material belum dapat dimuat."})
			return
		}
	}

	var items []model.Item
	if err := buildQuery().
		Preload("Category").
		Distinct().
		Order("items.name ASC, items.id ASC").
		Offset(offset).
		Limit(limit + 1).
		Find(&items).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Katalog material belum dapat dimuat."})
		return
	}

	items, hasMore := trimItemPage(items, limit)
	totalPages := 0
	if page == 1 && total > 0 {
		totalPages = int((total + int64(limit) - 1) / int64(limit))
	}
	response := gin.H{
		"success":     true,
		"items":       items,
		"total":       total,
		"page":        page,
		"limit":       limit,
		"total_pages": totalPages,
		"has_more":    hasMore,
	}
	cache.GlobalCache.Set(cacheKey, response, 1*time.Minute)
	c.JSON(http.StatusOK, response)
}

func searchItemsPagination(pageRaw, limitRaw string) (page, limit, offset int) {
	page, _ = strconv.Atoi(pageRaw)
	if page < 1 {
		page = 1
	}
	if page > 1_000_000 {
		page = 1_000_000
	}
	limit, _ = strconv.Atoi(limitRaw)
	if limit <= 0 || limit > 200 {
		limit = 30
	}
	return page, limit, (page - 1) * limit
}

func trimItemPage(items []model.Item, limit int) ([]model.Item, bool) {
	if len(items) <= limit {
		return items, false
	}
	return items[:limit], true
}

func (h *ItemHandler) GetItemByCode(c *gin.Context) {
	code := c.Param("code")
	if code == "" {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Kode item wajib diisi"})
		return
	}

	itemQuery := h.db.Preload("Category").Where("items.item_code = ? OR items.barcode = ?", code, code)
	if claims, ok := c.Get("user"); ok &&
		!middleware.IsGlobalRole(claims.(*utils.JWTClaims)) &&
		!claims.(*utils.JWTClaims).GlobalWarehouseVisibility {
		itemQuery = itemQuery.Joins("JOIN inventories scope_inventory ON scope_inventory.item_id = items.id AND scope_inventory.warehouse_id = ?", claims.(*utils.JWTClaims).WarehouseID)
	}
	var item model.Item
	if err := itemQuery.First(&item).Error; err != nil {
		c.JSON(http.StatusNotFound, gin.H{"success": false, "message": "Material tidak ditemukan"})
		return
	}

	// Ringkasan stok dikirim lengkap (current, physical, safety) karena
	// layar hasil pemindaian menampilkan ketiganya.
	var stock struct {
		CurrentStock  float64
		PhysicalStock float64
		SafetyStock   float64
	}
	stockQuery := h.db.Model(&model.Inventory{}).Where("item_id = ?", item.ID)
	if claims, ok := c.Get("user"); ok &&
		!middleware.IsGlobalRole(claims.(*utils.JWTClaims)) &&
		!claims.(*utils.JWTClaims).GlobalWarehouseVisibility {
		stockQuery = stockQuery.Where("warehouse_id = ?", claims.(*utils.JWTClaims).WarehouseID)
	}
	stockQuery.Select(
		"COALESCE(SUM(current_stock), 0) AS current_stock, " +
			"COALESCE(SUM(physical_stock), 0) AS physical_stock, " +
			"COALESCE(SUM(safety_stock), 0) AS safety_stock",
	).Scan(&stock)

	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"item":    item,
		"stock": gin.H{
			"current_stock":  stock.CurrentStock,
			"physical_stock": stock.PhysicalStock,
			"safety_stock":   stock.SafetyStock,
		},
	})
}

// CreateItemRequest payload untuk POST /api/items/create.
// Frontend mengirim `standard_price`, jadi field itu wajib diterima agar harga
// standar material tidak selalu tersimpan 0 (nilainya dipakai untuk menghitung
// total nilai aset pada dashboard dan kolom harga di titik pemesanan ulang).
type CreateItemRequest struct {
	ItemCode      string  `json:"item_code" binding:"required"`
	Name          string  `json:"name" binding:"required"`
	CategoryID    *int    `json:"category_id"`
	UnitOfMeasure string  `json:"unit_of_measure"`
	Barcode       *string `json:"barcode"`
	ItemGroup     *string `json:"item_group"`
	Manufacturer  *string `json:"manufacturer"`
	StandardPrice float64 `json:"standard_price"`
	LastEvalPrice float64 `json:"last_eval_price"`
	MinStock      float64 `json:"min_stock"`
	MaxStock      float64 `json:"max_stock"`
}

// CreateItem menangani POST /api/items/create
func (h *ItemHandler) CreateItem(c *gin.Context) {
	var req CreateItemRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Field item_code, name, dan unit_of_measure wajib diisi."})
		return
	}

	itemCode := strings.TrimSpace(req.ItemCode)
	name := strings.TrimSpace(req.Name)
	uom := strings.TrimSpace(req.UnitOfMeasure)
	if uom == "" {
		uom = "pcs"
	}

	if itemCode == "" || name == "" {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Kode material dan nama material wajib diisi."})
		return
	}

	var count int64
	h.db.Model(&model.Item{}).Where("item_code = ?", itemCode).Count(&count)
	if count > 0 {
		c.JSON(http.StatusConflict, gin.H{"success": false, "message": "Kode item sudah terdaftar."})
		return
	}

	item := model.Item{
		ID:            uuid.New(),
		ItemCode:      itemCode,
		Name:          name,
		CategoryID:    req.CategoryID,
		UnitOfMeasure: uom,
		Barcode:       req.Barcode,
		ItemGroup:     req.ItemGroup,
		Manufacturer:  req.Manufacturer,
		// Frontend tidak mengirim last_eval_price; pakai harga standar sebagai
		// nilai awal agar laporan nilai persediaan tidak nol.
		StandardPrice:     req.StandardPrice,
		LastEvalPrice:     chooseNonZero(req.LastEvalPrice, req.StandardPrice),
		LastPurchasePrice: req.StandardPrice,
		IsActive:          true,
		CreatedAt:         time.Now(),
		UpdatedAt:         time.Now(),
	}

	if err := h.db.Create(&item).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "message": "Gagal menambahkan material baru: " + err.Error()})
		return
	}

	invalidateItemCache()
	invalidateAnalytics()

	c.JSON(http.StatusCreated, gin.H{
		"success": true,
		"message": "Material baru berhasil ditambahkan.",
		"item":    item,
	})
}

// chooseNonZero mengembalikan primary bila bukan nol, selain itu fallback.
func chooseNonZero(primary, fallback float64) float64 {
	if primary != 0 {
		return primary
	}
	return fallback
}
