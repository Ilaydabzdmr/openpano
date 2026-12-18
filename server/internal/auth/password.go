// Package auth is the identity and access layer: local accounts, browser
// sessions, personal API tokens, board ownership with "knocking" (kapi calma),
// and rate limits. It decides who may do what; the board, ws, blob and grpc
// packages only ask it. See docs/mimari.md, section 14.
package auth

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"

	"golang.org/x/crypto/argon2"
)

// Argon2Params are the argon2id cost settings used for new password hashes.
// The settings are stored inside every hash, so changing them later does not
// break old hashes. Tests lower them to stay fast.
type Argon2Params struct {
	Time    uint32
	MemoryK uint32 // KiB
	Threads uint8
}

// Params is what HashPassword uses (OWASP's second recommended argon2id setting).
var Params = Argon2Params{Time: 2, MemoryK: 19 * 1024, Threads: 1}

const (
	saltLen = 16
	keyLen  = 32
)

// HashPassword returns an encoded argon2id hash:
// $argon2id$v=19$m=19456,t=2,p=1$<salt>$<key> (base64, no padding).
func HashPassword(pw string) (string, error) {
	salt := make([]byte, saltLen)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	p := Params
	key := argon2.IDKey([]byte(pw), salt, p.Time, p.MemoryK, p.Threads, keyLen)
	enc := base64.RawStdEncoding
	return fmt.Sprintf("$argon2id$v=%d$m=%d,t=%d,p=%d$%s$%s", argon2.Version, p.MemoryK, p.Time, p.Threads, enc.EncodeToString(salt), enc.EncodeToString(key)), nil
}

// CheckPassword reports whether pw matches an encoded hash. A malformed hash
// never matches.
func CheckPassword(encoded, pw string) bool {
	parts := strings.Split(encoded, "$")
	if len(parts) != 6 || parts[1] != "argon2id" {
		return false
	}
	var version int
	if _, err := fmt.Sscanf(parts[2], "v=%d", &version); err != nil || version != argon2.Version {
		return false
	}
	var p Argon2Params
	var threads uint
	if _, err := fmt.Sscanf(parts[3], "m=%d,t=%d,p=%d", &p.MemoryK, &p.Time, &threads); err != nil {
		return false
	}
	p.Threads = uint8(threads)
	if p.MemoryK > 1<<20 || p.Time > 20 || p.Threads == 0 { // refuse absurd costs from a damaged file
		return false
	}
	enc := base64.RawStdEncoding
	salt, err1 := enc.DecodeString(parts[4])
	want, err2 := enc.DecodeString(parts[5])
	if err1 != nil || err2 != nil || len(want) == 0 {
		return false
	}
	got := argon2.IDKey([]byte(pw), salt, p.Time, p.MemoryK, p.Threads, uint32(len(want)))
	return subtle.ConstantTimeCompare(got, want) == 1
}

// Password and username rules.
const (
	MinPassword = 8
	MaxPassword = 128
)

var errUsername = errors.New("username must be 2-32 characters: letters, digits, dot, dash or underscore")

// ValidUsername checks a name; names are unique ignoring case.
func ValidUsername(s string) error {
	if len(s) < 2 || len(s) > 32 {
		return errUsername
	}
	for _, r := range s {
		ok := r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '.' || r == '-' || r == '_'
		if !ok {
			return errUsername
		}
	}
	return nil
}

// ValidPassword checks length only; no composition rules.
func ValidPassword(s string) error {
	if len(s) < MinPassword {
		return fmt.Errorf("password must be at least %d characters", MinPassword)
	}
	if len(s) > MaxPassword {
		return fmt.Errorf("password must be at most %d characters", MaxPassword)
	}
	return nil
}

func randomString(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic(err) // the system random source failing is not recoverable
	}
	return base64.RawURLEncoding.EncodeToString(b)
}
