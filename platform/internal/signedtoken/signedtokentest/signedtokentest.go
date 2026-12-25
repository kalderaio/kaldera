// Package signedtokentest signs tokens in tests the way IAM does, with a fixed Ed25519 key.
package signedtokentest

import (
	"crypto/ed25519"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/signedtoken"
)

var (
	// Private is IAM's key in tests.
	Private = ed25519.NewKeyFromSeed([]byte(strings.Repeat("t", ed25519.SeedSize)))
	// KID is its key id.
	KID = signedtoken.KeyID(Private.Public().(ed25519.PublicKey))
)

// PublicKeys returns the set a verifier needs.
func PublicKeys() map[string]ed25519.PublicKey {
	return map[string]ed25519.PublicKey{KID: Private.Public().(ed25519.PublicKey)}
}

// Sign returns a token for c issued at now.
func Sign(t testing.TB, c signedtoken.Claims, now time.Time) string {
	t.Helper()
	tok, err := signedtoken.SignEd25519(c, Private, KID, now)
	if err != nil {
		t.Fatal(err)
	}
	return tok
}

// WritePublicKeys writes the public keys file into dir and returns its path.
func WritePublicKeys(t testing.TB, dir string) string {
	t.Helper()
	b, err := signedtoken.MarshalJWKS(PublicKeys())
	if err != nil {
		t.Fatal(err)
	}
	p := filepath.Join(dir, "public-keys.json")
	if err := os.WriteFile(p, b, 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}
