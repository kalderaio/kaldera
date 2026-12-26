package iam

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math/rand/v2"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken/signedtokentest"
)

// settingsEnv is an IAM service on its own schema of TEST_POSTGRES_URL, with an administrator and a viewer of the
// platform. Relationships are in OpenFGA when TEST_OPENFGA_URL is set, else in the in-memory model.
type settingsEnv struct {
	t            *testing.T
	srv          *httptest.Server
	svc          *Service
	admin, viewr string
}

func newSettingsEnv(t *testing.T) *settingsEnv {
	t.Helper()
	url := os.Getenv("TEST_POSTGRES_URL")
	if url == "" {
		t.Skip("TEST_POSTGRES_URL not set")
	}
	ctx := context.Background()
	schema := fmt.Sprintf("iamset_%d", rand.Uint32())
	pool, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, "CREATE SCHEMA "+schema); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		pool.Exec(context.Background(), "DROP SCHEMA "+schema+" CASCADE")
		pool.Close()
	})
	sep := "?"
	if strings.Contains(url, "?") {
		sep = "&"
	}
	svc, err := New(ctx, url+sep+"search_path="+schema, Keys{Private: signedtokentest.Private}, authztest.New(t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(svc.Close)
	if _, err := svc.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	if created, err := svc.Bootstrap(ctx, "admin@x.test", "admin-password-123"); err != nil || !created {
		t.Fatal(created, err)
	}
	createWithPassword(t, svc, "viewer@x.test", "viewer-password-123", Binding{Resource: platformName, Role: "viewer"})
	adm, _, err := svc.Login(ctx, "admin@x.test", "admin-password-123")
	if err != nil {
		t.Fatal(err)
	}
	vw, _, err := svc.Login(ctx, "viewer@x.test", "viewer-password-123")
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(svc.Handler())
	t.Cleanup(srv.Close)
	return &settingsEnv{t: t, srv: srv, svc: svc, admin: adm, viewr: vw}
}

// createWithPassword adds a person who has already replaced their temporary password with pw.
func createWithPassword(t *testing.T, svc *Service, email, pw string, bindings ...Binding) {
	t.Helper()
	ctx := context.Background()
	if _, _, err := svc.CreateUser(ctx, "user:admin@x.test", email, "", bindings); err != nil {
		t.Fatal(err)
	}
	setOwnPassword(t, svc, email, pw)
}

func setOwnPassword(t *testing.T, svc *Service, email, pw string) {
	t.Helper()
	hash, err := HashPassword(pw)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.db.Exec(context.Background(), `UPDATE users SET password_hash = $2, password_temporary_until = NULL WHERE email = $1`, email, hash); err != nil {
		t.Fatal(err)
	}
}

func (e *settingsEnv) do(method, path, token string, body any) (int, map[string]any) {
	e.t.Helper()
	var r io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		r = bytes.NewReader(b)
	}
	req, _ := http.NewRequest(method, e.srv.URL+path, r)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatal(err)
	}
	defer resp.Body.Close()
	var out map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&out)
	return resp.StatusCode, out
}

func TestSettings(t *testing.T) {
	e := newSettingsEnv(t)
	ctx := context.Background()

	// A fresh installation: version 1, every field empty (the product defaults).
	code, got := e.do("GET", "/v1/settings", e.viewr, nil)
	if code != 200 || got["version"].(float64) != 1 {
		t.Fatalf("initial: %d %v", code, got)
	}
	if code, _ := e.do("GET", "/v1/settings", "", nil); code != 401 {
		t.Fatalf("without a token: %d", code)
	}

	doc := map[string]any{
		"observatory": map[string]any{"name": "  Sample Volcano Observatory ", "short_name": "Sample Observatory"},
		"defaults":    map[string]any{"language": "id", "time_zone": "Asia/Jakarta", "theme": "dark"},
		"support":     map[string]any{"name": "Platform desk", "email": "desk@observatory.test", "phone": "+62 274 555 0100", "url": "https://desk.observatory.test"},
		"notice":      map[string]any{"text": "Maintenance on Saturday 08:00 WIB"},
	}
	// Only an administrator may change them.
	if code, _ := e.do("PUT", "/v1/settings", e.viewr, map[string]any{"version": 1, "settings": doc}); code != 403 {
		t.Fatalf("viewer put: %d", code)
	}
	code, got = e.do("PUT", "/v1/settings", e.admin, map[string]any{"version": 1, "settings": doc})
	if code != 200 || got["version"].(float64) != 2 || got["updated_by"] != "user:admin@x.test" {
		t.Fatalf("put: %d %v", code, got)
	}
	s := got["settings"].(map[string]any)
	if s["observatory"].(map[string]any)["name"] != "Sample Volcano Observatory" || s["notice"].(map[string]any)["tone"] != "info" {
		t.Fatalf("not normalised: %v", s)
	}

	// An edit of an older version is refused with the current document.
	code, got = e.do("PUT", "/v1/settings", e.admin, map[string]any{"version": 1, "settings": doc})
	if code != 409 || got["current"].(map[string]any)["version"].(float64) != 2 {
		t.Fatalf("stale put: %d %v", code, got)
	}

	// Saving the same document again changes nothing (no new version, no audit entry).
	if code, got = e.do("PUT", "/v1/settings", e.admin, map[string]any{"version": 2, "settings": doc}); code != 200 || got["version"].(float64) != 2 {
		t.Fatalf("unchanged put: %d %v", code, got)
	}

	// Invalid values are refused, naming the field.
	for field, bad := range map[string]map[string]any{
		"defaults.language":  {"defaults": map[string]any{"language": "fr"}},
		"defaults.theme":     {"defaults": map[string]any{"theme": "pink"}},
		"defaults.time_zone": {"defaults": map[string]any{"time_zone": "Mars/Olympus"}},
		"support.email":      {"support": map[string]any{"email": "not an address"}},
		"support.url":        {"support": map[string]any{"url": "javascript:alert(1)"}},
		"notice.tone":        {"notice": map[string]any{"text": "x", "tone": "party"}},
		"observatory.name":   {"observatory": map[string]any{"name": strings.Repeat("x", 81)}},
	} {
		code, got := e.do("PUT", "/v1/settings", e.admin, map[string]any{"version": 2, "settings": bad})
		if code != 400 || !strings.Contains(fmt.Sprint(got["error"]), field) {
			t.Errorf("%s: %d %v", field, code, got)
		}
	}

	// The public subset: names and defaults, without a token, and no contacts or notice.
	code, got = e.do("GET", "/v1/settings/public", "", nil)
	pub := got["settings"].(map[string]any)
	if code != 200 || pub["observatory"].(map[string]any)["short_name"] != "Sample Observatory" || pub["support"] != nil || pub["notice"] != nil {
		t.Fatalf("public: %d %v", code, got)
	}

	// The audit trail names the fields that changed.
	evs, err := e.svc.Audit(ctx, 10)
	if err != nil {
		t.Fatal(err)
	}
	var found bool
	for _, a := range evs {
		if a.Action == "settings.update" {
			found = true
			if a.Actor != "//iam.openkaldera.org/users/admin@x.test" || a.Target != "//iam.openkaldera.org/platform" || !strings.Contains(a.Detail, "observatory.name") || !strings.Contains(a.Detail, "defaults.theme") {
				t.Fatalf("audit: %+v", a)
			}
		}
	}
	if !found {
		t.Fatal("no settings.update audit entry")
	}
}
