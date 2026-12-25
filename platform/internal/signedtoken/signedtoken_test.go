package signedtoken

import (
	"crypto/ed25519"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"strconv"
	"strings"
	"testing"
	"time"
)

var (
	priv = ed25519.NewKeyFromSeed([]byte(strings.Repeat("s", 32)))
	pub  = priv.Public().(ed25519.PublicKey)
	kid  = KeyID(pub)
	keys = KeySet{Public: map[string]ed25519.PublicKey{kid: pub}}
)

func sign(t *testing.T, c Claims, now time.Time) string {
	t.Helper()
	tok, err := SignEd25519(c, priv, kid, now)
	if err != nil {
		t.Fatal(err)
	}
	return tok
}

func TestRoundTrip(t *testing.T) {
	now := time.Date(2026, 10, 16, 12, 0, 0, 0, time.UTC)
	tok := sign(t, Claims{Subject: "alice@x.test", ExpiresAt: now.Add(time.Hour).Unix(), Kind: KindUser}, now)
	if parts := strings.Split(tok, "."); len(parts) != 4 || parts[1] != "v1" || parts[2] != kid {
		t.Fatalf("token shape %d parts", len(parts))
	}
	c, err := keys.Verify(tok, now.Add(time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	if c.Subject != "alice@x.test" || c.Kind != KindUser || c.IssuedAt != now.Unix() {
		t.Fatalf("claims = %+v", c)
	}
}

// Tokens signed before permissions left them still verify; the old claims are ignored.
func TestOldClaimsAreIgnored(t *testing.T) {
	now := time.Now()
	payload := `{"sub":"alice@x.test","kind":"user","iat":1,"exp":` + strconv.FormatInt(now.Add(time.Hour).Unix(), 10) +
		`,"scopes":["admin"],"groups":["staff"],"apps":["picker"]}`
	signed := enc.EncodeToString([]byte(payload)) + ".v1." + kid
	c, err := keys.Verify(signed+"."+enc.EncodeToString(ed25519.Sign(priv, []byte(signed))), now)
	if err != nil || c.Subject != "alice@x.test" || c.Kind != KindUser {
		t.Fatalf("claims = %+v, %v", c, err)
	}
}

func TestTamperedPayloadIsRejected(t *testing.T) {
	now := time.Now()
	tok := sign(t, Claims{Subject: "viewer@x.test", Kind: KindUser, ExpiresAt: now.Add(time.Hour).Unix()}, now)
	parts := strings.Split(tok, ".")
	forged := sign(t, Claims{Subject: "admin@x.test", Kind: KindUser, ExpiresAt: now.Add(time.Hour).Unix()}, now)
	forgedBody := strings.Split(forged, ".")[0]
	if _, err := keys.Verify(forgedBody+"."+strings.Join(parts[1:], "."), now); !errors.Is(err, ErrSignature) {
		t.Fatalf("forged payload: %v", err)
	}
	if _, err := keys.Verify(tok, now); err != nil {
		t.Fatalf("original still valid: %v", err)
	}
}

func TestWrongKeyAndExpiry(t *testing.T) {
	now := time.Now()
	tok := sign(t, Claims{Subject: "x", ExpiresAt: now.Add(time.Minute).Unix()}, now)
	otherPub, _, _ := ed25519.GenerateKey(rand.Reader)
	if _, err := (KeySet{Public: map[string]ed25519.PublicKey{kid: otherPub}}).Verify(tok, now); !errors.Is(err, ErrSignature) {
		t.Fatalf("wrong key: %v", err)
	}
	if _, err := (KeySet{Public: map[string]ed25519.PublicKey{"other": pub}}).Verify(tok, now); !errors.Is(err, ErrUnknownKey) {
		t.Fatalf("unknown kid: %v", err)
	}
	if _, err := keys.Verify(tok, now.Add(2*time.Minute)); !errors.Is(err, ErrExpired) {
		t.Fatalf("expired: %v", err)
	}
}

// Only a v1 token signed by a published key verifies: an HMAC-style token, one signed with another Ed25519 key under
// a published key id, and a signature of the wrong length are all refused.
func TestOnlyPublishedKeysVerify(t *testing.T) {
	now := time.Now()
	c := Claims{Subject: "admin@x.test", Kind: KindUser, ExpiresAt: now.Add(time.Hour).Unix()}
	edTok := sign(t, c, now)
	parts := strings.Split(edTok, ".")
	h := hmac.New(sha256.New, []byte("0123456789abcdef0123456789abcdef"))
	h.Write([]byte(parts[0]))
	hmacSig := enc.EncodeToString(h.Sum(nil))
	h = hmac.New(sha256.New, pub)
	h.Write([]byte(parts[0] + ".v1." + kid))
	for _, forged := range []string{parts[0] + "." + hmacSig, parts[0] + ".v1." + kid + "." + enc.EncodeToString(h.Sum(nil)), parts[0] + "." + parts[3]} {
		if _, err := keys.Verify(forged, now); err == nil {
			t.Fatalf("accepted %q", forged)
		}
	}
	_, otherPriv, _ := ed25519.GenerateKey(rand.Reader)
	other, err := SignEd25519(c, otherPriv, kid, now)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := keys.Verify(other, now); !errors.Is(err, ErrSignature) {
		t.Fatalf("a token signed with another key under IAM's key id: %v", err)
	}
	if _, err := keys.Verify(parts[0]+".v2."+parts[2]+"."+parts[3], now); !errors.Is(err, ErrMalformed) {
		t.Fatalf("another version: %v", err)
	}
	sig, _ := decode.DecodeString(parts[3])
	for _, s := range [][]byte{sig[:63], append(append([]byte{}, sig...), 0)} {
		if _, err := keys.Verify(strings.Join(parts[:3], ".")+"."+enc.EncodeToString(s), now); !errors.Is(err, ErrMalformed) {
			t.Fatalf("%d-byte signature: %v", len(s), err)
		}
	}
}

func TestMalformedAndWeakKeys(t *testing.T) {
	now := time.Now()
	for _, bad := range []string{"", "nodot", ".", "a.b", "a.b.c", "!!.v1.!!.!!", "a..b", "a.v1." + kid + ".", ".v1." + kid + ".x", "a.v1.b.c.d"} {
		if _, err := keys.Verify(bad, now); err == nil {
			t.Fatalf("accepted %q", bad)
		}
	}
	if _, err := SignEd25519(Claims{}, priv[:10], kid, now); !errors.Is(err, ErrBadKey) {
		t.Fatalf("short private key: %v", err)
	}
	if _, err := SignEd25519(Claims{}, priv, "bad kid", now); !errors.Is(err, ErrBadKeyID) {
		t.Fatalf("bad kid: %v", err)
	}
}

func TestOnlyDeviceTokensMayNeverExpire(t *testing.T) {
	now := time.Date(2026, 11, 28, 0, 0, 0, 0, time.UTC)
	far := now.AddDate(50, 0, 0)
	tok := sign(t, Claims{Subject: "ST03", Kind: KindDevice, ID: "st-9"}, now)
	if _, err := keys.Verify(tok, far); err != nil {
		t.Fatalf("station token without expiry refused 50 years on: %v", err)
	}
	for name, c := range map[string]Claims{
		"service token":   {Subject: "rsam", Kind: KindService, ID: "st-1"},
		"user token":      {Subject: "ST03", Kind: KindUser, ID: "st-1"},
		"exchange token":  {Subject: "a@x.test", Kind: KindExchange, ID: "st-1"},
		"not revocable":   {Subject: "ST03", Kind: KindDevice},
		"wildcard device": {Subject: "ST*", Kind: KindDevice, ID: "st-1"},
		"no device id":    {Kind: KindDevice, ID: "st-1"},
	} {
		if _, err := keys.Verify(sign(t, c, now), now); !errors.Is(err, ErrExpired) {
			t.Errorf("%s without expiry accepted: %v", name, err)
		}
	}
}

func TestKeyFiles(t *testing.T) {
	b, err := MarshalJWKS(keys.Public)
	if err != nil {
		t.Fatal(err)
	}
	got, err := ParseJWKS(b)
	if err != nil || !got[kid].Equal(pub) || len(got) != 1 {
		t.Fatalf("jwks round trip: %v %v", got, err)
	}
	for _, bad := range []string{
		`{"keys":[]}`,
		`{"keys":[{"kty":"RSA","crv":"Ed25519","x":"` + enc.EncodeToString(pub) + `","kid":"a"}]}`,
		`{"keys":[{"kty":"OKP","crv":"Ed25519","x":"AAAA","kid":"a"}]}`,
		`{"keys":[{"kty":"OKP","crv":"Ed25519","x":"` + enc.EncodeToString(pub) + `","kid":"a b"}]}`,
		`{"keys":[{"kty":"OKP","crv":"Ed25519","x":"` + enc.EncodeToString(pub) + `","kid":"a","alg":"HS256"}]}`,
	} {
		if _, err := ParseJWKS([]byte(bad)); err == nil {
			t.Errorf("accepted %s", bad)
		}
	}
	pemKey, err := MarshalPrivateKey(priv)
	if err != nil {
		t.Fatal(err)
	}
	for name, in := range map[string][]byte{"pem": pemKey, "seed": priv.Seed()} {
		k, err := ParsePrivateKey(in)
		if err != nil || !k.Equal(priv) {
			t.Errorf("%s: %v", name, err)
		}
	}
	for _, bad := range [][]byte{[]byte("0123456789abcdef0123456789abcdef-test-key"), []byte(hex.EncodeToString(priv.Seed()) + "\n")} {
		if _, err := ParsePrivateKey(bad); err == nil {
			t.Errorf("%d bytes of text parsed as a private key", len(bad))
		}
	}
}

func TestDelegatedTokens(t *testing.T) {
	now := time.Now()
	exp := now.Add(5 * time.Minute).Unix()
	ok := Claims{Subject: "ana@x.test", Kind: KindDelegated, Audience: "assistant", Actor: "service:assistant", ExpiresAt: exp, ID: "dt-1"}
	c, err := keys.Verify(sign(t, ok, now), now)
	if err != nil || c.Actor != "service:assistant" || c.Audience != "assistant" || c.AMR != nil || c.AuthTime != 0 {
		t.Fatalf("claims %+v %v", c, err)
	}
	for name, bad := range map[string]Claims{
		"no actor":           {Subject: "ana@x.test", Kind: KindDelegated, Audience: "assistant", ExpiresAt: exp},
		"a person as actor":  {Subject: "ana@x.test", Kind: KindDelegated, Audience: "assistant", Actor: "user:bob@x.test", ExpiresAt: exp},
		"no app":             {Subject: "ana@x.test", Kind: KindDelegated, Actor: "service:assistant", ExpiresAt: exp},
		"no expiry":          {Subject: "ana@x.test", Kind: KindDelegated, Audience: "assistant", Actor: "service:assistant", ID: "dt-1"},
		"a second factor":    {Subject: "ana@x.test", Kind: KindDelegated, Audience: "assistant", Actor: "service:assistant", ExpiresAt: exp, AMR: []string{"pwd", "mfa"}},
		"an auth time":       {Subject: "ana@x.test", Kind: KindDelegated, Audience: "assistant", Actor: "service:assistant", ExpiresAt: exp, AuthTime: now.Unix()},
		"actor on exchange":  {Subject: "ana@x.test", Kind: KindExchange, Audience: "assistant", Actor: "service:assistant", ExpiresAt: exp},
		"actor on a sign-in": {Subject: "ana@x.test", Kind: KindUser, Actor: "service:assistant", ExpiresAt: exp},
	} {
		if _, err := keys.Verify(sign(t, bad, now), now); !errors.Is(err, ErrMalformed) {
			t.Errorf("%s: %v", name, err)
		}
	}
}
