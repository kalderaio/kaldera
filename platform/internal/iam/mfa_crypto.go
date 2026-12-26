package iam

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base32"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// TOTP (RFC 6238): SHA-1, 6 digits, 30-second steps; a code is accepted one step either side for clock skew, and
// each step at most once.
const (
	totpPeriod  = 30
	totpDigits  = 6
	totpSkew    = 1
	totpSecretN = 20
)

var b32 = base32.StdEncoding.WithPadding(base32.NoPadding)

func totpCode(secret []byte, step int64) string {
	var msg [8]byte
	binary.BigEndian.PutUint64(msg[:], uint64(step))
	m := hmac.New(sha1.New, secret)
	m.Write(msg[:])
	sum := m.Sum(nil)
	off := sum[len(sum)-1] & 0x0f
	v := binary.BigEndian.Uint32(sum[off:off+4]) & 0x7fffffff
	return fmt.Sprintf("%06d", v%1_000_000)
}

func totpStep(t time.Time) int64 { return t.Unix() / totpPeriod }

// totpMatch returns the step code matches at now, refusing steps at or before lastStep (a replay).
func totpMatch(secret []byte, code string, now time.Time, lastStep int64) (int64, bool) {
	code = strings.ReplaceAll(strings.TrimSpace(code), " ", "")
	if len(code) != totpDigits {
		return 0, false
	}
	if _, err := strconv.Atoi(code); err != nil {
		return 0, false
	}
	cur := totpStep(now)
	for st := cur - totpSkew; st <= cur+totpSkew; st++ {
		if st > lastStep && subtle.ConstantTimeCompare([]byte(totpCode(secret, st)), []byte(code)) == 1 {
			return st, true
		}
	}
	return 0, false
}

// totpURI is the otpauth URI authenticator apps read from a QR code.
func totpURI(issuer, account string, secret []byte) string {
	label := url.PathEscape(issuer + ":" + account)
	q := url.Values{"secret": {b32.EncodeToString(secret)}, "issuer": {issuer}, "algorithm": {"SHA1"},
		"digits": {strconv.Itoa(totpDigits)}, "period": {strconv.Itoa(totpPeriod)}}
	return "otpauth://totp/" + label + "?" + q.Encode()
}

// mfaKeys derive from one 32-byte key from the secret store: one seals TOTP secrets, one keys the recovery-code
// hashes, so a copy of the database alone opens neither.
type mfaKeys struct {
	aead     cipher.AEAD
	keyID    string
	recovery []byte
	audit    []byte
}

// parseMFAKey takes 32 bytes, raw or as hex or base64 text.
func parseMFAKey(key []byte) ([]byte, error) {
	k := strings.TrimSpace(string(key))
	if b, err := hex.DecodeString(k); err == nil && len(b) == 32 {
		return b, nil
	}
	if b, err := base64.StdEncoding.DecodeString(k); err == nil && len(b) == 32 {
		return b, nil
	}
	if len(key) == 32 {
		return key, nil
	}
	return nil, errors.New("iam: the MFA key must be 32 bytes (raw, hex or base64)")
}

func newMFAKeys(key []byte) (*mfaKeys, error) {
	raw, err := parseMFAKey(key)
	if err != nil {
		return nil, err
	}
	derive := func(label string) []byte {
		m := hmac.New(sha256.New, raw)
		m.Write([]byte(label))
		return m.Sum(nil)
	}
	block, err := aes.NewCipher(derive("kaldera iam totp secrets"))
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	sum := sha256.Sum256(raw)
	return &mfaKeys{aead: aead, keyID: hex.EncodeToString(sum[:4]), recovery: derive("kaldera iam recovery codes"),
		audit: derive("kaldera iam audit trail")}, nil
}

func totpAAD(userID int64) []byte { return []byte("totp:" + strconv.FormatInt(userID, 10)) }

func (k *mfaKeys) seal(plain []byte, userID int64) string {
	nonce := make([]byte, k.aead.NonceSize())
	_, _ = rand.Read(nonce)
	return "v1:" + k.keyID + ":" + base64.StdEncoding.EncodeToString(k.aead.Seal(nonce, nonce, plain, totpAAD(userID)))
}

func (k *mfaKeys) open(sealed string, userID int64) ([]byte, error) {
	parts := strings.SplitN(sealed, ":", 3)
	if len(parts) != 3 || parts[0] != "v1" {
		return nil, errors.New("iam: unknown sealed secret format")
	}
	if parts[1] != k.keyID {
		return nil, errors.New("iam: the TOTP secret was sealed with another MFA key")
	}
	b, err := base64.StdEncoding.DecodeString(parts[2])
	if err != nil || len(b) < k.aead.NonceSize() {
		return nil, errors.New("iam: corrupt sealed secret")
	}
	plain, err := k.aead.Open(nil, b[:k.aead.NonceSize()], b[k.aead.NonceSize():], totpAAD(userID))
	if err != nil {
		return nil, errors.New("iam: the TOTP secret does not open with this MFA key")
	}
	return plain, nil
}

// Recovery codes: 12 characters from an alphabet without look-alikes (about 59 bits), shown as xxxx-xxxx-xxxx.
const (
	recoveryCodeCount = 10
	recoveryAlphabet  = "abcdefghjkmnpqrstuvwxyz23456789"
)

func newRecoveryCode() string {
	var b [12]byte
	out := make([]byte, 0, 14)
	for i := range b {
		var r [1]byte
		for {
			_, _ = rand.Read(r[:])
			if int(r[0]) < 256-256%len(recoveryAlphabet) {
				break
			}
		}
		if i == 4 || i == 8 {
			out = append(out, '-')
		}
		out = append(out, recoveryAlphabet[int(r[0])%len(recoveryAlphabet)])
	}
	return string(out)
}

func normaliseRecoveryCode(code string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(code) {
		if r != '-' && r != ' ' {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// hashRecoveryCode is keyed, so the stored hashes cannot be searched without the MFA key.
func (k *mfaKeys) hashRecoveryCode(userID int64, code string) []byte {
	m := hmac.New(sha256.New, k.recovery)
	m.Write([]byte(strconv.FormatInt(userID, 10) + ":" + normaliseRecoveryCode(code)))
	return m.Sum(nil)
}

// randomToken returns a URL-safe random string and the SHA-256 it is stored under.
func randomToken() (string, []byte) {
	var b [32]byte
	_, _ = rand.Read(b[:])
	tok := base64.RawURLEncoding.EncodeToString(b[:])
	return tok, tokenHash(tok)
}

func tokenHash(tok string) []byte {
	sum := sha256.Sum256([]byte(tok))
	return sum[:]
}
