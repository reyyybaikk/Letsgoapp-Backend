package utils

import (
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

func TestJWTIncludesAdditionalRolesAndGlobalWarehouseAccess(t *testing.T) {
	const secret = "test-secret"
	token, err := GenerateJWT(
		"user-id",
		"norman",
		"pic_gudang",
		[]string{"pic_gudang", "pemeriksa"},
		1,
		nil,
		"Norman",
		secret,
		false,
		true,
		false,
		false,
	)
	if err != nil {
		t.Fatalf("GenerateJWT() error = %v", err)
	}

	claims, err := ValidateJWT(token, secret)
	if err != nil {
		t.Fatalf("ValidateJWT() error = %v", err)
	}
	if !claims.HasRole("PEMERIKSA") || !claims.HasRole("pic_gudang") {
		t.Fatalf("roles = %#v; ingin pic_gudang dan pemeriksa", claims.Roles)
	}
	if !claims.GlobalWarehouseAccess {
		t.Fatal("GlobalWarehouseAccess = false; ingin true")
	}
}

func TestJWTIncludesGlobalWarehouseVisibilitySeparately(t *testing.T) {
	const secret = "test-secret"
	token, err := GenerateJWT(
		"user-id",
		"sofyan",
		"manager",
		[]string{"manager"},
		1,
		nil,
		"Sofyan Hartopo",
		secret,
		true,
		false,
		true,
		false,
	)
	if err != nil {
		t.Fatalf("GenerateJWT() error = %v", err)
	}

	claims, err := ValidateJWT(token, secret)
	if err != nil {
		t.Fatalf("ValidateJWT() error = %v", err)
	}
	if !claims.GlobalWarehouseVisibility {
		t.Fatal("GlobalWarehouseVisibility = false; ingin true")
	}
	if claims.GlobalWarehouseAccess {
		t.Fatal("GlobalWarehouseAccess = true; visibility must not grant action access")
	}
}

func TestGenerateSupabaseAccessTokenUsesAuthenticatedSubjectAndShortExpiry(t *testing.T) {
	const secret = "01234567890123456789012345678901"
	now := time.Date(2026, 12, 21, 0, 0, 0, 0, time.UTC)

	tokenString, expiresAt, err := GenerateSupabaseAccessToken("user-id", secret, now)
	if err != nil {
		t.Fatalf("GenerateSupabaseAccessToken() error = %v", err)
	}
	if expiresAt.Sub(now) != 5*time.Minute {
		t.Fatalf("expiresAt duration = %s, want 5m", expiresAt.Sub(now))
	}

	parsed, err := jwt.Parse(tokenString, func(token *jwt.Token) (interface{}, error) {
		return []byte(secret), nil
	}, jwt.WithTimeFunc(func() time.Time { return now }))
	if err != nil {
		t.Fatalf("jwt.Parse() error = %v", err)
	}
	claims, ok := parsed.Claims.(jwt.MapClaims)
	if !ok {
		t.Fatalf("claims type = %T, want jwt.MapClaims", parsed.Claims)
	}
	audience, ok := claims["aud"].([]interface{})
	if claims["sub"] != "user-id" || claims["role"] != "authenticated" ||
		!ok || len(audience) != 1 || audience[0] != "authenticated" {
		t.Fatalf("claims = %#v; want authenticated subject and role", claims)
	}
}

func TestGenerateSupabaseAccessTokenRejectsShortSecret(t *testing.T) {
	if _, _, err := GenerateSupabaseAccessToken("user-id", "short-secret", time.Now()); err == nil {
		t.Fatal("GenerateSupabaseAccessToken() accepted a short signing secret")
	}
}

func TestCheckPasswordHashRejectsPlaintextEvenWhenLegacyFlagIsSet(t *testing.T) {
	t.Setenv("ALLOW_LEGACY_PLAINTEXT_PASSWORDS", "true")
	if CheckPasswordHash("legacy-password", "legacy-password") {
		t.Fatal("plaintext password must not be accepted as an active credential")
	}
}

func TestCheckPasswordHashStillAcceptsBcrypt(t *testing.T) {
	password := "hashed-password"
	hash, err := HashPassword(password)
	if err != nil {
		t.Fatalf("HashPassword() error = %v", err)
	}
	if !CheckPasswordHash(password, hash) {
		t.Fatal("CheckPasswordHash() rejected valid bcrypt password")
	}
}
