package twin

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
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
)

const (
	adminTok      = "tok-admin"
	viewerTok     = "tok-viewer"
	analystTok    = "tok-analyst"
	restrictedTok = "tok-restricted"
	outsiderTok   = "tok-outsider"
	volcanoAnaTok = "tok-volcano-analyst"
)

func restricted(s wire.Site) wire.Site {
	s.Classification = wire.ClassRestricted
	return s
}

func geoSite(id, kind, name, code string, lon, lat float64, roles ...string) wire.Site {
	return wire.Site{ID: id, Kind: kind, DisplayName: name, Code: code, NetworkCode: map[bool]string{true: "XX"}[code != ""], Roles: roles,
		Placement: wire.Placement{Kind: wire.PlaceGeo, Lon: lon, Lat: lat}}
}

// demoDoc is a small network like the demo's: an office, two posts with stations behind them and one without, five
// stations, and a computer at a post acquiring ST01's tiltmeter.
func demoDoc() *wire.NetworkDocument {
	return &wire.NetworkDocument{
		Volcanoes: []wire.Volcano{{ID: "volcano1", DisplayName: "Volcano 1"}},
		Sites: []wire.Site{
			geoSite("site-office", wire.SiteOffice, "Office", "", 100.37, -7.78, wire.RoleDataCentre),
			{ID: "site-server", Kind: wire.SiteRoom, ParentID: "site-office", DisplayName: "Server room"},
			geoSite("site-pos-alpha", wire.SitePost, "Pos Pengamatan Alpha", "", 100.40, -7.52),
			geoSite("site-pos-charlie", wire.SitePost, "Pos Pengamatan Charlie", "", 100.42, -7.60),
			geoSite("site-pos-bravo", wire.SitePost, "Pos Pengamatan Bravo", "", 100.43, -7.48),
			restricted(geoSite("site-st01", wire.SiteStation, "Summit west", "ST01", 100.4368, -7.5462)),
			geoSite("site-st02", wire.SiteStation, "Summit east", "ST02", 100.4621, -7.5216),
			geoSite("site-st03", wire.SiteStation, "Southern flank", "ST03", 100.471, -7.559),
			geoSite("site-st04", wire.SiteStation, "Northern flank", "ST04", 100.429, -7.5105),
			geoSite("site-st05", wire.SiteStation, "South valley", "ST05", 100.455, -7.585),
		},
		Instruments:  []wire.Instrument{{ID: "ins-st01-tilt", SiteID: "site-st01", Kind: "tiltmeter"}},
		Assets:       []wire.Asset{{ID: "ast-pc", AssetTag: "AST-8", Kind: "edge-computer", SiteID: "site-pos-alpha"}},
		Acquisitions: []wire.Acquisition{{ID: "acq-tilt", InstrumentIDs: []string{"ins-st01-tilt"}, HostAssetID: "ast-pc", State: "managed", StationCode: "ST01"}},
		Links: []wire.Link{
			{ID: "link-st01", Kind: "radio", FromSiteID: "site-st01", ToSiteID: "site-pos-alpha"},
			{ID: "link-st04", Kind: "radio", FromSiteID: "site-st04", ToSiteID: "site-pos-alpha"},
			{ID: "link-st02", Kind: "radio", FromSiteID: "site-st02", ToSiteID: "site-pos-alpha"},
			{ID: "link-st03", Kind: "radio", FromSiteID: "site-st03", ToSiteID: "site-pos-charlie"},
			{ID: "link-st05", Kind: "radio", FromSiteID: "site-st05", ToSiteID: "site-pos-charlie"},
			{ID: "link-alpha", Kind: "radio", FromSiteID: "site-pos-alpha", ToSiteID: "site-server"},
			{ID: "link-charlie", Kind: "radio", FromSiteID: "site-pos-charlie", ToSiteID: "site-office"},
			{ID: "link-bravo", Kind: "radio", FromSiteID: "site-pos-bravo", ToSiteID: "site-office"},
		},
	}
}

func gateway(id string, online bool, stations []string, links ...GatewayLink) Gateway {
	g := Gateway{ID: id, Name: "//device.openkaldera.org/gateways/" + id, Online: online}
	for _, st := range stations {
		for _, c := range []string{"00_H_H_Z", "00_H_H_N", "00_H_H_E", "_L_O_G"} {
			g.Status.Streams = append(g.Status.Streams, struct {
				SID string `json:"sid"`
			}{"FDSN:XX_" + st + "_" + c})
		}
	}
	g.Status.Links = links
	return g
}

var allStations = []string{"ST01", "ST02", "ST03", "ST04", "ST05"}

// fakeSources stands in for every service the twin reads; each part can be changed or made to fail.
type fakeSources struct {
	mu          sync.Mutex
	doc         *wire.NetworkDocument
	gateways    []Gateway
	stations    []StationStatus
	qc          *QCReport
	soh         map[string][]SOHReading
	regChanges  []wire.ObjectEvent
	incidents   []Incident
	maintenance []Schedule
	tasks       []Task
	events      []CatalogueEvent
	down        map[string]bool
}

func newFakeSources() *fakeSources {
	f := &fakeSources{doc: demoDoc(), soh: map[string][]SOHReading{}, down: map[string]bool{}}
	f.gateways = []Gateway{
		gateway("gw-a", true, allStations, GatewayLink{LinkID: "link-alpha", Up: true, RTTMs: fptr(18), Loss: fptr(0)}, GatewayLink{LinkID: "link-st01", Up: true, RTTMs: fptr(20), Loss: fptr(0.01)}),
		gateway("gw-b", true, allStations),
	}
	var st StationStatus
	st.StationID, st.Status, st.AgentVersion, st.DesiredVersion, st.SampleIntervalMs = "ST01", "online", "0.1.0", 3, 1000
	st.Channels = []struct {
		ID string `json:"id"`
	}{{"battery-v"}, {"tilt-x"}}
	f.stations = []StationStatus{st}
	f.qc = &QCReport{}
	f.qc.Limits.BatteryWarningV, f.qc.Limits.BatteryFaultV, f.qc.Limits.MassWarningPct = 12, 11.5, 50
	return f
}

func (f *fakeSources) check(name string) error {
	if f.down[name] {
		return fmt.Errorf("%s down", name)
	}
	return nil
}

func (f *fakeSources) set(fn func(f *fakeSources)) {
	f.mu.Lock()
	defer f.mu.Unlock()
	fn(f)
}

func (f *fakeSources) Network(context.Context) (*wire.NetworkDocument, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.check("registry"); err != nil {
		return nil, err
	}
	b, _ := json.Marshal(f.doc)
	var d wire.NetworkDocument
	_ = json.Unmarshal(b, &d)
	return &d, nil
}

func (f *fakeSources) RegistryChanges(_ context.Context, since time.Time) ([]wire.ObjectEvent, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []wire.ObjectEvent
	for _, e := range f.regChanges {
		if !e.At.Before(since) {
			out = append(out, e)
		}
	}
	return out, f.check("registry")
}

func (f *fakeSources) Gateways(context.Context) ([]Gateway, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]Gateway(nil), f.gateways...), f.check("device")
}

func (f *fakeSources) Stations(context.Context) ([]StationStatus, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]StationStatus(nil), f.stations...), f.check("device")
}

func (f *fakeSources) QC(context.Context) (*QCReport, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	q := *f.qc
	return &q, f.check("qc")
}

func (f *fakeSources) SOH(_ context.Context, station string, from, to time.Time) ([]SOHReading, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []SOHReading
	for _, r := range f.soh[station] {
		if !r.At.Before(from) && !r.At.After(to) {
			out = append(out, r)
		}
	}
	return out, f.check("qc")
}

func (f *fakeSources) Incidents(context.Context) ([]Incident, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.incidents, f.check("health")
}

func (f *fakeSources) Maintenance(context.Context) ([]Schedule, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.maintenance, f.check("planner")
}

func (f *fakeSources) Tasks(context.Context) ([]Task, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.tasks, f.check("planner")
}

func (f *fakeSources) Events(context.Context, string, string, time.Time, time.Time) ([]CatalogueEvent, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.events, f.check("events")
}

type fixture struct {
	t     *testing.T
	svc   *Service
	srv   *httptest.Server
	src   *fakeSources
	clock time.Time
}

// newFixture serves the twin over the memory store (or Postgres when TEST_POSTGRES_URL is set) with the real
// authorization model and fake sources. The restricted principal reads ST01 and ST04, their places and links, and the
// main catalogue.
func newFixture(t *testing.T) *fixture {
	t.Helper()
	dir := t.TempDir()
	tokens := filepath.Join(dir, "tokens.json")
	var entries []string
	for tok, who := range map[string]string{adminTok: "admin@x.test", viewerTok: "vera@x.test", analystTok: "ana@x.test", restrictedTok: "rita@x.test", outsiderTok: "otto@x.test", volcanoAnaTok: "val@x.test"} {
		entries = append(entries, fmt.Sprintf(`{"token":%q,"principal":"user:%s"}`, tok, who))
	}
	_ = os.WriteFile(tokens, []byte("["+strings.Join(entries, ",")+"]"), 0o600)
	a, err := auth.LoadTokens(tokens)
	if err != nil {
		t.Fatal(err)
	}
	az := authztest.New(t,
		authz.Tuple{User: "user:admin@x.test", Relation: "admin", Object: authz.Platform},
		authz.Tuple{User: "user:vera@x.test", Relation: "viewer", Object: authz.Platform},
		authz.Tuple{User: "user:ana@x.test", Relation: "analyst", Object: authz.Platform},
		authz.Tuple{User: authz.Platform, Relation: "parent", Object: "volcano:volcano1"},
		authz.Tuple{User: authz.Platform, Relation: "parent", Object: "catalogue:main"},
		authz.Tuple{User: "volcano:volcano1", Relation: "parent", Object: "station:ST01"},
		authz.Tuple{User: "volcano:volcano1", Relation: "parent", Object: "station:ST04"},
		authz.Tuple{User: "station:ST01", Relation: "parent", Object: "site:site-st01"},
		authz.Tuple{User: "station:ST04", Relation: "parent", Object: "site:site-st04"},
		authz.Tuple{User: "site:site-st01", Relation: "parent", Object: "link:link-st01"},
		authz.Tuple{User: "site:site-st04", Relation: "parent", Object: "link:link-st04"},
		authz.Tuple{User: "volcano:volcano1", Relation: "parent", Object: "site:site-pos-alpha"},
		authz.Tuple{User: "user:rita@x.test", Relation: "viewer", Object: "station:ST01"},
		authz.Tuple{User: "user:rita@x.test", Relation: "viewer", Object: "station:ST04"},
		authz.Tuple{User: "user:rita@x.test", Relation: "precise_location_reader", Object: "station:ST01"},
		authz.Tuple{User: "user:rita@x.test", Relation: "viewer", Object: "catalogue:main"},
	)
	fx := &fixture{t: t, src: newFakeSources(), clock: time.Date(2026, 11, 2, 9, 0, 0, 0, time.UTC)}
	fx.svc = &Service{Store: testStore(t), Sources: fx.src, Auth: a, Authz: az, Now: func() time.Time { return fx.clock }}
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
	for _, table := range []string{"twin_current", "twin_state_changes", "twin_snapshots", "twin_hours", "twin_changes", "twin_samples", "twin_meta", "twin_forecasts", "twin_predictions", "twin_scenarios", "twin_forward_runs"} {
		_, _ = pool.Exec(ctx, "DELETE FROM "+table)
	}
	pg, err := OpenPG(ctx, u, "auto")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pg.Close)
	return pg
}

// poll advances the clock and polls.
func (fx *fixture) poll(advance time.Duration) {
	fx.t.Helper()
	fx.clock = fx.clock.Add(advance)
	if err := fx.svc.Poll(context.Background()); err != nil {
		fx.t.Fatal(err)
	}
}

func (fx *fixture) do(method, path, tok string, body any, out any) int {
	fx.t.Helper()
	var r io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		r = bytes.NewReader(b)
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
	if out != nil && len(b) > 0 {
		if err := json.Unmarshal(b, out); err != nil {
			fx.t.Fatalf("%s %s: %d %s", method, path, res.StatusCode, b)
		}
	}
	return res.StatusCode
}

func (fx *fixture) must(want int, method, path, tok string, body any, out any) {
	fx.t.Helper()
	var raw json.RawMessage
	got := fx.do(method, path, tok, body, &raw)
	if got != want {
		fx.t.Fatalf("%s %s: got %d, want %d: %s", method, path, got, want, raw)
	}
	if out != nil {
		if err := json.Unmarshal(raw, out); err != nil {
			fx.t.Fatal(err)
		}
	}
}

func (fx *fixture) refused(want int, msg, method, path, tok string, body any) {
	fx.t.Helper()
	var out map[string]string
	got := fx.do(method, path, tok, body, &out)
	if got != want || !strings.Contains(out["error"], msg) {
		fx.t.Fatalf("%s %s: got %d %q, want %d %q", method, path, got, out["error"], want, msg)
	}
}

func iso(t time.Time) string { return t.UTC().Format(time.RFC3339) }
