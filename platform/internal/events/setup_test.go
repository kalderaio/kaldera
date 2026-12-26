package events

// The test environment: a schema per test in TEST_POSTGRES_URL, tokens with each role, and request helpers.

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
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
	"github.com/openkaldera/kaldera/platform/internal/settingsdoc"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken/signedtokentest"
)

// Unit tests that need no database.

type env struct {
	t     *testing.T
	srv   *httptest.Server
	store *Store
	cfg   Config
}

// testURL is TEST_POSTGRES_URL with a schema of the test's own, dropped afterwards.
func testURL(t *testing.T) string {
	t.Helper()
	url := os.Getenv("TEST_POSTGRES_URL")
	if url == "" {
		t.Skip("TEST_POSTGRES_URL not set")
	}
	schema := fmt.Sprintf("evtest_%d", rand.Uint32())
	admin, err := pgxpool.New(context.Background(), url)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := admin.Exec(context.Background(), "CREATE SCHEMA "+schema); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		admin.Exec(context.Background(), "DROP SCHEMA "+schema+" CASCADE")
		admin.Close()
	})
	sep := "?"
	if strings.Contains(url, "?") {
		sep = "&"
	}
	return url + sep + "search_path=" + schema
}

func setup(t *testing.T) *env {
	t.Helper()
	return setupWith(t, nil)
}

// setupWith is setup with the configuration changed by change before it is resolved.
func setupWith(t *testing.T, change func(*Config)) *env {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	store, err := Open(ctx, testURL(t), "auto")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(store.Close)
	// Cleanups run last-first: stop the listener (which holds a connection) before the pool is closed.
	lctx, lcancel := context.WithCancel(ctx)
	t.Cleanup(lcancel)
	dir := t.TempDir()
	tokens := filepath.Join(dir, "tokens.json")
	os.WriteFile(tokens, []byte(`[
		{"token":"analyst-0000000000","principal":"user:ana"},
		{"token":"seismo-00000000000","principal":"user:sei"},
		{"token":"magnitude-00000000","principal":"service:magnitude"},
		{"token":"locator-0000000000","principal":"service:locator"},
		{"token":"classifier-0000000","principal":"service:classifier"},
		{"token":"momenttensor-00000","principal":"service:momenttensor"},
		{"token":"viewer-00000000000","principal":"user:vic"},
		{"token":"admin-000000000000","principal":"user:adm"},
		{"token":"picker-00000000000","principal":"user:pia"},
		{"token":"reviewer-000000000","principal":"user:rey"},
		{"token":"reader-00000000000","principal":"user:red"}]`), 0o600)
	as, err := auth.Load(tokens, signedtokentest.WritePublicKeys(t, dir))
	if err != nil {
		t.Fatal(err)
	}
	store.Authz = authztest.New(t, grants...)
	store.Reconcile(ctx)
	cfg := testConfig()
	cfg.Volcanoes[0].Alerts.Rules = []Rule{{ID: "vt-swarm", DisplayName: "VT swarm", Types: []string{"VTA", "VTB"}, Measure: "count",
		WindowS: 3600, Threshold: 3, Severity: "warning"}}
	if change != nil {
		change(&cfg)
	}
	if err := cfg.resolve(); err != nil {
		t.Fatal(err)
	}
	hub := NewHub(store)
	go hub.Run(lctx)
	mux := http.NewServeMux()
	(&API{Store: store, Auth: as, Settings: StaticSettings(cfg), HazardZones: settingsdoc.New(store.HazardZones()), Hub: hub, QuakeMLAuthority: "id.test"}).Mount(mux)
	srv := httptest.NewServer(mux)
	t.Cleanup(func() { srv.CloseClientConnections(); srv.Close() })
	return &env{t: t, srv: srv, store: store, cfg: cfg}
}

func (e *env) do(method, path, token string, body any, hdr ...string) (int, http.Header, []byte) {
	e.t.Helper()
	var r io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		r = bytes.NewReader(b)
	}
	req, _ := http.NewRequest(method, e.srv.URL+path, r)
	req.Header.Set("Authorization", "Bearer "+token)
	for i := 0; i+1 < len(hdr); i += 2 {
		req.Header.Set(hdr[i], hdr[i+1])
	}
	t0 := time.Now()
	resp, err := http.DefaultClient.Do(req)
	if d := time.Since(t0); d > 300*time.Millisecond {
		e.t.Logf("SLOW %s %s: %v", method, path, d)
	}
	if err != nil {
		e.t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, resp.Header, b
}

func (e *env) event(b []byte) Event {
	var ev Event
	if err := json.Unmarshal(b, &ev); err != nil {
		e.t.Fatalf("%v: %s", err, b)
	}
	return ev
}

// grants are the test principals' roles. ana picks and sei reviews in main, and both may create catalogues; vic and
// red read main; the applications do their tasks wherever a catalogue turns them on; adm administers the platform.
// pia and rey have no role outside the catalogues tests make. Groups have members for the group tests.
var grants = []authz.Tuple{
	{User: "user:adm", Relation: "admin", Object: authz.Platform},
	{User: "user:ana", Relation: "analyst", Object: authz.Platform},
	{User: "user:sei", Relation: "analyst", Object: authz.Platform},
	{User: "user:ana", Relation: "analyst", Object: "catalogue:main"},
	{User: "user:sei", Relation: "reviewer", Object: "catalogue:main"},
	{User: "user:vic", Relation: "viewer", Object: "catalogue:main"},
	{User: "user:red", Relation: "viewer", Object: "catalogue:main"},
	{User: "service:magnitude", Relation: "measurer", Object: authz.Platform},
	{User: "service:locator", Relation: "locator", Object: authz.Platform},
	{User: "service:classifier", Relation: "classifier", Object: authz.Platform},
	{User: "service:momenttensor", Relation: "measurer", Object: authz.Platform},
	{User: "user:gus", Relation: "member", Object: "group:volcanologists"},
	{User: "user:ivy", Relation: "member", Object: "group:interns"},
	{User: "user:sid", Relation: "member", Object: "group:interns"},
	{User: "user:sid", Relation: "member", Object: "group:seniors"},
}

// userToken is an IAM-issued sign-in token.
func userToken(t *testing.T, subject string) string {
	t.Helper()
	return signedtokentest.Sign(t, signedtoken.Claims{Subject: subject, Kind: "user",
		ExpiresAt: time.Now().Add(time.Hour).Unix()}, time.Now())
}

const (
	pickerT   = "picker-00000000000"
	reviewerT = "reviewer-000000000"
	readerT   = "reader-00000000000"
	analyst   = "analyst-0000000000"
	seismo    = "seismo-00000000000"
	magApp    = "magnitude-00000000"
	viewer    = "viewer-00000000000"
	adminT    = "admin-000000000000"
)

func input(at string, typ string) map[string]any {
	return map[string]any{"volcano": "volcano1", "time": at, "duration_s": 20, "type": typ,
		"picks": []map[string]any{{"sid": "FDSN:XX_STN01_00_H_H_Z", "phase": "P", "time": at}}}
}
