package access

import (
	"errors"
	"strings"
	"unicode/utf8"

	"golang.org/x/crypto/ssh"
)

const (
	MinReason       = 8
	MaxReason       = 500
	MinMinutes      = 15
	MaxMinutes      = 480
	DefaultMinutes  = 60
	maxPublicKeyLen = 4096

	MinStationMinutes     = 5
	MaxStationMinutes     = 120
	DefaultStationMinutes = 30
)

var ErrInvalid = errors.New("invalid request")

type invalid string

func (e invalid) Error() string { return string(e) }
func (e invalid) Unwrap() error { return ErrInvalid }

// ParsePublicKey accepts one OpenSSH Ed25519 public key line. It returns the key and its SHA256 fingerprint.
func ParsePublicKey(line string) (ssh.PublicKey, string, error) {
	line = strings.TrimSpace(line)
	if line == "" {
		return nil, "", invalid("public_key is required")
	}
	if len(line) > maxPublicKeyLen || strings.ContainsAny(line, "\r\n") {
		return nil, "", invalid("public_key must be a single OpenSSH public key line")
	}
	if strings.Contains(line, "PRIVATE KEY") {
		return nil, "", invalid("that is a private key: paste the .pub file, and keep the private key on your machine")
	}
	pub, _, opts, rest, err := ssh.ParseAuthorizedKey([]byte(line))
	if err != nil {
		return nil, "", invalid("public_key is not an OpenSSH public key")
	}
	if len(opts) > 0 || len(strings.TrimSpace(string(rest))) > 0 {
		return nil, "", invalid("public_key must be a single key without options")
	}
	if _, isCert := pub.(*ssh.Certificate); isCert {
		return nil, "", invalid("public_key must be a key, not a certificate")
	}
	if pub.Type() != ssh.KeyAlgoED25519 {
		return nil, "", invalid("only Ed25519 keys are accepted (ssh-keygen -t ed25519)")
	}
	return pub, ssh.FingerprintSHA256(pub), nil
}

func CheckReason(s string) (string, error) {
	s = strings.TrimSpace(s)
	if n := utf8.RuneCountInString(s); n < MinReason || n > MaxReason {
		return "", invalid("reason must be 8 to 500 characters")
	}
	return s, nil
}

func CheckMinutes(m int) (int, error) {
	if m == 0 {
		return DefaultMinutes, nil
	}
	if m < MinMinutes || m > MaxMinutes {
		return 0, invalid("duration_minutes must be 15 to 480")
	}
	return m, nil
}

func CheckStationMinutes(m int) (int, error) {
	if m == 0 {
		return DefaultStationMinutes, nil
	}
	if m < MinStationMinutes || m > MaxStationMinutes {
		return 0, invalid("duration_minutes must be 5 to 120")
	}
	return m, nil
}
