package lahar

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
	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

const (
	adminTok    = "tok-admin-0000000000000001"
	reviewerTok = "tok-reviewer-00000000000002"
	operatorTok = "tok-operator-00000000000003"
	analystTok  = "tok-analyst-000000000000004"
	viewerTok   = "tok-viewer-0000000000000005"
	feederTok   = "tok-feeder-000000000000006"

	admin    = "admin@example.org"
	reviewer = "rita.reviewer@example.org"
	operator = "oscar.operator@example.org"
	analyst  = "ana.analyst@example.org"
	viewer   = "vera.viewer@example.org"
)

type fixture struct {
	t     *testing.T
	svc   *Service
	srv   *httptest.Server
	clock time.Time
	mu    sync.Mutex
}

// newFixture serves the service over the memory store (or Postgres when TEST_POSTGRES_URL is set) with the real
// authorization model, the sample written at a fixed clock and its readings.
func newFixture(t *testing.T) *fixture {
	t.Helper()
	dir := t.TempDir()
	tokens := filepath.Join(dir, "tokens.json")
	var entries []string
	for tok, p := range map[string]string{adminTok: "user:" + admin, reviewerTok: "user:" + reviewer, operatorTok: "user:" + operator,
		analystTok: "user:" + analyst, viewerTok: "user:" + viewer, feederTok: "service:rain-feeder"} {
		entries = append(entries, fmt.Sprintf(`{"token":%q,"principal":%q}`, tok, p))
	}
	os.WriteFile(tokens, []byte("["+strings.Join(entries, ",")+"]"), 0o600)
	a, err := auth.LoadTokens(tokens)
	if err != nil {
		t.Fatal(err)
	}
	az := authztest.New(t,
		authz.Tuple{User: "user:" + admin, Relation: "admin", Object: authz.Platform},
		authz.Tuple{User: "user:" + reviewer, Relation: "reviewer", Object: authz.Platform},
		authz.Tuple{User: "user:" + operator, Relation: "operator", Object: authz.Platform},
		authz.Tuple{User: "user:" + analyst, Relation: "analyst", Object: authz.Platform},
		authz.Tuple{User: "user:" + viewer, Relation: "viewer", Object: authz.Platform},
		authz.Tuple{User: "service:rain-feeder", Relation: "writer", Object: authz.Platform},
	)
	fx := &fixture{t: t, clock: time.Date(2026, 11, 20, 8, 3, 0, 0, time.UTC)}
	fx.svc = &Service{Store: testStore(t), Auth: a, Authz: az, Now: fx.now, SeasonStartMonth: 11}
	if _, err := fx.svc.Seed(context.Background()); err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	fx.svc.Routes(mux)
	fx.srv = httptest.NewServer(mux)
	t.Cleanup(fx.srv.Close)
	return fx
}

func (fx *fixture) now() time.Time {
	fx.mu.Lock()
	defer fx.mu.Unlock()
	return fx.clock
}

func (fx *fixture) advance(d time.Duration) {
	fx.mu.Lock()
	fx.clock = fx.clock.Add(d)
	fx.mu.Unlock()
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
	for _, k := range []docstore.Kind{kRivers, kPoints, kGauges, kDetectors, kFlowEvents, kLahars, kAlarms, kSettings} {
		_, _ = pool.Exec(ctx, "DELETE FROM "+k.Table)
	}
	_, _ = pool.Exec(ctx, "DELETE FROM lahar_readings")
	pg, err := OpenPG(ctx, u, "auto")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pg.Close)
	return pg
}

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

func (fx *fixture) must(want int, method, path, tok string, body any) map[string]any {
	fx.t.Helper()
	var out map[string]any
	if got := fx.do(method, path, tok, body, &out); got != want {
		fx.t.Fatalf("%s %s: got %d, want %d: %v", method, path, got, want, out)
	}
	return out
}

func (fx *fixture) refused(want int, msg, method, path, tok string, body any) {
	fx.t.Helper()
	out := fx.must(want, method, path, tok, body)
	if e, _ := out["error"].(string); !strings.Contains(e, msg) {
		fx.t.Fatalf("%s %s: error %q, want it to say %q", method, path, e, msg)
	}
}

func objs(v any) []map[string]any {
	var out []map[string]any
	for _, x := range v.([]any) {
		out = append(out, x.(map[string]any))
	}
	return out
}

func byKey(list []map[string]any, key, val string) map[string]any {
	for _, x := range list {
		if x[key] == val {
			return x
		}
	}
	return nil
}
