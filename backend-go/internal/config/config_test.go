package config

import (
	"reflect"
	"testing"
)

func TestLoadConfigReadsFirebaseCredentialsJSON(t *testing.T) {
	t.Setenv("FIREBASE_CREDENTIALS_JSON", `{"type":"service_account"}`)
	t.Setenv("FIREBASE_PROJECT_ID", "firebase-project")
	t.Setenv("JWT_SECRET", "test-jwt-secret-with-at-least-32-characters")
	t.Setenv("SUPABASE_URL", "")
	t.Setenv("SUPABASE_SERVICE_ROLE_KEY", "")
	t.Setenv("SUPABASE_JWT_SECRET", "test-supabase-jwt-secret-with-at-least-32-characters")
	t.Setenv("CORS_ORIGINS", "")
	t.Setenv("VERCEL", "")

	config := LoadConfig()
	if config.FirebaseCredentialsJSON != `{"type":"service_account"}` {
		t.Fatal("LoadConfig() did not load FIREBASE_CREDENTIALS_JSON")
	}
	if config.SupabaseJWTSecret != "test-supabase-jwt-secret-with-at-least-32-characters" {
		t.Fatal("LoadConfig() did not load SUPABASE_JWT_SECRET")
	}
}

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

func TestValidateSupabaseStorageRequiresURLAndServiceKeyTogether(t *testing.T) {
	config := &Config{
		SupabaseURL:        "https://project.supabase.co",
		SupabaseServiceKey: "service-role-key",
	}
	if err := config.ValidateSupabaseStorage(); err != nil {
		t.Fatalf("complete Supabase Storage config rejected: %v", err)
	}

	config.SupabaseServiceKey = ""
	if err := config.ValidateSupabaseStorage(); err == nil {
		t.Fatal("partial Supabase Storage config should be rejected")
	}

	config = &Config{VercelRuntime: true}
	if err := config.ValidateSupabaseStorage(); err == nil {
		t.Fatal("Vercel runtime should require Supabase Storage credentials")
	}
}
