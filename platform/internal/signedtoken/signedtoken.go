// Package signedtoken issues and verifies the access tokens that IAM hands out.
//
// Format v1: base64url(JSON claims) ".v1." kid "." base64url(Ed25519 signature of everything before the last dot).
// Only IAM holds the private key. Services verify tokens locally with IAM's public keys, so a request never needs a
// call to IAM and a service cannot mint a token. The key id names the public key that verifies the token, so keys
// can rotate. The claims come first, so a client can read them without parsing the rest. Tokens expire. Revoking a
// user stops new tokens; existing ones end at their expiry.
//
// A token names a principal and nothing about what it may do: services ask the authorization model.
package signedtoken

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"regexp"
	"strings"
	"time"
)

// Kinds of token.
const (
	KindUser     = "user"     // a person's sign-in
	KindExchange = "exchange" // a console app acting for the person who signed in
	KindService  = "service"  // a service account
	KindDevice   = "device"   // a station's agent or a gateway
	// KindDelegated is a service acting for a person (act names the service, aud the app). It never carries amr or
	// auth_time, so it can never pass step-up.
	KindDelegated = "delegated"
)

// Claims is the signed payload.
type Claims struct {
	// Subject is the principal's id: an email for user, exchange and delegated tokens, a service name, or a device id.
	Subject   string `json:"sub"`
	Kind      string `json:"kind"`
	IssuedAt  int64  `json:"iat"`
	ExpiresAt int64  `json:"exp"`
	// ID is "st-<row id>" for service and device tokens, so they can be revoked.
	ID string `json:"jti,omitempty"`
	// Session is the sign-in ("ss-…") a person's token comes from, on user, exchange and delegated tokens: ending the
	// session ends them all.
	Session string `json:"sid,omitempty"`
	// Audience is the app an exchange or delegated token was issued to.
	Audience string `json:"aud,omitempty"`
	// Actor is the service a delegated token was issued to (service:<name>), acting for Subject.
	Actor string `json:"act,omitempty"`
	// AMR is how a person proved who they are (RFC 8176): pwd, plus mfa and the method (hwk, otp, rcv) after a
	// second factor. User and exchange tokens only.
	AMR []string `json:"amr,omitempty"`
	// AuthTime is when the person last proved it, at sign-in or a later step-up (unix seconds).
	AuthTime int64 `json:"auth_time,omitempty"`
}

var (
	ErrMalformed  = errors.New("signedtoken: malformed token")
	ErrSignature  = errors.New("signedtoken: bad signature")
	ErrExpired    = errors.New("signedtoken: expired")
	ErrBadKey     = errors.New("signedtoken: not an Ed25519 key")
	ErrBadKeyID   = errors.New("signedtoken: key id must be 1 to 64 characters of A-Z, a-z, 0-9, _ and -")
	ErrUnknownKey = errors.New("signedtoken: unknown key id")
)

var (
	enc    = base64.RawURLEncoding
	decode = base64.RawURLEncoding.Strict()
	kidRe  = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
)

// Version is the token format, the second segment of every token.
const Version = "v1"

// SignEd25519 returns a token for c signed with priv, whose public key is published as kid. It fills in IssuedAt
// from now.
func SignEd25519(c Claims, priv ed25519.PrivateKey, kid string, now time.Time) (string, error) {
	if len(priv) != ed25519.PrivateKeySize {
		return "", ErrBadKey
	}
	if !kidRe.MatchString(kid) {
		return "", ErrBadKeyID
	}
	c.IssuedAt = now.Unix()
	payload, err := json.Marshal(c)
	if err != nil {
		return "", err
	}
	signed := enc.EncodeToString(payload) + "." + Version + "." + kid
	return signed + "." + enc.EncodeToString(ed25519.Sign(priv, []byte(signed))), nil
}

// KeySet is what a verifier trusts.
type KeySet struct {
	// Public holds the Ed25519 public keys by key id.
	Public map[string]ed25519.PublicKey
}

// Verify checks the signature and expiry and returns the claims.
func (k KeySet) Verify(token string, now time.Time) (Claims, error) {
	var c Claims
	parts := strings.Split(token, ".")
	for _, p := range parts {
		if p == "" {
			return c, ErrMalformed
		}
	}
	if len(parts) != 4 || parts[1] != Version {
		return c, ErrMalformed
	}
	pub, ok := k.Public[parts[2]]
	if !ok || len(pub) != ed25519.PublicKeySize {
		return c, ErrUnknownKey
	}
	sig, err := decode.DecodeString(parts[3])
	if err != nil || len(sig) != ed25519.SignatureSize {
		return c, ErrMalformed
	}
	if !ed25519.Verify(pub, []byte(parts[0]+"."+parts[1]+"."+parts[2]), sig) {
		return c, ErrSignature
	}
	payload, err := decode.DecodeString(parts[0])
	if err != nil {
		return c, ErrMalformed
	}
	if err := json.Unmarshal(payload, &c); err != nil {
		return c, ErrMalformed
	}
	if !actorFits(c) {
		return c, ErrMalformed
	}
	if c.ExpiresAt == 0 {
		if !NeverExpires(c) {
			return c, ErrExpired
		}
		return c, nil
	}
	if now.Unix() >= c.ExpiresAt {
		return c, ErrExpired
	}
	return c, nil
}

// actorFits holds when only a delegated token names an actor, and a delegated token names a service and an app and
// carries no proof of a sign-in.
func actorFits(c Claims) bool {
	if c.Kind != KindDelegated {
		return c.Actor == ""
	}
	name, ok := strings.CutPrefix(c.Actor, "service:")
	return ok && name != "" && c.Audience != "" && c.ExpiresAt != 0 && len(c.AMR) == 0 && c.AuthTime == 0
}

// NeverExpires reports whether claims without an expiry are acceptable: only a revocable device token. A station on
// a volcano's summit may not be reached for years, so its token cannot be renewed by a visit; revocation is how it is
// withdrawn. No other token may lack an expiry.
func NeverExpires(c Claims) bool {
	return c.Kind == KindDevice && c.ID != "" && c.Subject != "" && !strings.ContainsAny(c.Subject, "*?:#/ ")
}
