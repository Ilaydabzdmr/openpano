package doc

import (
	"errors"
	"strings"
)

// Fractional indexing: a sort key is a string over the digits 0-9A-Za-z, compared
// byte by byte (which matches the digit order). Between two keys there is always
// another one, so a card can be put between two neighbours by writing one new key
// on that card alone. Two clients that insert at the same spot may pick the same
// key; readers break the tie by card id (see Children), so every replica shows
// the same order without a list CRDT. Keys never end in "0" (that would leave no
// room below them).
const fracDigits = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"

const maxKeyLen = 64

func fracIndex(c byte) int { return strings.IndexByte(fracDigits, c) }

// ValidKey reports whether s is a well-formed key.
func ValidKey(s string) bool {
	if s == "" || len(s) > maxKeyLen || s[len(s)-1] == '0' {
		return false
	}
	for i := 0; i < len(s); i++ {
		if fracIndex(s[i]) < 0 {
			return false
		}
	}
	return true
}

// KeyBetween returns a key strictly between a and b. An empty a means "before
// everything", an empty b means "after everything".
func KeyBetween(a, b string) (string, error) {
	if a != "" && !ValidKey(a) || b != "" && !ValidKey(b) {
		return "", errors.New("bad key")
	}
	if b != "" && a >= b {
		return "", errors.New("keys out of order")
	}
	return midpoint(a, b), nil
}

// midpoint: a < b (b == "" is infinity), a == "" is the lowest key.
func midpoint(a, b string) string {
	if b != "" {
		n := 0
		for n < len(b) {
			ca := byte('0')
			if n < len(a) {
				ca = a[n]
			}
			if ca != b[n] {
				break
			}
			n++
		}
		if n > 0 {
			rest := ""
			if n < len(a) {
				rest = a[n:]
			}
			return b[:n] + midpoint(rest, b[n:])
		}
	}
	da, db := 0, len(fracDigits)
	if a != "" {
		da = fracIndex(a[0])
	}
	if b != "" {
		db = fracIndex(b[0])
	}
	if db-da > 1 {
		// Appending and prepending are the common cases (a new card at the end or the
		// top): step by one so a long run of them grows the key slowly.
		switch {
		case b == "":
			return string(fracDigits[da+1])
		case a == "":
			return string(fracDigits[db-1])
		}
		return string(fracDigits[(da+db+1)/2])
	}
	if len(b) > 1 {
		return b[:1]
	}
	rest := ""
	if len(a) > 1 {
		rest = a[1:]
	}
	return string(fracDigits[da]) + midpoint(rest, "")
}
