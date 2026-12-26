package aviation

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
	otherTok    = "tok-other-reviewer"
	analystTok  = "tok-analyst"
	viewerTok   = "tok-viewer"

	admin    = "admin@example.org"
	reviewer = "rita.reviewer@example.org"
	other    = "rudi.reviewer@example.org"
	analyst  = "ana.analyst@example.org"
	viewer   = "vera.viewer@example.org"
)

type fixture struct {
	t     *testing.T
	svc   *Service
	srv   *httptest.Server
	bc    *fakeBroadcast
	clock time.Time
}

// newFixture serves the service over the memory store, or Postgres when TEST_POSTGRES_URL is set, with the real
// authorization model (OpenFGA when TEST_OPENFGA_URL is set) and a fake Broadcast.
func newFixture(t *testing.T) *fixture {
	t.Helper()
	dir := t.TempDir()
	tokens := filepath.Join(dir, "tokens.json")
	var entries []string
	for tok, email := range map[string]string{adminTok: admin, reviewerTok: reviewer, otherTok: other, analystTok: analyst, viewerTok: viewer} {
		entries = append(entries, fmt.Sprintf(`{"token":%q,"principal":"user:%s"}`, tok, email))
	}
	if err := os.WriteFile(tokens, []byte("["+strings.Join(entries, ",")+"]"), 0o600); err != nil {
		t.Fatal(err)
	}
	a, err := auth.LoadTokens(tokens)
	if err != nil {
		t.Fatal(err)
	}
	az := authztest.New(t,
		authz.Tuple{User: "user:" + admin, Relation: "admin", Object: authz.Platform},
		authz.Tuple{User: "user:" + reviewer, Relation: "reviewer", Object: authz.Platform},
		authz.Tuple{User: "user:" + other, Relation: "reviewer", Object: authz.Platform},
		authz.Tuple{User: "user:" + analyst, Relation: "analyst", Object: authz.Platform},
		authz.Tuple{User: "user:" + viewer, Relation: "viewer", Object: authz.Platform},
	)
	fx := &fixture{t: t, bc: newFakeBroadcast(), clock: time.Date(2026, 12, 5, 9, 0, 0, 0, time.UTC)}
	fx.svc = &Service{Store: testStore(t), Auth: a, Authz: az, Broadcast: fx.bc, Now: func() time.Time { return fx.clock }}
	mux := http.NewServeMux()
	fx.svc.Routes(mux)
	fx.srv = httptest.NewServer(mux)
	t.Cleanup(fx.srv.Close)
	return fx
}

var pgOnce sync.Mutex

// testStore drops and recreates the tables on Postgres: sent notices and their history cannot be deleted.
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
	for _, table := range []string{"aviation_notices", "aviation_notice_history", "aviation_deliveries", "aviation_observations",
		"aviation_recipients", "aviation_settings", schema.MigrationTable()} {
		if _, err := pool.Exec(ctx, "DROP TABLE IF EXISTS "+table); err != nil {
			t.Fatal(err)
		}
	}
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

// settings writes the settings with changes over a valid base.
func (fx *fixture) settings(change func(s map[string]any)) {
	fx.t.Helper()
	s := map[string]any{
		"svo": "TEST OBSERVATORY", "contacts": "DUTY OFFICER PTEL +62 812-0000-1234", "cloud_unit": "M", "elev_unit": "M",
		"numbering": map[string]any{"carry_over": []any{}}, "two_person_rule": true, "broadcast_priority": "warning",
		"reissue":        map[string]any{"yellow_days": 14, "orange_days": 7, "red_hours": 24, "eruption_hours": 6, "honour_next_by": true},
		"aftn":           map[string]any{"enabled": true, "originator": "ZZZZYMYX", "priority": "FF"},
		"eruption_types": []any{"EXPLOSION"},
	}
	if change != nil {
		change(s)
	}
	fx.must(200, "PUT", "/v1/settings", adminTok, s)
}

// ready sets settings and two recipients (an email with a Broadcast contact and an AFTN address).
func (fx *fixture) ready(twoPerson bool) {
	fx.t.Helper()
	fx.settings(func(s map[string]any) { s["two_person_rule"] = twoPerson })
	fx.must(201, "POST", "/v1/recipients", adminTok, map[string]any{"display_name": "Test VAAC", "kind": "vaac", "channel": "email", "address": "vaac@vaac.example.org"})
	fx.must(201, "POST", "/v1/recipients", adminTok, map[string]any{"display_name": "Test ACC", "kind": "acc", "channel": "aftn", "address": "zzzzzqzx"})
}

func noticeBody(change func(b map[string]any)) map[string]any {
	b := map[string]any{
		"volcano": "testvolcano", "volcano_name": "Test Volcano", "volcano_number": "999999", "lat": -7.5407, "lon": 100.4457,
		"area": "Testland", "source_elev_m": 2930.0, "current_code": "orange", "activity": "heightened_unrest",
		"remarks": "Unrest continues.",
	}
	if change != nil {
		change(b)
	}
	return b
}

func (fx *fixture) draft(tok string, change func(b map[string]any)) string {
	fx.t.Helper()
	return fx.must(201, "POST", "/v1/notices", tok, noticeBody(change))["id"].(string)
}

type fakeBroadcast struct {
	mu         sync.Mutex
	down       bool
	approval   bool
	refuseAppr bool
	contacts   []Contact
	created    []map[string]any
	status     map[string]string
	submitter  map[string]string
	approvedBy map[string]string
	sent       []string
	recipients map[string][]BroadcastRecipient
}

func newFakeBroadcast() *fakeBroadcast {
	c := Contact{ID: "ct-vaac", DisplayName: "VAAC"}
	c.Emails = append(c.Emails, struct {
		Address string `json:"address"`
	}{"VAAC@vaac.example.org"})
	return &fakeBroadcast{contacts: []Contact{c}, approval: true, status: map[string]string{}, submitter: map[string]string{}, approvedBy: map[string]string{},
		recipients: map[string][]BroadcastRecipient{}}
}

func (f *fakeBroadcast) Contacts(context.Context) ([]Contact, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.down {
		return nil, fmt.Errorf("connection refused")
	}
	return f.contacts, nil
}

func (f *fakeBroadcast) Create(_ context.Context, in map[string]any) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.created = append(f.created, in)
	id := fmt.Sprintf("bc-%d", len(f.created))
	f.status[id] = "draft"
	return id, nil
}

func (f *fakeBroadcast) Submit(_ context.Context, id string) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if !f.approval {
		return false, nil
	}
	f.status[id], f.submitter[id] = "pending_approval", "service:aviation"
	return true, nil
}

func (f *fakeBroadcast) Approve(_ context.Context, token, id string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.refuseAppr {
		return &BroadcastError{403, "permission_denied", "forbidden"}
	}
	f.status[id], f.approvedBy[id] = "approved", token
	return nil
}

func (f *fakeBroadcast) Send(_ context.Context, id string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.approval && f.status[id] != "approved" {
		return ErrApprovalNeeded
	}
	f.status[id] = "sending"
	f.sent = append(f.sent, id)
	return nil
}

func (f *fakeBroadcast) Retry(context.Context, string) error { return nil }

func (f *fakeBroadcast) Status(_ context.Context, id string) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.status[id], nil
}

func (f *fakeBroadcast) Recipients(_ context.Context, id string) ([]BroadcastRecipient, []BroadcastExclusion, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.recipients[id], nil, nil
}
