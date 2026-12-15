package config

import (
	"reflect"
	"testing"
)

func TestParseCORSOriginsAcceptsOnlySpecificOrigins(t *testing.T) {
	got, err := ParseCORSOrigins(" https://app.example.com,https://app.example.com/,http://localhost:3000 ")
	if err != nil {
		t.Fatalf("ParseCORSOrigins() error = %v", err)
	}
	want := []string{"https://app.example.com", "http://localhost:3000"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("ParseCORSOrigins() = %#v, want %#v", got, want)
	}

	for _, invalid := range []string{
		"*",
		"https://*.example.com",
		"https://user:password@example.com",
		"https://example.com/path",
		"https://example.com?query=1",
	} {
		if _, err := ParseCORSOrigins(invalid); err == nil {
			t.Errorf("ParseCORSOrigins(%q) error = nil, want error", invalid)
		}
	}
}

func TestValidateGoogleDriveRequiresCompleteOAuthConfiguration(t *testing.T) {
	config := &Config{
		GoogleDriveClientID:     "client-id",
		GoogleDriveClientSecret: "client-secret",
		GoogleDriveRefreshToken: "refresh-token",
		GoogleDriveFolderID:     "folder-id",
	}
	if err := config.ValidateGoogleDrive(); err != nil {
		t.Fatalf("complete Google Drive config rejected: %v", err)
	}

	config.GoogleDriveRefreshToken = ""
	if err := config.ValidateGoogleDrive(); err == nil {
		t.Fatal("partial Google Drive config should be rejected")
	}

	config = &Config{VercelRuntime: true}
	if err := config.ValidateGoogleDrive(); err == nil {
		t.Fatal("Vercel runtime should require Google Drive config")
	}
}
