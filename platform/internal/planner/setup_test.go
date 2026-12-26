package planner

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/openkaldera/kaldera/platform/internal/apierr/apierrtest"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
)

const (
	adminTok    = "tok-admin"
	reviewerTok = "tok-reviewer"
	operatorTok = "tok-operator"
	analystTok  = "tok-analyst"
	viewerTok   = "tok-viewer"
	opsOnlyTok  = "tok-ops-only"
	outsiderTok = "tok-outsider"

	admin    = "admin@example.org"
	reviewer = "rita.reviewer@example.org"
	operator = "oscar.operator@example.org"
	analyst  = "ana.analyst@example.org"
	viewer   = "vera.viewer@example.org"
	opsOnly  = "omar.ops@example.org"
	outsider = "otto.outsider@example.org"
)

type fixture struct {
	t     *testing.T
	svc   *Service
	srv   *httptest.Server
	reg   *fakeRegistry
	clock time.Time
}

// newFixture serves the planner over the memory store, or over Postgres when TEST_POSTGRES_URL is set, with the
// real authorization model (OpenFGA when TEST_OPENFGA_URL is set) and a fake registry.
func newFixture(t *testing.T) *fixture {
	t.Helper()
	dir := t.TempDir()
	tokens := filepath.Join(dir, "tokens.json")
	var entries []string
	for tok, email := range map[string]string{adminTok: admin, reviewerTok: reviewer, operatorTok: operator, analystTok: analyst, viewerTok: viewer, outsiderTok: outsider, opsOnlyTok: opsOnly} {
		entries = append(entries, fmt.Sprintf(`{"token":%q,"principal":"user:%s"}`, tok, email))
	}
	os.WriteFile(tokens, []byte("["+strings.Join(entries, ",")+"]"), 0o600)
	a, err := auth.LoadTokens(tokens)
	if err != nil {
		t.Fatal(err)
	}
	az := authztest.New(t,
		authz.Tuple{User: "user:" + admin, Relation: "admin", Object: authz.Platform},
		authz.Tuple{User: "user:" + reviewer, Relation: "reviewer", Object: authz.Platform},
		authz.Tuple{User: "user:" + reviewer, Relation: "operator", Object: authz.Platform},
		authz.Tuple{User: "user:" + operator, Relation: "operator", Object: authz.Platform},
		authz.Tuple{User: "user:" + operator, Relation: "analyst", Object: authz.Platform},
		authz.Tuple{User: "user:" + analyst, Relation: "analyst", Object: authz.Platform},
		authz.Tuple{User: "user:" + viewer, Relation: "viewer", Object: authz.Platform},
		authz.Tuple{User: "user:" + opsOnly, Relation: "operator", Object: authz.Platform},
	)
	fx := &fixture{t: t, reg: newFakeRegistry(), clock: time.Date(2026, 11, 2, 9, 0, 0, 0, time.UTC)}
	fx.svc = &Service{Store: testStore(t), Auth: a, Authz: az, Registry: fx.reg, Location: time.UTC, Now: func() time.Time { return fx.clock },
		Directory: fakeDirectory{admin, reviewer, operator, analyst, viewer}}
	if _, err := fx.svc.SyncPeople(context.Background()); err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	fx.svc.Routes(mux)
	fx.srv = httptest.NewServer(mux)
	t.Cleanup(fx.srv.Close)
	return fx
}

var pgOnce sync.Mutex

func testStore(t *testing.T) Store {
	u := os.Getenv("TEST_POSTGRES_URL")
	if u == "" {
		return NewMemoryStore()
	}
	pgOnce.Lock()
	t.Cleanup(pgOnce.Unlock)
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, u)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	for _, table := range []string{"planner_tasks", "planner_plans", "planner_schedules", "planner_people", "planner_views", "planner_notifications",
		"planner_docs", "planner_task_templates", "planner_feed"} {
		_, _ = pool.Exec(ctx, "DELETE FROM "+table)
	}
	pg, err := OpenPG(ctx, u, "auto")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pg.Close)
	return pg
}

func (fx *fixture) today() string { return dayOf(fx.clock) }

func (fx *fixture) day(n int) string { return addDays(fx.today(), n) }

// do sends a request and decodes a JSON reply into out when given.
func (fx *fixture) do(method, path, tok string, body any, out any) int {
	fx.t.Helper()
	var r io.Reader
	if body != nil {
		if s, ok := body.(string); ok {
			r = strings.NewReader(s)
		} else {
			b, _ := json.Marshal(body)
			r = bytes.NewReader(b)
		}
	}
	req, _ := http.NewRequest(method, fx.srv.URL+path, r)
	if tok != "" {
		req.Header.Set("Authorization", "Bearer "+tok)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		fx.t.Fatal(err)
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	apierrtest.Check(fx.t, res, b)
	if out != nil && len(b) > 0 {
		if err := json.Unmarshal(b, out); err != nil {
			fx.t.Fatalf("%s %s: %d %s", method, path, res.StatusCode, b)
		}
	}
	return res.StatusCode
}

// must sends a request that must answer want, and returns the decoded reply.
func (fx *fixture) must(want int, method, path, tok string, body any) map[string]any {
	fx.t.Helper()
	var out map[string]any
	if got := fx.do(method, path, tok, body, &out); got != want {
		fx.t.Fatalf("%s %s: got %d, want %d: %v", method, path, got, want, out)
	}
	return out
}

// refused sends a request that must be refused with want and a message containing msg.
func (fx *fixture) refused(want int, msg, method, path, tok string, body any) {
	fx.t.Helper()
	out := fx.must(want, method, path, tok, body)
	if e, _ := out["error"].(string); !strings.Contains(e, msg) {
		fx.t.Fatalf("%s %s: error %q, want it to say %q", method, path, e, msg)
	}
}

func (fx *fixture) task(tok string, body map[string]any) map[string]any {
	fx.t.Helper()
	return fx.must(http.StatusCreated, "POST", "/v1/tasks", tok, body)
}

func strs(v any) []string {
	var out []string
	for _, x := range v.([]any) {
		out = append(out, x.(string))
	}
	return out
}

type fakeDirectory []string

func (d fakeDirectory) PlatformUsers(context.Context) ([]string, error) { return d, nil }

type fakeRegistry struct {
	mu      sync.Mutex
	down    bool
	refuse  map[string]bool // objects the caller may not write to
	written []fakeWork
}

type fakeWork struct {
	token, objectType, objectID string
	entry                       WorkEntry
}

func newFakeRegistry() *fakeRegistry { return &fakeRegistry{refuse: map[string]bool{}} }

func (r *fakeRegistry) Index(context.Context) (*RegistryIndex, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.down {
		return nil, ErrRegistryUnavailable
	}
	idx := &RegistryIndex{Stations: map[string]string{}, Sites: map[string]RegistrySite{}, Assets: map[string]RegistryAsset{}}
	for _, s := range []RegistrySite{{"site-st01", "station", "ST01", "Summit"}, {"site-st02", "station", "ST02", "Flank"},
		{"site-post", "post", "", "Observation post"}} {
		idx.Sites[s.ID] = s
		if s.Code != "" {
			idx.Stations[s.Code] = s.ID
		}
	}
	for _, a := range []RegistryAsset{{"ast-tilt", "asset", "tiltmeter", "site-st01", "AST-1"}, {"ins-batt", "instrument", "battery", "site-st01", "Battery"},
		{"ast-cam", "asset", "camera", "site-post", "AST-2"}} {
		idx.Assets[a.ID] = a
	}
	return idx, nil
}

func (r *fakeRegistry) RecordWork(_ context.Context, token, objectType, objectID string, e WorkEntry) (string, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.down {
		return "", ErrRegistryUnavailable
	}
	if r.refuse[objectType+"/"+objectID] {
		return "", ErrRegistryForbidden
	}
	r.written = append(r.written, fakeWork{token, objectType, objectID, e})
	return fmt.Sprintf("ev-%d", len(r.written)), nil
}
