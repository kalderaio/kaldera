package main

import (
	"crypto/ed25519"
	"os"
	"path/filepath"
	"testing"

	"github.com/openkaldera/kaldera/platform/internal/signedtoken"
)

// A rotation adds the new public key next to the old one; an existing private key is never overwritten.
func TestGenerateKey(t *testing.T) {
	dir := t.TempDir()
	pubPath := filepath.Join(dir, "public-keys.json")
	first, err := generateKey(filepath.Join(dir, "a.pem"), pubPath)
	if err != nil {
		t.Fatal(err)
	}
	second, err := generateKey(filepath.Join(dir, "b.pem"), pubPath)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(pubPath)
	keys, err := signedtoken.ParseJWKS(b)
	if err != nil || len(keys) != 2 || keys[first] == nil || keys[second] == nil {
		t.Fatalf("public keys: %v %v", keys, err)
	}
	pemKey, _ := os.ReadFile(filepath.Join(dir, "b.pem"))
	priv, err := signedtoken.ParsePrivateKey(pemKey)
	if err != nil || signedtoken.KeyID(priv.Public().(ed25519.PublicKey)) != second {
		t.Fatalf("private key: %v", err)
	}
	if fi, _ := os.Stat(filepath.Join(dir, "b.pem")); fi.Mode().Perm() != 0o600 {
		t.Errorf("private key mode %v", fi.Mode().Perm())
	}
	if _, err := generateKey(filepath.Join(dir, "a.pem"), pubPath); err == nil {
		t.Fatal("overwrote a private key")
	}
}
