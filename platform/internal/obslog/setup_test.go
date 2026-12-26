package obslog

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

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/apierr/apierrtest"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
)

const (
	adminTok    = "tok-admin"
	reviewerTok = "tok-reviewer"
	analystTok  = "tok-analyst"
	observerTok = "tok-observer"
	viewerTok   = "tok-viewer"

	admin    = "admin@example.org"
	reviewer = "rita.reviewer@example.org"
	analyst  = "ana.analyst@example.org"
	observer = "oki.observer@example.org"
	viewer   = "vera.viewer@example.org"
)

type fixture struct {
	t     *testing.T
	svc   *Service
	srv   *httptest.Server
	bc    *fakeBroadcast
	src   *fakeSources
	clock time.Time
}

// newFixture serves the service over the memory store, or Postgres when TEST_POSTGRES_URL is set, with the real
// authorization model (OpenFGA when TEST_OPENFGA_URL is set), fake sources and a fake Broadcast.
func newFixture(t *testing.T) *fixture {
	t.Helper()
	dir := t.TempDir()
	tokens := filepath.Join(dir, "tokens.json")
	var entries []string
	for tok, email := range map[string]string{adminTok: admin, reviewerTok: reviewer, analystTok: analyst, observerTok: observer, viewerTok: viewer} {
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
		authz.Tuple{User: "user:" + analyst, Relation: "analyst", Object: authz.Platform},
		authz.Tuple{User: "user:" + observer, Relation: "operator", Object: authz.Platform},
		authz.Tuple{User: "user:" + viewer, Relation: "viewer", Object: authz.Platform},
	)
	fx := &fixture{t: t, bc: newFakeBroadcast(), src: &fakeSources{}, clock: time.Date(2026, 12, 5, 9, 0, 0, 0, time.UTC)}
	fx.svc = &Service{Store: testStore(t), Auth: a, Authz: az, Broadcast: fx.bc, Sources: fx.src, Now: func() time.Time { return fx.clock }}
	mux := http.NewServeMux()
	fx.svc.Routes(mux)
	fx.srv = httptest.NewServer(mux)
	t.Cleanup(fx.srv.Close)
	return fx
}

var pgOnce sync.Mutex

// testStore drops and recreates the tables on Postgres: signed rows cannot be deleted.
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
	for _, table := range []string{"obslog_posts", "obslog_shifts", "obslog_entries", "obslog_reports", "obslog_report_history", "obslog_publications",
		"obslog_settings", "obslog_report_templates", "obslog_report_pictures", "obslog_boards", schema.MigrationTable()} {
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

func (fx *fixture) post() string {
	fx.t.Helper()
	return fx.must(201, "POST", "/v1/posts", adminTok, map[string]any{"volcano": "testvolcano", "display_name": "Post A", "view_azimuth_deg": 0.0,
		"lat": -7.6, "lon": 100.44, "distance_km": 8.0})["id"].(string)
}

func entryBody(post string, at time.Time, change func(b map[string]any)) map[string]any {
	b := map[string]any{
		"post_id": post, "observed_at": at.Format(time.RFC3339), "weather": "clear", "visibility": "good", "summit": "clear",
		"plume":    map[string]any{"observed": true, "colour": "white", "intensity": "thin", "height_m": 150.0, "drift": "W"},
		"activity": []any{map[string]any{"kind": "avalanche", "direction": "SW", "runout_m": 1200.0, "count": 2}},
		"sounds":   []any{"rumble"}, "incandescence": "weak",
	}
	if change != nil {
		change(b)
	}
	return b
}

// fakeSources answers like the owning services, in a zone seven hours ahead of UTC.
type fakeSources struct {
	mu       sync.Mutex
	down     bool
	calls    []string
	levelAt  time.Time
	assessed []AssessmentRef
}

func (f *fakeSources) note(s string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, s)
	if f.down {
		return fmt.Errorf("connection refused")
	}
	return nil
}

func (f *fakeSources) Volcanoes(context.Context) ([]Volcano, error) {
	return []Volcano{{ID: "testvolcano", DisplayName: "Test Volcano", Timezone: "Asia/Jakarta"}}, nil
}

func (f *fakeSources) Seismicity(_ context.Context, _ string, from, to time.Time, bin string) (*Seismicity, error) {
	if err := f.note("seismicity"); err != nil {
		return nil, err
	}
	r := &Seismicity{Types: []string{"VTA", "MP"}, Counts: map[string][]float64{}, EnergyJ: map[string][]float64{}}
	for t := from; t.Before(to); t = t.Add(time.Hour) {
		r.Bins = append(r.Bins, t)
		r.Counts["VTA"] = append(r.Counts["VTA"], 1)
		r.Counts["MP"] = append(r.Counts["MP"], 2)
	}
	return r, nil
}

func (f *fakeSources) ActivityLevels(context.Context, string) (*ActivityLevels, error) {
	if err := f.note("levels"); err != nil {
		return nil, err
	}
	l := &ActivityLevels{}
	l.History = append(l.History, struct {
		Level        string    `json:"level"`
		Previous     *string   `json:"previous"`
		At           time.Time `json:"at"`
		AssessmentID string    `json:"assessment_id"`
	}{Level: "siaga", At: f.levelAt})
	return l, nil
}

func (f *fakeSources) Assessments(context.Context, string, time.Time, time.Time) ([]AssessmentRef, error) {
	return f.assessed, f.note("assessments")
}

func (f *fakeSources) Network(context.Context) (*wire.NetworkDocument, error) {
	if err := f.note("network"); err != nil {
		return nil, err
	}
	return &wire.NetworkDocument{Sites: []wire.Site{{ID: "s1", Kind: wire.SiteStation, Code: "ST01", NetworkCode: "XX", Monitors: []string{"testvolcano"}}}}, nil
}

func (f *fakeSources) Series(_ context.Context, sid string, from, _ time.Time, _ int) ([]SeriesPoint, error) {
	if err := f.note("series " + sid); err != nil {
		return nil, err
	}
	lo, hi := 10.0, 40.0
	return []SeriesPoint{{T: from.Add(10 * time.Minute), Min: &lo, Max: &hi}}, nil
}

func (f *fakeSources) Baselines(context.Context, string, time.Time, time.Time) ([]Baseline, error) {
	return []Baseline{{ID: "A-B", A: "A", B: "B", ChangeMM: 3}, {ID: "A-C", A: "A", B: "C", ChangeMM: -9}}, f.note("baselines")
}

func (f *fakeSources) TiltStations(context.Context, string) ([]string, error) {
	return []string{"ST01"}, nil
}

func (f *fakeSources) TiltSeries(_ context.Context, _, st string, from, _ time.Time) (*TiltSeries, error) {
	a, b := 1.0, 3.5
	return &TiltSeries{Station: st, T: []time.Time{from, from.Add(24 * time.Hour)}, Radial: []*float64{&a, &b}}, nil
}

func (f *fakeSources) Rivers(context.Context) ([]River, error) {
	return []River{{ID: "r1", VolcanoID: "testvolcano", DisplayName: "River One"}, {ID: "r2", VolcanoID: "other"}}, f.note("rivers")
}

func (f *fakeSources) RainSeries(_ context.Context, _ string, from, _ time.Time) (*RainSeries, error) {
	a, b := 2.0, 5.5
	return &RainSeries{From: from, StepS: 3600, Values: []*float64{&a, nil, &b}}, nil
}

func (f *fakeSources) FlowEvents(context.Context) ([]FlowEvent, error) { return nil, nil }

func (f *fakeSources) Lahars(context.Context) ([]Lahar, error) { return nil, nil }

func (f *fakeSources) Notices(context.Context, string, time.Time, time.Time) ([]Notice, error) {
	return nil, &SourceError{403, "forbidden"}
}

func (f *fakeSources) EventTypes(context.Context) ([]EventType, error) {
	return []EventType{{"MP", "multiphase", "fase banyak"}, {"VTA", "deep volcanic", "vulkanik dalam"}, {"TT", "tectonic", "tektonik"}}, nil
}

func (f *fakeSources) EDMLines(context.Context, string, time.Time, time.Time) ([]EDMLine, error) {
	return []EDMLine{{"L1", "Base – Reflector 1"}, {"L2", "Base – Reflector 2"}}, f.note("edm")
}

func (f *fakeSources) EDMSeries(_ context.Context, _, line string, from, to time.Time) (*LineSeries, error) {
	return &LineSeries{ID: line, T: []time.Time{to.Add(-100 * time.Hour), to.Add(-50 * time.Hour)}, Metres: []float64{3839.567, 3839.54}}, f.note("edm " + line)
}

func (f *fakeSources) BaselineSeries(_ context.Context, _, id string, _, _ time.Time) (*LineSeries, error) {
	return nil, f.note("gnss " + id)
}

func (f *fakeSources) Gauges(context.Context) ([]Gauge, error) {
	return []Gauge{{ID: "g1", DisplayName: "Gauge One", RiverIDs: []string{"r1"}, Active: true}, {ID: "g2", RiverIDs: []string{"r2"}, Active: true}}, nil
}

func (f *fakeSources) GaugeRain(_ context.Context, _ string, from, _ time.Time) (*RainSeries, error) {
	v := make([]*float64, 60)
	for i := range v {
		mm := 0.0
		if i >= 12 && i < 24 {
			mm = 3.5
		}
		v[i] = &mm
	}
	return &RainSeries{From: from, StepS: 600, Values: v}, nil
}

type fakeBroadcast struct {
	mu         sync.Mutex
	approval   bool
	refuseAppr bool
	created    []map[string]any
	status     map[string]string
	approvedBy map[string]string
	sent       []string
}

func newFakeBroadcast() *fakeBroadcast {
	return &fakeBroadcast{status: map[string]string{}, approvedBy: map[string]string{}}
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
	f.status[id] = "pending_approval"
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

func (f *fakeBroadcast) Recipients(context.Context, string) ([]BroadcastRecipient, error) {
	return []BroadcastRecipient{{ContactID: "c1", Channel: "email", Status: "delivered"}, {ContactID: "c2", Channel: "email", Status: "queued"}}, nil
}
