package handler

import (
	"testing"

	"letsgo-backend-go/internal/model"
)

func TestSearchItemsPagination(t *testing.T) {
	tests := []struct {
		name       string
		page       string
		limit      string
		wantPage   int
		wantLimit  int
		wantOffset int
	}{
		{name: "default values", page: "1", limit: "30", wantPage: 1, wantLimit: 30, wantOffset: 0},
		{name: "later page", page: "3", limit: "40", wantPage: 3, wantLimit: 40, wantOffset: 80},
		{name: "invalid page", page: "0", limit: "50", wantPage: 1, wantLimit: 50, wantOffset: 0},
		{name: "invalid limit", page: "2", limit: "201", wantPage: 2, wantLimit: 30, wantOffset: 30},
		{name: "malformed values", page: "x", limit: "x", wantPage: 1, wantLimit: 30, wantOffset: 0},
		{name: "page capped against offset overflow", page: "999999999999", limit: "200", wantPage: 1000000, wantLimit: 200, wantOffset: 199999800},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			page, limit, offset := searchItemsPagination(tt.page, tt.limit)
			if page != tt.wantPage || limit != tt.wantLimit || offset != tt.wantOffset {
				t.Fatalf("got page=%d limit=%d offset=%d, want page=%d limit=%d offset=%d",
					page, limit, offset, tt.wantPage, tt.wantLimit, tt.wantOffset)
			}
		})
	}
}

func TestTrimItemPage(t *testing.T) {
	items := []model.Item{{}, {}, {}}
	page, hasMore := trimItemPage(items, 2)

	if len(page) != 2 || !hasMore {
		t.Fatalf("got len(page)=%d hasMore=%t, want len(page)=2 hasMore=true", len(page), hasMore)
	}

	page, hasMore = trimItemPage(items[:2], 2)
	if len(page) != 2 || hasMore {
		t.Fatalf("got len(page)=%d hasMore=%t, want len(page)=2 hasMore=false", len(page), hasMore)
	}
}
