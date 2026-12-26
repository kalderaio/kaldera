package broadcast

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

	admin    = "admin@example.org"
	reviewer = "rita.reviewer@example.org"
	operator = "oscar.operator@example.org"
	analyst  = "ana.analyst@example.org"
	viewer   = "vera.viewer@example.org"

	hookSecret = "test-webhook-secret"
)

type fixture struct {
	t     *testing.T
	svc   *Service
	srv   *httptest.Server
	clock time.Time
	mu    sync.Mutex
}

// newFixture serves the broadcast service over the memory store (or Postgres when TEST_POSTGRES_URL is set) with
// the real authorization model, the demo's seed and a fixed clock: 2026-11-02 03:00 UTC, 10:00 in Jakarta, outside
// the quiet hours.
func newFixture(t *testing.T) *fixture {
	t.Helper()
	dir := t.TempDir()
	tokens := filepath.Join(dir, "tokens.json")
	var entries []string
	for tok, email := range map[string]string{adminTok: admin, reviewerTok: reviewer, operatorTok: operator, analystTok: analyst, viewerTok: viewer} {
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
		authz.Tuple{User: "user:" + analyst, Relation: "analyst", Object: authz.Platform},
		authz.Tuple{User: "user:" + viewer, Relation: "viewer", Object: authz.Platform},
	)
	sealer, err := NewSealer([]byte(strings.Repeat("ab", 32)))
	if err != nil {
		t.Fatal(err)
	}
	fx := &fixture{t: t, clock: time.Date(2026, 11, 2, 3, 0, 0, 0, time.UTC)}
	fx.svc = &Service{Store: testStore(t), Auth: a, Authz: az, Sealer: sealer, Resolver: SecretResolver{Dir: dir},
		Webhooks: WebhookSecrets{Simulated: hookSecret}, Now: fx.now}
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

// run lets the dispatcher work through everything due over d, a pass every step.
func (fx *fixture) run(d, step time.Duration) {
	fx.t.Helper()
	for end := fx.now().Add(d); !fx.now().After(end); fx.advance(step) {
		for {
			n, err := fx.svc.DispatchOnce(context.Background())
			if err != nil {
				fx.t.Fatal(err)
			}
			if n == 0 {
				break
			}
		}
	}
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
	for _, k := range []docstore.Kind{kContacts, kOrgs, kGroups, kSuppressions, kDismissed, kHistory, kTemplates, kChannels, kSettings, kBroadcasts, kRecipients, kReplies, kDaily} {
		_, _ = pool.Exec(ctx, "DELETE FROM "+k.Table)
	}
	pg, err := OpenPG(ctx, u, "auto")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pg.Close)
	return pg
}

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

// signed posts a simulated provider callback.
func (fx *fixture) signed(body any) (int, map[string]any) {
	fx.t.Helper()
	b, _ := json.Marshal(body)
	req, _ := http.NewRequest("POST", fx.srv.URL+"/v1/webhooks/simulated", bytes.NewReader(b))
	req.Header.Set("X-Signature-256", "sha256="+sha256Hex(hookSecret, b))
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		fx.t.Fatal(err)
	}
	defer res.Body.Close()
	var out map[string]any
	_ = json.NewDecoder(res.Body).Decode(&out)
	return res.StatusCode, out
}

func (fx *fixture) broadcast(id string) map[string]any {
	fx.t.Helper()
	return fx.must(200, "GET", "/v1/broadcasts/"+id, adminTok, nil)
}

func (fx *fixture) recipients(id string) []map[string]any {
	fx.t.Helper()
	out := fx.must(200, "GET", "/v1/broadcasts/"+id+"/recipients", adminTok, nil)
	return objs(out["recipients"])
}

func objs(v any) []map[string]any {
	var out []map[string]any
	for _, x := range v.([]any) {
		out = append(out, x.(map[string]any))
	}
	return out
}

func strs(v any) []string {
	var out []string
	for _, x := range v.([]any) {
		out = append(out, x.(string))
	}
	return out
}

func num(v any) int { return int(v.(float64)) }

// emailDraft is a routine email to the observatory's staff, ready to send.
func emailDraft(over map[string]any) map[string]any {
	d := map[string]any{
		"title": "Staff notice", "priority": "routine", "channels": []string{"email"}, "language_mode": "auto",
		"audience": map[string]any{"groups": []string{"g-staff"}},
		"content": []map[string]any{
			{"language": "id", "email_subject": "Halo {{name}}", "email_body": "Isi {{level}}"},
			{"language": "en", "email_subject": "Hello {{name}}", "email_body": "Body {{level}}"},
		},
		"variables": map[string]string{"level": "III"},
	}
	for k, v := range over {
		d[k] = v
	}
	return d
}
