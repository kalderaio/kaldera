package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"errors"
	"fmt"
	"log/slog"
	"os"

	"github.com/openkaldera/kaldera/platform/internal/iam"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken"
)

// loadKeys reads the keys IAM signs and verifies with, from the environment.
func loadKeys() (iam.Keys, error) {
	var k iam.Keys
	privFile := os.Getenv("IAM_SIGNING_PRIVATE_KEY_FILE")
	if privFile == "" {
		return k, errors.New("IAM_SIGNING_PRIVATE_KEY_FILE is required")
	}
	privBytes, err := os.ReadFile(privFile)
	if err != nil {
		return k, fmt.Errorf("read signing key: %w", err)
	}
	if k.Private, err = signedtoken.ParsePrivateKey(privBytes); err != nil {
		return k, fmt.Errorf("IAM_SIGNING_PRIVATE_KEY_FILE: %w", err)
	}
	if f := os.Getenv("SIGNING_PUBLIC_KEYS_FILE"); f != "" {
		b, err := os.ReadFile(f)
		if err != nil {
			return k, fmt.Errorf("read public keys: %w", err)
		}
		if k.Public, err = signedtoken.ParseJWKS(b); err != nil {
			return k, err
		}
	}
	return k, nil
}

func keysCmd(args []string) int {
	if len(args) != 3 || args[0] != "generate" {
		fmt.Fprintln(os.Stderr, "usage: iam keys generate PRIVATE PUBLIC")
		return 2
	}
	kid, err := generateKey(args[1], args[2])
	if err != nil {
		slog.Error("keys generate failed", "err", err)
		return 1
	}
	fmt.Printf("wrote the signing key %s to %s and added its public key to %s\n", kid, args[1], args[2])
	return 0
}

// generateKey writes a new private key to privPath, which must not exist, and adds its public key to the JWKS file
// pubPath, keeping the keys already there.
func generateKey(privPath, pubPath string) (string, error) {
	keys := map[string]ed25519.PublicKey{}
	if b, err := os.ReadFile(pubPath); err == nil {
		if keys, err = signedtoken.ParseJWKS(b); err != nil {
			return "", err
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return "", err
	}
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return "", err
	}
	kid := signedtoken.KeyID(pub)
	keys[kid] = pub
	pemKey, err := signedtoken.MarshalPrivateKey(priv)
	if err != nil {
		return "", err
	}
	jwks, err := signedtoken.MarshalJWKS(keys)
	if err != nil {
		return "", err
	}
	f, err := os.OpenFile(privPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return "", err
	}
	if _, err := f.Write(pemKey); err != nil {
		f.Close()
		return "", err
	}
	if err := f.Close(); err != nil {
		return "", err
	}
	tmp := pubPath + ".tmp"
	if err := os.WriteFile(tmp, append(jwks, '\n'), 0o644); err != nil {
		return "", err
	}
	if err := os.Rename(tmp, pubPath); err != nil {
		return "", err
	}
	return kid, nil
}
