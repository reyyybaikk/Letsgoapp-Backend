package utils

import (
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"golang.org/x/crypto/bcrypt"
	"golang.org/x/crypto/scrypt"
)

type JWTClaims struct {
	ID                        string   `json:"id"`
	Username                  string   `json:"username"`
	Role                      string   `json:"role"`
	Roles                     []string `json:"roles,omitempty"`
	RoleID                    int      `json:"role_id"`
	WarehouseID               *string  `json:"warehouse_id"`
	FullName                  string   `json:"full_name"`
	GlobalWarehouseAccess     bool     `json:"global_warehouse_access,omitempty"`
	GlobalWarehouseVisibility bool     `json:"global_warehouse_visibility,omitempty"`
	ManagerUnit               bool     `json:"manager_unit"`
	MustChangePassword        bool     `json:"must_change_password"`
	jwt.RegisteredClaims
}

const (
	ScryptN      = 16384
	ScryptR      = 8
	ScryptP      = 1
	ScryptKeyLen = 64
)

// CheckPasswordHash memverifikasi password tersimpan dalam format scrypt atau bcrypt.
func CheckPasswordHash(password, storedHash string) bool {
	if storedHash == "" {
		return false
	}

	// 1. Cek format scrypt: scrypt$<base64_salt>$<base64_hash>
	if strings.HasPrefix(storedHash, "scrypt$") {
		parts := strings.Split(storedHash, "$")
		if len(parts) == 3 {
			salt, err := base64.StdEncoding.DecodeString(parts[1])
			if err != nil {
				return false
			}

			expectedKey, err := base64.StdEncoding.DecodeString(parts[2])
			if err != nil || len(expectedKey) != ScryptKeyLen {
				return false
			}

			// Generate scrypt key dari password input
			derivedKey, err := scrypt.Key([]byte(password), salt, ScryptN, ScryptR, ScryptP, ScryptKeyLen)
			if err != nil {
				return false
			}

			return subtle.ConstantTimeCompare(derivedKey, expectedKey) == 1
		}
	}

	// 2. Cek format bcrypt ($2a$, $2b$, $2y$)
	if strings.HasPrefix(storedHash, "$2") {
		err := bcrypt.CompareHashAndPassword([]byte(storedHash), []byte(password))
		return err == nil
	}

	return false
}

func HashPassword(password string) (string, error) {
	bytes, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	return string(bytes), err
}

// GenerateJWT membuat token akses.
//
// Masa aktif dipersingkat ketika pengguna masih wajib mengganti kata sandi,
// sehingga sesi sementara tidak berlaku lebih lama dari yang diperlukan.
func (claims *JWTClaims) HasRole(role string) bool {
	if claims == nil {
		return false
	}
	if strings.EqualFold(claims.Role, role) {
		return true
	}
	for _, assignedRole := range claims.Roles {
		if strings.EqualFold(assignedRole, role) {
			return true
		}
	}
	return false
}

func GenerateJWT(id, username, role string, roles []string, roleID int, warehouseID *string, fullName, secret string, managerUnit, globalWarehouseAccess, globalWarehouseVisibility, mustChangePassword bool) (string, error) {
	expiry := 8 * time.Hour
	if mustChangePassword {
		expiry = 15 * time.Minute
	}

	claims := JWTClaims{
		ID:                        id,
		Username:                  username,
		Role:                      role,
		Roles:                     roles,
		RoleID:                    roleID,
		WarehouseID:               warehouseID,
		FullName:                  fullName,
		GlobalWarehouseAccess:     globalWarehouseAccess,
		GlobalWarehouseVisibility: globalWarehouseVisibility,
		ManagerUnit:               managerUnit,
		MustChangePassword:        mustChangePassword,
		RegisteredClaims: jwt.RegisteredClaims{
			ExpiresAt: jwt.NewNumericDate(time.Now().Add(expiry)),
			IssuedAt:  jwt.NewNumericDate(time.Now()),
		},
	}

	token := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	return token.SignedString([]byte(secret))
}

func GenerateSupabaseAccessToken(userID, secret string, now time.Time) (string, time.Time, error) {
	if len(secret) < 32 {
		return "", time.Time{}, errors.New("SUPABASE_JWT_SECRET must contain at least 32 characters")
	}

	expiresAt := now.Add(5 * time.Minute)
	claims := struct {
		Role string `json:"role"`
		jwt.RegisteredClaims
	}{
		Role: "authenticated",
		RegisteredClaims: jwt.RegisteredClaims{
			Subject:   userID,
			Audience:  jwt.ClaimStrings{"authenticated"},
			IssuedAt:  jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(expiresAt),
		},
	}
	token := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	signed, err := token.SignedString([]byte(secret))
	if err != nil {
		return "", time.Time{}, err
	}
	return signed, expiresAt, nil
}

func ValidateJWT(tokenString, secret string) (*JWTClaims, error) {
	if secret == "" {
		return nil, errors.New("JWT secret belum dikonfigurasi")
	}

	token, err := jwt.ParseWithClaims(tokenString, &JWTClaims{}, func(token *jwt.Token) (interface{}, error) {
		// Tolong menolak algoritma selain HMAC agar token tidak dapat
		// dipalsukan lewat serangan algorithm confusion (mis. alg=none).
		if _, ok := token.Method.(*jwt.SigningMethodHMAC); !ok {
			return nil, fmt.Errorf("algoritma tanda tangan tidak diizinkan: %v", token.Header["alg"])
		}
		return []byte(secret), nil
	})

	if err != nil {
		return nil, err
	}

	if claims, ok := token.Claims.(*JWTClaims); ok && token.Valid {
		return claims, nil
	}

	return nil, errors.New("token tidak valid")
}
