package broadcast

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/apierr"
)

// A channel secret (an access token, an SMTP password, an API key, a bot token) is never stored in the clear,
// returned or logged. It is either sealed with the service's key (AES-256-GCM) or a reference to where the secret
// store put it: ref:env:NAME (an environment variable named BROADCAST_…) or ref:file:NAME (a file in the secrets
// directory, as an external secret mounts it).
type storedSecret struct {
	Sealed string `json:"sealed,omitempty"`
	Ref    string `json:"ref,omitempty"`
}

type Sealer struct {
	aead cipher.AEAD
	// keyID tells which key sealed a value, so a rotated key fails clearly instead of decrypting garbage.
	keyID string
}

// NewSealer takes a 32-byte key, raw or as hex or base64 text (as a key file holds it).
func NewSealer(key []byte) (*Sealer, error) {
	k := strings.TrimSpace(string(key))
	var raw []byte
	if b, err := hex.DecodeString(k); err == nil && len(b) == 32 {
		raw = b
	} else if b, err := base64.StdEncoding.DecodeString(k); err == nil && len(b) == 32 {
		raw = b
	} else if len(key) == 32 {
		raw = key
	} else {
		return nil, errors.New("the secrets key must be 32 bytes (raw, hex or base64)")
	}
	block, err := aes.NewCipher(raw)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	sum := sha256.Sum256(raw)
	return &Sealer{aead: aead, keyID: hex.EncodeToString(sum[:4])}, nil
}

func (s *Sealer) seal(plain, channel, name string) string {
	nonce := make([]byte, s.aead.NonceSize())
	_, _ = rand.Read(nonce)
	out := s.aead.Seal(nonce, nonce, []byte(plain), []byte(channel+"/"+name))
	return "v1:" + s.keyID + ":" + base64.StdEncoding.EncodeToString(out)
}

func (s *Sealer) open(sealed, channel, name string) (string, error) {
	parts := strings.SplitN(sealed, ":", 3)
	if len(parts) != 3 || parts[0] != "v1" {
		return "", errors.New("unknown sealed secret format")
	}
	if parts[1] != s.keyID {
		return "", errors.New("the secret was sealed with another key")
	}
	b, err := base64.StdEncoding.DecodeString(parts[2])
	if err != nil || len(b) < s.aead.NonceSize() {
		return "", errors.New("corrupt sealed secret")
	}
	plain, err := s.aead.Open(nil, b[:s.aead.NonceSize()], b[s.aead.NonceSize():], []byte(channel+"/"+name))
	if err != nil {
		return "", errors.New("the secret does not open with this key")
	}
	return string(plain), nil
}

// SecretResolver reads referenced secrets.
type SecretResolver struct {
	// Dir holds the files ref:file: names (one secret per file).
	Dir string
}

var (
	envRefRe  = regexp.MustCompile(`^BROADCAST_[A-Z0-9_]{1,64}$`)
	fileRefRe = regexp.MustCompile(`^[A-Za-z0-9._-]{1,128}$`)
)

// checkRef refuses references outside what the service may read: environment variables named BROADCAST_… and
// files directly in the secrets directory.
func checkRef(ref string) {
	switch {
	case strings.HasPrefix(ref, "ref:env:"):
		if !envRefRe.MatchString(strings.TrimPrefix(ref, "ref:env:")) {
			api.BadField("secrets", "a secret reference ref:env:NAME must name a variable starting BROADCAST_")
		}
	case strings.HasPrefix(ref, "ref:file:"):
		n := strings.TrimPrefix(ref, "ref:file:")
		if !fileRefRe.MatchString(n) || n == "." || n == ".." {
			api.BadField("secrets", "a secret reference ref:file:NAME must name a file in the secrets directory")
		}
	default:
		api.BadField("secrets", "a secret reference is ref:env:NAME or ref:file:NAME")
	}
}

func (r SecretResolver) resolve(ref string) (string, error) {
	switch {
	case strings.HasPrefix(ref, "ref:env:"):
		v, ok := os.LookupEnv(strings.TrimPrefix(ref, "ref:env:"))
		if !ok || v == "" {
			return "", fmt.Errorf("%s is not set", strings.TrimPrefix(ref, "ref:env:"))
		}
		return v, nil
	case strings.HasPrefix(ref, "ref:file:"):
		if r.Dir == "" {
			return "", errors.New("no secrets directory")
		}
		b, err := os.ReadFile(filepath.Join(r.Dir, filepath.Base(strings.TrimPrefix(ref, "ref:file:"))))
		if err != nil {
			return "", fmt.Errorf("secret file %s cannot be read", strings.TrimPrefix(ref, "ref:file:"))
		}
		return strings.TrimSpace(string(b)), nil
	}
	return "", errors.New("unknown secret reference")
}

// storeSecret turns a value written through the API into what is stored.
func (s *Service) storeSecret(channel, name, value string) storedSecret {
	if strings.HasPrefix(value, "ref:") {
		checkRef(value)
		return storedSecret{Ref: value}
	}
	if s.Sealer == nil {
		api.Refuse(apierr.BroadcastSecretsNotConfigured, "secrets cannot be stored here (no encryption key is configured): give a reference, ref:env:BROADCAST_NAME or ref:file:NAME")
	}
	return storedSecret{Sealed: s.Sealer.seal(value, channel, name)}
}

// creds hands a provider the channel's settings and a reader for its secrets.
func (s *Service) creds(ch *Channel) Creds {
	cfg := map[string]string{}
	for k, v := range ch.Config {
		cfg[k] = v
	}
	secrets := ch.X.Secrets
	return Creds{Config: cfg, Secret: func(name string) (string, error) {
		st, ok := secrets[name]
		switch {
		case !ok:
			return "", fmt.Errorf("%s is not set", name)
		case st.Ref != "":
			return s.Resolver.resolve(st.Ref)
		case s.Sealer == nil:
			return "", errors.New("no key to open stored secrets")
		}
		return s.Sealer.open(st.Sealed, ch.ID, name)
	}}
}
