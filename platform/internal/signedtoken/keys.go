package signedtoken

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"sort"
)

// JWK is one Ed25519 public key in JSON Web Key form (RFC 8037).
type JWK struct {
	Kty string `json:"kty"`
	Crv string `json:"crv"`
	X   string `json:"x"`
	Kid string `json:"kid"`
	Alg string `json:"alg,omitempty"`
	Use string `json:"use,omitempty"`
}

// JWKS is a set of public keys: the file services read and what IAM serves at GET /v1/keys.
type JWKS struct {
	Keys []JWK `json:"keys"`
}

// KeyID is the id a public key is published under: the first 16 characters of its RFC 7638 thumbprint.
func KeyID(pub ed25519.PublicKey) string {
	sum := sha256.Sum256([]byte(`{"crv":"Ed25519","kty":"OKP","x":"` + enc.EncodeToString(pub) + `"}`))
	return enc.EncodeToString(sum[:])[:16]
}

// MarshalJWKS returns keys as a JWKS document, sorted by key id.
func MarshalJWKS(keys map[string]ed25519.PublicKey) ([]byte, error) {
	set := JWKS{Keys: []JWK{}}
	for kid, pub := range keys {
		set.Keys = append(set.Keys, JWK{Kty: "OKP", Crv: "Ed25519", X: enc.EncodeToString(pub), Kid: kid, Alg: "EdDSA", Use: "sig"})
	}
	sort.Slice(set.Keys, func(i, j int) bool { return set.Keys[i].Kid < set.Keys[j].Kid })
	return json.MarshalIndent(set, "", "  ")
}

// ParseJWKS reads a JWKS document holding at least one Ed25519 key.
func ParseJWKS(b []byte) (map[string]ed25519.PublicKey, error) {
	var set JWKS
	if err := json.Unmarshal(b, &set); err != nil {
		return nil, fmt.Errorf("signedtoken: parse public keys: %w", err)
	}
	keys := make(map[string]ed25519.PublicKey, len(set.Keys))
	for _, k := range set.Keys {
		if k.Kty != "OKP" || k.Crv != "Ed25519" || (k.Alg != "" && k.Alg != "EdDSA") || (k.Use != "" && k.Use != "sig") {
			return nil, fmt.Errorf("signedtoken: key %q is not an Ed25519 signing key", k.Kid)
		}
		if !kidRe.MatchString(k.Kid) {
			return nil, ErrBadKeyID
		}
		pub, err := decode.DecodeString(k.X)
		if err != nil || len(pub) != ed25519.PublicKeySize {
			return nil, fmt.Errorf("signedtoken: key %q: %w", k.Kid, ErrBadKey)
		}
		if prev, ok := keys[k.Kid]; ok && !bytes.Equal(prev, pub) {
			return nil, fmt.Errorf("signedtoken: two keys named %q", k.Kid)
		}
		keys[k.Kid] = pub
	}
	if len(keys) == 0 {
		return nil, fmt.Errorf("signedtoken: no public keys")
	}
	return keys, nil
}

// ParsePrivateKey reads an Ed25519 private key: PKCS #8 PEM or a raw 32-byte seed. Text such as a hex string is
// refused, so a stray secret file cannot become a predictable seed.
func ParsePrivateKey(b []byte) (ed25519.PrivateKey, error) {
	if block, _ := pem.Decode(b); block != nil {
		if block.Type != "PRIVATE KEY" {
			return nil, ErrBadKey
		}
		k, err := x509.ParsePKCS8PrivateKey(block.Bytes)
		if err != nil {
			return nil, fmt.Errorf("signedtoken: %w", err)
		}
		priv, ok := k.(ed25519.PrivateKey)
		if !ok {
			return nil, ErrBadKey
		}
		return priv, nil
	}
	if len(b) == ed25519.SeedSize {
		return ed25519.NewKeyFromSeed(b), nil
	}
	return nil, ErrBadKey
}

// MarshalPrivateKey returns priv as PKCS #8 PEM.
func MarshalPrivateKey(priv ed25519.PrivateKey) ([]byte, error) {
	der, err := x509.MarshalPKCS8PrivateKey(priv)
	if err != nil {
		return nil, err
	}
	return pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}), nil
}
