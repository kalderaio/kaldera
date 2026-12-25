// Package release signs and verifies station agent builds. The private key stays with the people who make
// releases, never on the platform: a station runs a build only if its signature verifies with a public key the
// station was installed with, so a compromised platform cannot push code to stations.
package release

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"regexp"
	"strings"
)

var (
	versionPattern  = regexp.MustCompile(`^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$`)
	platformPattern = regexp.MustCompile(`^[a-z0-9]+-[a-z0-9]+$`)
)

// Standard is the flavor of the agent built from this repository. A custom agent, with drivers of its own compiled
// in, has a flavor of its own, and a station only ever installs builds of the flavor it runs.
const Standard = "standard"

// Message is what a signature covers. Every field is in it, so a valid signature cannot be moved to another
// flavor, version, platform or other bytes.
func Message(flavor, version, platform, sha256hex string) []byte {
	return []byte("kaldera-agent-release/v2\n" + flavor + "\n" + version + "\n" + platform + "\n" + strings.ToLower(sha256hex) + "\n")
}

// ProgramMessage is what a program release's signature covers. Its prefix differs from Message, so an agent
// signature can never pass as a program's or the other way round.
func ProgramMessage(name, version, platform, sha256hex string) []byte {
	return []byte("kaldera-program-release/v1\n" + name + "\n" + version + "\n" + platform + "\n" + strings.ToLower(sha256hex) + "\n")
}

var namePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,62}$`)

// CheckProgram validates a program name ("so2-sensor"), a version and a platform; interpreted programs use
// platform "any".
func CheckProgram(name, version, platform string) error {
	if !namePattern.MatchString(name) || name == "agent" {
		return fmt.Errorf("release: invalid program name %q", name)
	}
	if platform == "any" {
		return Check(version, "any-any")
	}
	return Check(version, platform)
}

// SignProgram and VerifyProgram are Sign and Verify for program releases.
func SignProgram(key ed25519.PrivateKey, name, version, platform, sha256hex string) string {
	return base64.StdEncoding.EncodeToString(ed25519.Sign(key, ProgramMessage(name, version, platform, sha256hex)))
}

func VerifyProgram(keys []ed25519.PublicKey, name, version, platform, sha256hex, signature string) error {
	sig, err := base64.StdEncoding.DecodeString(signature)
	if err != nil || len(sig) != ed25519.SignatureSize {
		return ErrBadSignature
	}
	msg := ProgramMessage(name, version, platform, sha256hex)
	for _, k := range keys {
		if ed25519.Verify(k, msg, sig) {
			return nil
		}
	}
	return ErrBadSignature
}

// CheckAgent validates an agent build's flavor ("standard", "acme-counter") as well as what Check does.
func CheckAgent(flavor, version, platform string) error {
	if !namePattern.MatchString(flavor) {
		return fmt.Errorf("release: invalid flavor %q", flavor)
	}
	return Check(version, platform)
}

// Check validates a version ("0.2.0", "0.2.0-rc.1") and a platform ("linux-arm64", "linux-armv7").
func Check(version, platform string) error {
	if !versionPattern.MatchString(version) {
		return fmt.Errorf("release: invalid version %q", version)
	}
	if !platformPattern.MatchString(platform) {
		return fmt.Errorf("release: invalid platform %q (os-arch, e.g. linux-arm64)", platform)
	}
	return nil
}

func Sign(key ed25519.PrivateKey, flavor, version, platform, sha256hex string) string {
	return base64.StdEncoding.EncodeToString(ed25519.Sign(key, Message(flavor, version, platform, sha256hex)))
}

var ErrBadSignature = errors.New("release: signature does not verify with any trusted key")

// Verify accepts a signature made by any of keys; several keys let a key be replaced without a gap.
func Verify(keys []ed25519.PublicKey, flavor, version, platform, sha256hex, signature string) error {
	sig, err := base64.StdEncoding.DecodeString(signature)
	if err != nil || len(sig) != ed25519.SignatureSize {
		return ErrBadSignature
	}
	msg := Message(flavor, version, platform, sha256hex)
	for _, k := range keys {
		if ed25519.Verify(k, msg, sig) {
			return nil
		}
	}
	return ErrBadSignature
}

// GenerateKey returns a new key pair, each as one line of text.
func GenerateKey() (private, public string, err error) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return "", "", err
	}
	return "ed25519-private:" + base64.StdEncoding.EncodeToString(priv.Seed()),
		"ed25519:" + base64.StdEncoding.EncodeToString(pub), nil
}

func ParsePrivateKey(s string) (ed25519.PrivateKey, error) {
	b, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(strings.TrimSpace(s), "ed25519-private:"))
	if err != nil || len(b) != ed25519.SeedSize {
		return nil, errors.New("release: not an ed25519 private key")
	}
	return ed25519.NewKeyFromSeed(b), nil
}

// ParsePublicKeys reads one key per line; blank lines and lines starting with # are ignored.
func ParsePublicKeys(s string) ([]ed25519.PublicKey, error) {
	var out []ed25519.PublicKey
	for _, line := range strings.Split(s, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		b, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(line, "ed25519:"))
		if err != nil || len(b) != ed25519.PublicKeySize {
			return nil, fmt.Errorf("release: not an ed25519 public key: %q", line)
		}
		out = append(out, ed25519.PublicKey(b))
	}
	if len(out) == 0 {
		return nil, errors.New("release: no public keys")
	}
	return out, nil
}
