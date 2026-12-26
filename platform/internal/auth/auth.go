// Package auth authenticates bearer tokens and device certificates: it says who the caller is, as a principal of
// the authorization model (user:<email>, service:<name>, device:<id>). What the principal may do is decided by
// internal/authz.
//
// IAM-issued tokens are verified offline with IAM's public keys and checked against IAM's revocation list. Static
// tokens from a file are for development only: production refuses them.
package auth

import (
	"context"
	"crypto/ed25519"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"path"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/audittrail"
	"github.com/openkaldera/kaldera/platform/internal/server"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken"
	"github.com/openkaldera/kaldera/shared/devicetls"
)

// Token is one authenticated credential.
type Token struct {
	Token string `json:"token"`
	// Principal is who the credential speaks for: user:<email>, service:<name> or device:<id>. Exchange and
	// delegated tokens speak for the person who signed in.
	Principal string `json:"principal"`
	Subject   string `json:"-"`
	// Kind is user, exchange, delegated, service or device.
	Kind     string    `json:"-"`
	IssuedAt time.Time `json:"-"`
	// Audience is the app an exchange or delegated token was issued to.
	Audience string `json:"-"`
	// Actor is the service acting for the person with a delegated token (service:<name>).
	Actor string `json:"-"`
	// Static is set for a token from the tokens file.
	Static bool `json:"-"`
	// AMR and AuthTime are a person's sign-in methods and when they last proved who they are.
	AMR      []string  `json:"-"`
	AuthTime time.Time `json:"-"`
	// id and session are what a revocation names.
	id, session string
}

// PrincipalOf returns the principal a token of kind for subject speaks for, or "" for an unknown kind.
func PrincipalOf(kind, subject string) string {
	switch kind {
	case signedtoken.KindUser, signedtoken.KindExchange, signedtoken.KindDelegated:
		return "user:" + subject
	case signedtoken.KindService:
		return "service:" + subject
	case signedtoken.KindDevice:
		return "device:" + subject
	}
	return ""
}

// Store holds the static tokens and, optionally, the keys that verify IAM-issued tokens.
type Store struct {
	tokens []Token
	// keys is what IAM-issued tokens are verified with: fileKeys and urlKeys merged.
	keys     atomic.Pointer[signedtoken.KeySet]
	keysMu   sync.Mutex
	fileKeys map[string]ed25519.PublicKey
	urlKeys  map[string]ed25519.PublicKey
	// certOnly lists device ID patterns (path.Match syntax, e.g. gw-*) that must authenticate with a device
	// certificate: a bearer token for them is refused, so a leaked token cannot upload.
	certOnly []string
	// revoked holds the ids of revoked service tokens and ended sessions, refreshed from IAM.
	revoked atomic.Pointer[map[string]bool]
}

// FromEnv builds a service's Store. Outside production TOKENS_FILE (default deploy/local/config/tokens.json) holds
// the development static tokens. With KALDERA_ENV=production no static tokens are read and a service refuses to
// start when TOKENS_FILE is set, or when it has no IAM public keys (SIGNING_PUBLIC_KEYS_FILE or AUTH_KEYS_URL).
func FromEnv() (*Store, error) {
	tokens, keys := os.Getenv("TOKENS_FILE"), os.Getenv("SIGNING_PUBLIC_KEYS_FILE")
	if server.Production() {
		if tokens != "" {
			return nil, errors.New("auth: TOKENS_FILE is set with KALDERA_ENV=production; static tokens are for development only, production uses tokens issued by IAM")
		}
		if keys == "" && os.Getenv("AUTH_KEYS_URL") == "" {
			return nil, errors.New("auth: KALDERA_ENV=production needs IAM's public keys: SIGNING_PUBLIC_KEYS_FILE or AUTH_KEYS_URL")
		}
	} else if tokens == "" {
		tokens = "deploy/local/config/tokens.json"
	}
	return Load(tokens, keys)
}

// Load reads static tokens from tokensPath (none when it is empty) and, when publicKeysPath is not empty, IAM's public keys (a JWKS file),
// which verify IAM-issued tokens. The file is read again every minute, so a key published by rotation is picked up
// without a restart.
//
// AUTH_KEYS_URL (IAM's GET /v1/keys, https or a loopback address) adds the keys IAM publishes, polled like
// revocations.
//
// AUTH_CERT_ONLY_DEVICES (comma-separated device ID patterns, such as gw-*) lists devices that must present a
// device certificate; see SetCertOnly.
func Load(tokensPath, publicKeysPath string) (*Store, error) {
	s := &Store{}
	if tokensPath != "" {
		var err error
		if s, err = LoadTokens(tokensPath); err != nil {
			return nil, err
		}
	}
	if u := os.Getenv("AUTH_REVOCATIONS_URL"); u != "" {
		go s.PollRevocations(context.Background(), u, 30*time.Second)
	}
	if v := os.Getenv("AUTH_CERT_ONLY_DEVICES"); v != "" {
		if err := s.SetCertOnly(strings.Split(v, ",")); err != nil {
			return nil, err
		}
	}
	if publicKeysPath != "" {
		if err := s.LoadPublicKeys(publicKeysPath); err != nil {
			return nil, err
		}
		go s.WatchPublicKeys(context.Background(), publicKeysPath, time.Minute)
	}
	if u := os.Getenv("AUTH_KEYS_URL"); u != "" {
		if err := keysURLAllowed(u); err != nil {
			return nil, err
		}
		go s.PollPublicKeys(context.Background(), u, time.Minute)
	}
	return s, nil
}

// keysURLAllowed refuses a key URL that a network attacker could answer: a key fetched from it can sign tokens.
func keysURLAllowed(raw string) error {
	u, err := url.Parse(raw)
	if err != nil {
		return fmt.Errorf("auth: AUTH_KEYS_URL: %w", err)
	}
	if u.Scheme == "https" {
		return nil
	}
	if ip := net.ParseIP(u.Hostname()); u.Scheme == "http" && (u.Hostname() == "localhost" || (ip != nil && ip.IsLoopback())) {
		return nil
	}
	return errors.New("auth: AUTH_KEYS_URL must be https, or http on a loopback address")
}

// LoadTokens reads a JSON array of tokens, each {"token", "principal"}. It fails with KALDERA_ENV=production.
func LoadTokens(path string) (*Store, error) {
	if server.Production() {
		return nil, fmt.Errorf("auth: static tokens (%s) are refused with KALDERA_ENV=production", path)
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var ts []Token
	if err := json.Unmarshal(b, &ts); err != nil {
		return nil, fmt.Errorf("auth: parse %s: %w", path, err)
	}
	for i, t := range ts {
		kind, subject, _ := strings.Cut(t.Principal, ":")
		if kind == signedtoken.KindExchange || kind == signedtoken.KindDelegated || PrincipalOf(kind, subject) == "" || subject == "" {
			return nil, fmt.Errorf("auth: %s: token %d: principal must be user:<id>, service:<name> or device:<id>", path, i)
		}
		if len(t.Token) < 8 {
			return nil, errors.New("auth: token too short for " + t.Principal)
		}
		ts[i].Kind, ts[i].Subject, ts[i].Static = kind, subject, true
	}
	return &Store{tokens: ts}, nil
}

// SetPublicKeys replaces the public keys read from a file, as Load does.
func (s *Store) SetPublicKeys(keys map[string]ed25519.PublicKey) {
	s.keysMu.Lock()
	defer s.keysMu.Unlock()
	s.fileKeys = keys
	s.publishKeys()
}

func (s *Store) setURLKeys(keys map[string]ed25519.PublicKey) {
	s.keysMu.Lock()
	defer s.keysMu.Unlock()
	s.urlKeys = keys
	s.publishKeys()
}

// publishKeys merges the key sources; the caller holds keysMu.
func (s *Store) publishKeys() {
	ks := signedtoken.KeySet{Public: make(map[string]ed25519.PublicKey, len(s.fileKeys)+len(s.urlKeys))}
	for kid, k := range s.urlKeys {
		ks.Public[kid] = k
	}
	for kid, k := range s.fileKeys {
		ks.Public[kid] = k
	}
	if len(ks.Public) == 0 {
		s.keys.Store(nil)
		return
	}
	s.keys.Store(&ks)
}

// LoadPublicKeys reads a JWKS file of IAM's public keys and replaces the ones read before.
func (s *Store) LoadPublicKeys(path string) error {
	b, err := os.ReadFile(path)
	if err != nil {
		return fmt.Errorf("auth: read public keys: %w", err)
	}
	keys, err := signedtoken.ParseJWKS(b)
	if err != nil {
		return fmt.Errorf("auth: %s: %w", path, err)
	}
	s.SetPublicKeys(keys)
	return nil
}

// WatchPublicKeys reads the public keys file again every interval until ctx ends. A file that cannot be read or
// parsed leaves the last keys in force.
func (s *Store) WatchPublicKeys(ctx context.Context, path string, every time.Duration) {
	for {
		select {
		case <-ctx.Done():
			return
		case <-time.After(every):
		}
		if err := s.LoadPublicKeys(path); err != nil {
			slog.Warn("auth: public keys unreadable; keeping the last ones", "err", err)
		}
	}
}

// PollPublicKeys adds the keys IAM publishes (GET /v1/keys) every interval until ctx ends. When IAM cannot be
// reached, the last keys stay in force.
func (s *Store) PollPublicKeys(ctx context.Context, url string, every time.Duration) {
	client := &http.Client{Timeout: 10 * time.Second}
	for {
		if keys, err := fetchKeys(ctx, client, url); err == nil {
			s.setURLKeys(keys)
		} else {
			slog.Warn("auth: IAM's public keys unavailable; keeping the last ones", "url", url, "err", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(every):
		}
	}
}

func fetchKeys(ctx context.Context, client *http.Client, url string) (map[string]ed25519.PublicKey, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("status %d", resp.StatusCode)
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, err
	}
	return signedtoken.ParseJWKS(b)
}

// SetCertOnly sets the device ID patterns that must authenticate with a device certificate.
func (s *Store) SetCertOnly(patterns []string) error {
	s.certOnly = nil
	for _, p := range patterns {
		if p = strings.TrimSpace(p); p == "" {
			continue
		}
		if _, err := path.Match(p, ""); err != nil {
			return fmt.Errorf("auth: bad device pattern %q: %w", p, err)
		}
		s.certOnly = append(s.certOnly, p)
	}
	return nil
}

func (s *Store) certOnlyDevice(id string) bool {
	for _, p := range s.certOnly {
		if ok, _ := path.Match(p, id); ok {
			return true
		}
	}
	return false
}

// Authenticate returns the caller's credential. On the device mTLS listener that is the verified client
// certificate, which is the principal device:<its ID>. Otherwise it is the bearer token in the Authorization header,
// compared in constant time against every stored token so timing does not reveal which one matched. A bearer token
// of a certificate-only device is refused.
func (s *Store) Authenticate(r *http.Request) (Token, bool) {
	if id, ok := devicetls.PeerDevice(r.TLS); ok {
		audittrail.Identify(r.Context(), "device:"+id, "")
		return Token{Principal: "device:" + id, Subject: id, Kind: signedtoken.KindDevice}, true
	}
	t, ok := s.Verify(bearer(r))
	if ok && t.Kind == signedtoken.KindDevice && s.certOnlyDevice(t.Subject) {
		return Token{}, false
	}
	if ok {
		audittrail.Identify(r.Context(), t.Principal, t.Actor)
	}
	return t, ok
}

// Verify checks a presented token string, from an HTTP header or another protocol such as SeedLink's AUTH.
func (s *Store) Verify(presented string) (Token, bool) {
	if presented == "" {
		return Token{}, false
	}
	// IAM-issued tokens are signed and contain a dot. They are checked offline, with no call to IAM.
	if ks := s.keys.Load(); ks != nil && strings.Contains(presented, ".") {
		c, err := ks.Verify(presented, time.Now())
		if err != nil {
			return Token{}, false
		}
		p := PrincipalOf(c.Kind, c.Subject)
		if p == "" || c.Subject == "" {
			return Token{}, false
		}
		t := Token{Token: presented, Principal: p, Subject: c.Subject, Kind: c.Kind, IssuedAt: time.Unix(c.IssuedAt, 0), Audience: c.Audience,
			Actor: c.Actor, AMR: c.AMR, AuthTime: time.Unix(c.AuthTime, 0), id: c.ID, session: c.Session}
		if s.Revoked(t) {
			return Token{}, false
		}
		return t, true
	}
	var found Token
	ok := false
	for _, t := range s.tokens {
		if subtle.ConstantTimeCompare([]byte(t.Token), []byte(presented)) == 1 {
			found = t
			ok = true
		}
	}
	return found, ok
}

// Require authenticates the request and checks allow. It writes 401 or 403 and returns false on failure. Services
// check permissions with internal/authz; allow is for rules about the credential itself.
func (s *Store) Require(w http.ResponseWriter, r *http.Request, allow func(Token) bool) (Token, bool) {
	t, ok := s.Authenticate(r)
	if !ok {
		w.Header().Set("WWW-Authenticate", `Bearer realm="kaldera"`)
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return Token{}, false
	}
	if !allow(t) {
		http.Error(w, "forbidden", http.StatusForbidden)
		return Token{}, false
	}
	return t, true
}

func bearer(r *http.Request) string {
	h := r.Header.Get("Authorization")
	const prefix = "Bearer "
	if len(h) <= len(prefix) || !strings.EqualFold(h[:len(prefix)], prefix) {
		return ""
	}
	return strings.TrimSpace(h[len(prefix):])
}

// Revoked reports whether a token that was accepted has been revoked since, or its session ended. A stream that stays
// open asks it again; a new request does not need to.
func (s *Store) Revoked(t Token) bool {
	rv := s.revoked.Load()
	return rv != nil && (t.id != "" && (*rv)[t.id] || t.session != "" && (*rv)[t.session])
}

// SetRevoked replaces the set of revoked token and session ids.
func (s *Store) SetRevoked(ids []string) {
	m := make(map[string]bool, len(ids))
	for _, id := range ids {
		m[id] = true
	}
	s.revoked.Store(&m)
}

// PollRevocations refreshes the revoked ids from IAM (GET /v1/revocations) every interval until ctx ends. When IAM
// cannot be reached, the last list stays in force: a revocation made during the outage takes effect once IAM
// answers again, which is why revoked tokens should also be short-lived.
func (s *Store) PollRevocations(ctx context.Context, url string, every time.Duration) {
	client := &http.Client{Timeout: 10 * time.Second}
	for {
		if ids, err := fetchRevocations(ctx, client, url); err == nil {
			s.SetRevoked(ids)
		} else {
			slog.Warn("auth: revocations unavailable; keeping the last list", "url", url, "err", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(every):
		}
	}
}

func fetchRevocations(ctx context.Context, client *http.Client, url string) ([]string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("status %d", resp.StatusCode)
	}
	var body struct {
		Revoked []string `json:"revoked"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 8<<20)).Decode(&body); err != nil {
		return nil, err
	}
	return body.Revoked, nil
}
