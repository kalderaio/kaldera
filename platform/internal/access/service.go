// Package access grants short-lived SSH certificates, signed by OpenBao, and keeps the record of every grant.
package access

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
)

const (
	Principal       = "kaladmin"
	DefaultFreshFor = 15 * time.Minute
	// A revoked certificate stays on the list this long past its expiry, for servers whose clocks run behind.
	krlGrace = 10 * time.Minute
	krlCache = 10 * time.Second
)

// Extensions are the only ones a certificate carries.
var Extensions = map[string]string{"permit-pty": "", "permit-port-forwarding": ""}

type Service struct {
	Store   Store
	Bao     *Bao
	Auth    *auth.Store
	Authz   *authz.Authorizer
	Targets []Target
	// Stations opens station sessions; nil turns them off.
	Stations *StationSessions
	// FreshFor is how recent a person's sign-in must be to be granted a certificate.
	FreshFor time.Duration
	// AllowStaticTokens lets a person's static (file) token ask for a certificate: development and tests only.
	AllowStaticTokens bool
	Now               func() time.Time

	krlMu sync.Mutex
	krl   *krlDoc
}

type krlDoc struct {
	body []byte
	etag string
	at   time.Time
}

func (s *Service) Routes(mux *http.ServeMux) {
	mux.HandleFunc("POST /v1/access/ssh-certificates", s.grant)
	mux.HandleFunc("GET /v1/access/grants", s.list)
	mux.HandleFunc("POST /v1/access/grants/{id}/revoke", s.revoke)
	mux.HandleFunc("GET /v1/access/revoked-keys", s.revokedKeys)
	mux.HandleFunc("GET /v1/access/targets", s.targets)
	s.stationRoutes(mux)
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now().UTC()
	}
	return time.Now().UTC()
}

func (s *Service) freshFor() time.Duration {
	if s.FreshFor > 0 {
		return s.FreshFor
	}
	return DefaultFreshFor
}

func (s *Service) target(id string) (Target, bool) {
	for _, t := range s.Targets {
		if t.ID == id {
			return t, true
		}
	}
	return Target{}, false
}

// person refuses tokens that are not a recent sign-in by a person. It writes the response when it refuses.
func (s *Service) person(w http.ResponseWriter, t auth.Token) bool {
	switch {
	case t.Kind == "user" && t.Static:
		if s.AllowStaticTokens {
			return true
		}
	case t.Kind == "user":
		fresh := s.freshFor()
		if age := s.now().Sub(t.IssuedAt); age > fresh || age < -time.Minute {
			mins := int(fresh / time.Minute)
			w.Header().Set("WWW-Authenticate", fmt.Sprintf(`Bearer realm="kaldera", error="insufficient_user_authentication", max_age=%d`, int(fresh/time.Second)))
			http.Error(w, fmt.Sprintf("sign in again: remote access needs a sign-in from the last %d minutes", mins), http.StatusUnauthorized)
			return false
		}
		return true
	}
	http.Error(w, "remote access is granted to a person signed in, not to a service token", http.StatusForbidden)
	return false
}

type grantInput struct {
	Target          string `json:"target"`
	PublicKey       string `json:"public_key"`
	Reason          string `json:"reason"`
	DurationMinutes int    `json:"duration_minutes"`
}

type grantOutput struct {
	Grant          Grant     `json:"grant"`
	Certificate    string    `json:"certificate"`
	KnownHostsLine string    `json:"known_hosts_line"`
	SSHCommand     string    `json:"ssh_command"`
	Login          string    `json:"login"`
	Hosts          []string  `json:"hosts"`
	ExpiresAt      time.Time `json:"expires_at"`
}

func (s *Service) grant(w http.ResponseWriter, r *http.Request) {
	tok, ok := s.Auth.Require(w, r, authenticated)
	if !ok || !s.person(w, tok) {
		return
	}
	var in grantInput
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&in); err != nil {
		http.Error(w, "invalid JSON body", http.StatusBadRequest)
		return
	}
	if in.Target == "" {
		in.Target = DefaultTarget
	}
	target, ok := s.target(in.Target)
	if !ok {
		http.Error(w, "no such target", http.StatusBadRequest)
		return
	}
	if !s.permit(w, r, tok, "access.certificates.create", target.Name) || !auth.RequireRecentMFA(w, tok) {
		return
	}
	pub, fingerprint, err := ParsePublicKey(in.PublicKey)
	if err == nil {
		in.Reason, err = CheckReason(in.Reason)
	}
	if err == nil {
		in.DurationMinutes, err = CheckMinutes(in.DurationMinutes)
	}
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	hostCA, err := s.Bao.HostCA(r.Context())
	if err != nil {
		slog.Error("access: host CA unavailable", "err", err)
		http.Error(w, "OpenBao could not be reached; try again shortly", http.StatusBadGateway)
		return
	}
	id := newID()
	keyID := tok.Subject + " " + id
	req := SignRequest{
		PublicKey:       strings.TrimSpace(string(ssh.MarshalAuthorizedKey(pub))),
		ValidPrincipals: Principal,
		TTL:             fmt.Sprintf("%ds", in.DurationMinutes*60),
		CertType:        "user",
		KeyID:           keyID,
		Extensions:      Extensions,
	}
	signed, err := s.Bao.Sign(r.Context(), req)
	if err != nil {
		slog.Error("access: signing failed", "grant", id, "subject", tok.Subject, "err", err)
		http.Error(w, "OpenBao did not sign the certificate; try again shortly", http.StatusBadGateway)
		return
	}
	now := s.now()
	cert, err := checkCert(signed, pub, keyID, Principal, MaxMinutes*time.Minute, now)
	if err != nil {
		slog.Error("access: OpenBao returned an unexpected certificate; not issued", "grant", id, "err", err)
		http.Error(w, "the signed certificate did not match the request; it was not issued", http.StatusBadGateway)
		return
	}
	g := Grant{
		ID: id, Subject: tok.Subject, Target: target.ID, Reason: in.Reason, Fingerprint: fingerprint,
		Serial: fmt.Sprintf("%016x", cert.Serial), KeyID: keyID, Principal: Principal,
		IssuedAt: now, ExpiresAt: time.Unix(int64(cert.ValidBefore), 0).UTC(),
	}
	if err := s.Store.Create(r.Context(), g); err != nil {
		slog.Error("access: grant not recorded; certificate withheld", "grant", id, "serial", g.Serial, "err", err)
		http.Error(w, "the grant could not be recorded, so the certificate was not issued", http.StatusInternalServerError)
		return
	}
	slog.Info("access: certificate granted", "audit", true, "name", grantName(g.ID), "principal", tok.Principal, "target", target.Name,
		"reason", g.Reason, "fingerprint", g.Fingerprint, "serial", g.Serial, "expires_at", g.ExpiresAt)
	host := "<host>"
	if len(target.Hosts) > 0 {
		host = target.Hosts[0]
	}
	writeJSON(w, http.StatusCreated, grantOutput{
		Grant:          g,
		Certificate:    signed,
		KnownHostsLine: "@cert-authority " + target.KnownHostsPatterns() + " " + hostCA,
		SSHCommand:     fmt.Sprintf("ssh -i ~/.ssh/id_ed25519 -o CertificateFile=~/.ssh/id_ed25519-cert.pub %s@%s", Principal, host),
		Login:          Principal,
		Hosts:          target.Hosts,
		ExpiresAt:      g.ExpiresAt,
	})
}

// checkCert makes sure OpenBao signed what was asked, whatever its role allows.
func checkCert(line string, pub ssh.PublicKey, keyID, principal string, maxValid time.Duration, now time.Time) (*ssh.Certificate, error) {
	k, _, _, _, err := ssh.ParseAuthorizedKey([]byte(line))
	if err != nil {
		return nil, err
	}
	c, ok := k.(*ssh.Certificate)
	if !ok {
		return nil, errors.New("not a certificate")
	}
	switch {
	case c.CertType != ssh.UserCert:
		return nil, errors.New("not a user certificate")
	case !bytes.Equal(c.Key.Marshal(), pub.Marshal()):
		return nil, errors.New("certifies another key")
	case c.KeyId != keyID:
		return nil, fmt.Errorf("key ID %q", c.KeyId)
	case len(c.ValidPrincipals) != 1 || c.ValidPrincipals[0] != principal:
		return nil, fmt.Errorf("principals %v", c.ValidPrincipals)
	case c.ValidBefore <= uint64(now.Unix()) || c.ValidBefore > uint64(now.Add(maxValid+time.Minute).Unix()):
		return nil, errors.New("validity outside the allowed window")
	}
	for e := range c.Extensions {
		if _, ok := Extensions[e]; !ok {
			return nil, fmt.Errorf("extension %s", e)
		}
	}
	return c, nil
}

func newID() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return "ag-" + hex.EncodeToString(b)
}

func (s *Service) list(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.Authz.Require(w, r, s.Auth, "access.grants.list", resname.Platform); !ok {
		return
	}
	q := r.URL.Query()
	f := Filter{Subject: q.Get("subject"), Target: q.Get("target"), Limit: 200}
	if v := q.Get("active"); v != "" {
		b, err := strconv.ParseBool(v)
		if err != nil {
			http.Error(w, "active must be true or false", http.StatusBadRequest)
			return
		}
		f.Active = &b
	}
	if v := q.Get("since"); v != "" {
		t, err := time.Parse(time.RFC3339, v)
		if err != nil {
			http.Error(w, "since must be an RFC 3339 time", http.StatusBadRequest)
			return
		}
		f.Since = t
	}
	if v := q.Get("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > 1000 {
			http.Error(w, "limit must be 1 to 1000", http.StatusBadRequest)
			return
		}
		f.Limit = n
	}
	gs, err := s.Store.List(r.Context(), f, s.now())
	if err != nil {
		slog.Error("access: list grants", "err", err)
		http.Error(w, "grants unavailable", http.StatusServiceUnavailable)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"grants": gs})
}

func (s *Service) revoke(w http.ResponseWriter, r *http.Request) {
	tok, ok := s.Auth.Require(w, r, authenticated)
	if !ok {
		return
	}
	id := r.PathValue("id")
	g, err := s.Store.Get(r.Context(), id)
	if errors.Is(err, ErrNotFound) {
		http.Error(w, "no such grant", http.StatusNotFound)
		return
	} else if err != nil {
		http.Error(w, "grants unavailable", http.StatusServiceUnavailable)
		return
	}
	if !s.permit(w, r, tok, "access.grants.revoke", grantTargetName(g.Target)) {
		return
	}
	now := s.now()
	if g.RevokedAt == nil && !now.Before(g.ExpiresAt) {
		http.Error(w, "the certificate has already expired", http.StatusConflict)
		return
	}
	if g.RevokedAt == nil {
		if g, err = s.Store.Revoke(r.Context(), id, tok.Subject, now); err != nil {
			slog.Error("access: revoke", "grant", id, "err", err)
			http.Error(w, "the grant could not be revoked", http.StatusInternalServerError)
			return
		}
		s.krlMu.Lock()
		s.krl = nil
		s.krlMu.Unlock()
		slog.Info("access: grant revoked", append([]any{"audit", true, "name", grantName(g.ID), "subject", g.Subject,
			"target", auditTarget(g.Target), "serial", g.Serial}, tok.AuditWho()...)...)
		s.endSessionOfGrant(context.WithoutCancel(r.Context()), g, tok.Subject, tok.Actor)
	}
	writeJSON(w, http.StatusOK, map[string]any{"grant": g})
}

// KRL returns the revocation list of the unexpired revoked grants.
func (s *Service) KRL(ctx context.Context) ([]byte, string, error) {
	now := s.now()
	s.krlMu.Lock()
	defer s.krlMu.Unlock()
	if s.krl != nil && now.Sub(s.krl.at) < krlCache && now.Sub(s.krl.at) >= 0 {
		return s.krl.body, s.krl.etag, nil
	}
	gs, err := s.Store.Revoked(ctx, now.Add(-krlGrace))
	if err != nil {
		return nil, "", err
	}
	sort.Slice(gs, func(i, j int) bool { return gs[i].ID < gs[j].ID })
	revs := make([]Revocation, 0, len(gs))
	var version uint64
	for _, g := range gs {
		serial, _ := strconv.ParseUint(g.Serial, 16, 64)
		revs = append(revs, Revocation{Serial: serial, KeyID: g.KeyID})
		if at := uint64(g.RevokedAt.Unix()); at > version {
			version = at
		}
	}
	body := BuildKRL(revs, version, version, "revoked remote-access certificates")
	sum := sha256.Sum256(body)
	s.krl = &krlDoc{body: body, etag: `"` + hex.EncodeToString(sum[:16]) + `"`, at: now}
	return body, s.krl.etag, nil
}

func (s *Service) revokedKeys(w http.ResponseWriter, r *http.Request) {
	body, etag, err := s.KRL(r.Context())
	if err != nil {
		slog.Error("access: revocation list", "err", err)
		http.Error(w, "revocation list unavailable; keep the last one", http.StatusServiceUnavailable)
		return
	}
	h := w.Header()
	h.Set("ETag", etag)
	h.Set("Cache-Control", "public, max-age=30")
	if match := r.Header.Get("If-None-Match"); match != "" && (match == etag || match == "*") {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	h.Set("Content-Type", "application/octet-stream")
	h.Set("Content-Length", strconv.Itoa(len(body)))
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_, _ = w.Write(body)
	}
}

func (s *Service) targets(w http.ResponseWriter, r *http.Request) {
	tok, ok := s.Auth.Require(w, r, authenticated)
	if !ok {
		return
	}
	ids, err := s.Authz.ListObjectsToken(r.Context(), tok, "access.targets.list")
	if err != nil {
		http.Error(w, "authorization unavailable", http.StatusServiceUnavailable)
		return
	}
	mine := []Target{}
	for _, t := range s.Targets {
		if slices.Contains(ids, t.ID) {
			mine = append(mine, t)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"targets":   mine,
		"principal": Principal,
		"duration_minutes": map[string]int{
			"min": MinMinutes, "max": MaxMinutes, "default": DefaultMinutes,
		},
		"fresh_session_minutes": int(s.freshFor() / time.Minute),
		"stations": map[string]any{
			"enabled":   s.Stations != nil,
			"principal": StationPrincipal,
			"duration_minutes": map[string]int{
				"min": MinStationMinutes, "max": MaxStationMinutes, "default": DefaultStationMinutes,
			},
		},
	})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
