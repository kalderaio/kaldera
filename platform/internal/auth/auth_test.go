package auth

import (
	"context"
	"crypto/ed25519"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/signedtoken"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken/signedtokentest"
	"github.com/openkaldera/kaldera/shared/devicetls"
)

func TestCertificateAndCertOnlyDevices(t *testing.T) {
	s := &Store{tokens: []Token{
		{Token: "gateway-token-1", Principal: "device:gw-a", Subject: "gw-a", Kind: "device"},
		{Token: "station-token-1", Principal: "device:ST01", Subject: "ST01", Kind: "device"},
	}}
	if err := s.SetCertOnly([]string{"gw-*", " "}); err != nil {
		t.Fatal(err)
	}

	// A bearer token of a certificate-only device is refused; other devices' tokens still pass.
	r := httptest.NewRequest("POST", "/", nil)
	r.Header.Set("Authorization", "Bearer gateway-token-1")
	if tok, ok := s.Authenticate(r); ok {
		t.Fatalf("gateway token accepted: %+v", tok)
	}
	r.Header.Set("Authorization", "Bearer station-token-1")
	if tok, ok := s.Authenticate(r); !ok || tok.Principal != "device:ST01" {
		t.Fatalf("station token: %+v %v", tok, ok)
	}

	// A verified device certificate is exactly device:<its ID>.
	cert := &x509.Certificate{Subject: pkix.Name{CommonName: "ignored"}}
	cert.URIs = append(cert.URIs, devicetls.DeviceURI("gw-a"))
	r = httptest.NewRequest("POST", "/", nil)
	r.TLS = &tls.ConnectionState{VerifiedChains: [][]*x509.Certificate{{cert}}}
	tok, ok := s.Authenticate(r)
	if !ok || tok.Principal != "device:gw-a" || tok.Kind != "device" || tok.Subject != "gw-a" {
		t.Fatalf("certificate identity: %+v", tok)
	}

	if err := s.SetCertOnly([]string{"gw-["}); err == nil {
		t.Fatal("bad pattern accepted")
	}
}

func TestStaticTokensArePrincipals(t *testing.T) {
	dir := t.TempDir()
	write := func(body string) string {
		p := filepath.Join(dir, "tokens.json")
		if err := os.WriteFile(p, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		return p
	}
	s, err := LoadTokens(write(`[{"token":"operator-token-1","principal":"user:operator"},{"token":"magnitude-token","principal":"service:magnitude"},{"token":"st01-token-0001","principal":"device:ST01"}]`))
	if err != nil {
		t.Fatal(err)
	}
	for presented, want := range map[string]Token{
		"operator-token-1": {Principal: "user:operator", Subject: "operator", Kind: "user"},
		"magnitude-token":  {Principal: "service:magnitude", Subject: "magnitude", Kind: "service"},
		"st01-token-0001":  {Principal: "device:ST01", Subject: "ST01", Kind: "device"},
	} {
		got, ok := s.Verify(presented)
		if !ok || got.Principal != want.Principal || got.Subject != want.Subject || got.Kind != want.Kind || !got.Static {
			t.Errorf("%s: %+v", presented, got)
		}
	}
	for _, bad := range []string{
		`[{"token":"operator-token-1","subject":"operator","scopes":["admin"]}]`,
		`[{"token":"operator-token-1","principal":"exchange:a@x.test"}]`,
		`[{"token":"operator-token-1","principal":"delegated:a@x.test"}]`,
		`[{"token":"operator-token-1","principal":"group:staff"}]`,
		`[{"token":"operator-token-1","principal":"user:"}]`,
		`[{"token":"short","principal":"user:operator"}]`,
	} {
		if _, err := LoadTokens(write(bad)); err == nil {
			t.Errorf("accepted %s", bad)
		}
	}
}

func TestSignedTokensArePrincipals(t *testing.T) {
	s := &Store{}
	s.SetPublicKeys(signedtokentest.PublicKeys())
	now := time.Now()
	for _, c := range []struct {
		claims signedtoken.Claims
		want   string
	}{
		{signedtoken.Claims{Subject: "ana@x.test", Kind: "user"}, "user:ana@x.test"},
		{signedtoken.Claims{Subject: "ana@x.test", Kind: "exchange", Audience: "tilt"}, "user:ana@x.test"},
		{signedtoken.Claims{Subject: "magnitude", Kind: "service", ID: "st-1"}, "service:magnitude"},
		{signedtoken.Claims{Subject: "ST01", Kind: "device", ID: "st-2"}, "device:ST01"},
		{signedtoken.Claims{Subject: "x", Kind: "robot"}, ""},
		{signedtoken.Claims{Kind: "user"}, ""},
	} {
		c.claims.ExpiresAt = now.Add(time.Hour).Unix()
		tok := signedtokentest.Sign(t, c.claims, now)
		got, ok := s.Verify(tok)
		if ok != (c.want != "") || got.Principal != c.want {
			t.Errorf("%+v: %+v %v", c.claims, got, ok)
		}
		if c.claims.Kind == "exchange" && got.Audience != "tilt" {
			t.Errorf("exchange audience %q", got.Audience)
		}
	}
}

// A revoked service token is refused; other signed tokens still pass.
func TestRevokedServiceToken(t *testing.T) {
	s := &Store{}
	s.SetPublicKeys(signedtokentest.PublicKeys())
	now := time.Now()
	tok := signedtokentest.Sign(t, signedtoken.Claims{Subject: "rsam", ExpiresAt: now.Add(time.Hour).Unix(), Kind: "service", ID: "st-7"}, now)
	other := signedtokentest.Sign(t, signedtoken.Claims{Subject: "qc", ExpiresAt: now.Add(time.Hour).Unix(), Kind: "service", ID: "st-8"}, now)
	if _, ok := s.Verify(tok); !ok {
		t.Fatal("valid token refused")
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Write([]byte(`{"revoked":["st-7"]}`))
	}))
	defer srv.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go s.PollRevocations(ctx, srv.URL, time.Hour)
	deadline := time.Now().Add(2 * time.Second)
	for s.revoked.Load() == nil && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if _, ok := s.Verify(tok); ok {
		t.Fatal("revoked token accepted")
	}
	if _, ok := s.Verify(other); !ok {
		t.Fatal("another token refused")
	}
}

// Load verifies with the public keys file; a token signed any other way, such as with a shared HMAC key, is refused.
func TestLoadKeys(t *testing.T) {
	dir := t.TempDir()
	tokens := filepath.Join(dir, "tokens.json")
	os.WriteFile(tokens, []byte(`[]`), 0o600)
	pubs := signedtokentest.WritePublicKeys(t, dir)
	now := time.Now()
	c := signedtoken.Claims{Subject: "admin@x.test", Kind: "user", ExpiresAt: now.Add(time.Hour).Unix()}
	edTok := signedtokentest.Sign(t, c, now)
	_, otherPriv, _ := ed25519.GenerateKey(rand.Reader)
	otherTok, _ := signedtoken.SignEd25519(c, otherPriv, signedtokentest.KID, now)
	body, _, _ := strings.Cut(edTok, ".")
	h := hmac.New(sha256.New, []byte("0123456789abcdef0123456789abcdef"))
	h.Write([]byte(body))
	hmacTok := body + "." + base64.RawURLEncoding.EncodeToString(h.Sum(nil))

	s, err := Load(tokens, pubs)
	if err != nil {
		t.Fatal(err)
	}
	if got, ok := s.Verify(edTok); !ok || got.Principal != "user:admin@x.test" {
		t.Fatalf("IAM's token: %+v %v", got, ok)
	}
	for name, tok := range map[string]string{"another key": otherTok, "HMAC": hmacTok} {
		if _, ok := s.Verify(tok); ok {
			t.Errorf("a token signed with %s was accepted", name)
		}
	}

	os.WriteFile(pubs, []byte(`{"keys":[]}`), 0o600)
	if _, err := Load(tokens, pubs); err == nil {
		t.Fatal("an empty key set loaded")
	}
	for _, u := range []string{"http://iam/v1/keys", "ftp://localhost/keys", "http://10.0.0.1/v1/keys"} {
		t.Setenv("AUTH_KEYS_URL", u)
		if _, err := Load(tokens, ""); err == nil {
			t.Errorf("key URL %s accepted", u)
		}
	}
	for _, u := range []string{"https://iam.example/v1/keys", "http://localhost:8091/v1/keys", "http://127.0.0.1:8091/v1/keys"} {
		if err := keysURLAllowed(u); err != nil {
			t.Errorf("%s: %v", u, err)
		}
	}
}

// Keys fetched from IAM verify tokens alongside the file's; a failed fetch keeps them.
func TestPollPublicKeys(t *testing.T) {
	jwks, _ := signedtoken.MarshalJWKS(signedtokentest.PublicKeys())
	up := atomic.Bool{}
	up.Store(true)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if !up.Load() {
			http.Error(w, "down", 503)
			return
		}
		w.Write(jwks)
	}))
	defer srv.Close()
	s := &Store{}
	now := time.Now()
	tok := signedtokentest.Sign(t, signedtoken.Claims{Subject: "rsam", Kind: "service", ID: "st-1", ExpiresAt: now.Add(time.Hour).Unix()}, now)
	if _, ok := s.Verify(tok); ok {
		t.Fatal("verified with no keys")
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go s.PollPublicKeys(ctx, srv.URL, 10*time.Millisecond)
	deadline := time.Now().Add(2 * time.Second)
	for s.keys.Load() == nil && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	up.Store(false)
	time.Sleep(50 * time.Millisecond)
	if _, ok := s.Verify(tok); !ok {
		t.Fatal("fetched key not used, or dropped when IAM went down")
	}
}

func TestProductionRefusesStaticTokens(t *testing.T) {
	dir := t.TempDir()
	tokens := filepath.Join(dir, "tokens.json")
	if err := os.WriteFile(tokens, []byte(`[{"token":"operator-token-1","principal":"user:operator"}]`), 0o600); err != nil {
		t.Fatal(err)
	}
	keys := signedtokentest.WritePublicKeys(t, dir)
	t.Setenv("AUTH_KEYS_URL", "")

	t.Setenv("KALDERA_ENV", "")
	t.Setenv("TOKENS_FILE", tokens)
	t.Setenv("SIGNING_PUBLIC_KEYS_FILE", "")
	s, err := FromEnv()
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := s.Verify("operator-token-1"); !ok {
		t.Error("development static token refused")
	}

	t.Setenv("KALDERA_ENV", "production")
	t.Setenv("SIGNING_PUBLIC_KEYS_FILE", keys)
	if _, err := FromEnv(); err == nil {
		t.Error("production started with TOKENS_FILE set")
	}
	if _, err := LoadTokens(tokens); err == nil {
		t.Error("production loaded static tokens")
	}
	t.Setenv("TOKENS_FILE", "")
	s, err = FromEnv()
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := s.Verify("operator-token-1"); ok {
		t.Error("production accepted a static token")
	}
	t.Setenv("SIGNING_PUBLIC_KEYS_FILE", "")
	if _, err := FromEnv(); err == nil {
		t.Error("production started with no IAM public keys")
	}
}

func TestEndedSessionIsRefused(t *testing.T) {
	s := &Store{}
	s.SetPublicKeys(signedtokentest.PublicKeys())
	now := time.Now()
	sign := func(c signedtoken.Claims) string {
		c.Subject, c.ExpiresAt = "ana@x.test", now.Add(time.Hour).Unix()
		return signedtokentest.Sign(t, c, now)
	}
	user := sign(signedtoken.Claims{Kind: signedtoken.KindUser, Session: "ss-1"})
	app := sign(signedtoken.Claims{Kind: signedtoken.KindExchange, Audience: "picker", Session: "ss-1"})
	assistant := sign(signedtoken.Claims{Kind: signedtoken.KindDelegated, Audience: "picker", Actor: "service:assistant", ID: "dt-1", Session: "ss-1"})
	other := sign(signedtoken.Claims{Kind: signedtoken.KindUser, Session: "ss-2"})
	none := sign(signedtoken.Claims{Kind: signedtoken.KindUser})
	open, ok := s.Verify(user)
	if !ok || s.Revoked(open) {
		t.Fatal("refused before the session ended")
	}
	s.SetRevoked([]string{"ss-1", ""})
	for name, tok := range map[string]string{"user": user, "app": app, "assistant": assistant} {
		if _, ok := s.Verify(tok); ok {
			t.Errorf("%s: accepted after the session ended", name)
		}
	}
	if !s.Revoked(open) {
		t.Error("an open stream is not told")
	}
	for name, tok := range map[string]string{"other session": other, "no session": none} {
		if x, ok := s.Verify(tok); !ok || s.Revoked(x) {
			t.Errorf("%s: refused", name)
		}
	}
}
