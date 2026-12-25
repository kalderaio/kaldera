package fleet

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
	"github.com/openkaldera/kaldera/shared/release"
)

const (
	adminTok  = "admin-token-0001"
	deviceTok = "device-token-ST01"
	viewerTok = "viewer-token-0001"
	fleetTok  = "fleet-to-device-1"
	so2Tok    = "so2-operator-0001"
)

// fakeDevice is the device service: station status rows, and the desired agents the fleet service sets.
type fakeDevice struct {
	mu      sync.Mutex
	rows    map[string]*StationStatus
	desired map[string]*wire.AgentRelease
	sets    []string // station=version, in order; version empty for a clear
}

func newFakeDevice(t *testing.T, stations map[string]string) (*fakeDevice, *DeviceClient) {
	f := &fakeDevice{rows: map[string]*StationStatus{}, desired: map[string]*wire.AgentRelease{}}
	for id, platform := range stations {
		f.rows[id] = &StationStatus{StationID: id, Status: "online", AgentVersion: "0.1.0", Platform: platform,
			Components: []wire.ComponentHealth{{Name: "driver:tilt", OK: true}}}
	}
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	return f, &DeviceClient{URL: srv.URL, Token: fleetTok, HTTP: srv.Client()}
}

func (f *fakeDevice) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("Authorization") != "Bearer "+fleetTok {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if r.Method == http.MethodGet && r.URL.Path == "/v1/stations/status" {
		var rows []StationStatus
		for _, row := range f.rows {
			rows = append(rows, *row)
		}
		writeJSON(w, http.StatusOK, map[string]any{"stations": rows})
		return
	}
	if id, name, ok := strings.Cut(strings.TrimPrefix(r.URL.Path, "/v1/stations/"), "/desired-state/programs/"); ok && r.Method == http.MethodPut {
		f.setProgram(w, r, id, name)
		return
	}
	id, ok := strings.CutSuffix(strings.TrimPrefix(r.URL.Path, "/v1/stations/"), "/desired-state/agent")
	if r.Method != http.MethodPut || !ok || f.rows[id] == nil {
		http.Error(w, "not found", http.StatusNotFound)
		return
	}
	var a *wire.AgentRelease
	if err := json.NewDecoder(r.Body).Decode(&a); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	f.desired[id] = a
	v := ""
	if a != nil {
		v = a.Version
	}
	f.sets = append(f.sets, id+"="+v)
	w.WriteHeader(http.StatusOK)
}

// install plays the agents: every station given a build it does not run installs and confirms it.
func (f *fakeDevice) install(at time.Time) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for id, a := range f.desired {
		row := f.rows[id]
		if a != nil && row.AgentVersion != a.Version {
			row.AgentVersion = a.Version
			row.Update = &wire.UpdateStatus{Target: a.Version, State: "confirmed", Since: at}
		}
	}
}

func (f *fakeDevice) set(id string, change func(*StationStatus)) {
	f.mu.Lock()
	defer f.mu.Unlock()
	change(f.rows[id])
}

func (f *fakeDevice) given(id string) string {
	f.mu.Lock()
	defer f.mu.Unlock()
	if a := f.desired[id]; a != nil {
		return a.Version
	}
	return ""
}

func (f *fakeDevice) setCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.sets)
}

type fixture struct {
	t     *testing.T
	svc   *Service
	srv   *httptest.Server
	dev   *fakeDevice
	key   ed25519.PrivateKey
	clock time.Time
	dir   string
	az    *authz.Authorizer
}

func newFixture(t *testing.T, stations map[string]string) *fixture {
	t.Helper()
	dir := t.TempDir()
	priv, pub, err := release.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	key, _ := release.ParsePrivateKey(priv)
	keys, _ := release.ParsePublicKeys(pub)
	tokens := filepath.Join(dir, "tokens.json")
	os.WriteFile(tokens, []byte(`[
		{"token":"`+adminTok+`","principal":"user:operator"},
		{"token":"`+deviceTok+`","principal":"device:ST01"},
		{"token":"`+viewerTok+`","principal":"user:viewer"},
		{"token":"`+so2Tok+`","principal":"user:so2-operator"}]`), 0o600)
	a, err := auth.LoadTokens(tokens)
	if err != nil {
		t.Fatal(err)
	}
	dev, client := newFakeDevice(t, stations)
	fx := &fixture{t: t, dev: dev, key: key, dir: dir, clock: time.Date(2026, 11, 1, 8, 0, 0, 0, time.UTC)}
	tuples := []authz.Tuple{
		{User: "user:operator", Relation: "admin", Object: authz.Platform},
		{User: "device:ST01", Relation: "device", Object: "station:ST01"},
		{User: "device:*", Relation: "downloader", Object: authz.Platform},
		{User: "user:viewer", Relation: "viewer", Object: "station:ST01"},
		{User: "user:so2-operator", Relation: "operator", Object: "program:so2"},
	}
	for _, id := range []string{"ST01", "ST02", "ST03", "ST04", "ST05", "ST99"} {
		tuples = append(tuples, authz.Tuple{User: authz.Platform, Relation: "parent", Object: "station:" + id})
	}
	fx.az = authztest.New(t, tuples...)
	fx.svc = fx.service(a, client, keys)
	fx.srv = httptest.NewServer(fx.routes())
	t.Cleanup(fx.srv.Close)
	return fx
}

func (fx *fixture) service(a *auth.Store, d Device, keys []ed25519.PublicKey) *Service {
	return &Service{Store: &FileStore{Path: filepath.Join(fx.dir, "fleet.json")}, Blobs: DirBlobs{Dir: filepath.Join(fx.dir, "blobs")},
		Auth: a, Authz: fx.az, Device: d, Keys: keys, Now: func() time.Time { return fx.clock }}
}

func (fx *fixture) routes() http.Handler {
	mux := http.NewServeMux()
	fx.svc.Routes(mux)
	return mux
}

func (fx *fixture) advance(d time.Duration) { fx.clock = fx.clock.Add(d) }

func (fx *fixture) do(method, path, token string, body []byte, hdr map[string]string) (int, []byte, http.Header) {
	fx.t.Helper()
	req, _ := http.NewRequest(method, fx.srv.URL+path, bytes.NewReader(body))
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		fx.t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, b, resp.Header
}

func shaHex(b []byte) string {
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}

func (fx *fixture) upload(version, platform string, bin []byte, sig string) (int, []byte) {
	if sig == "" {
		sig = release.Sign(fx.key, release.Standard, version, platform, shaHex(bin))
	}
	code, b, _ := fx.do("POST", "/v1/releases", adminTok, bin, map[string]string{
		"X-Release-Version": version, "X-Release-Platform": platform, "X-Release-Signature": sig})
	return code, b
}

func (fx *fixture) mustUpload(version, platform string) {
	fx.t.Helper()
	if code, b := fx.upload(version, platform, []byte("agent "+version+" "+platform), ""); code != http.StatusCreated {
		fx.t.Fatalf("upload %s %s: %d %s", version, platform, code, b)
	}
}

func (fx *fixture) start(req string) *Rollout {
	fx.t.Helper()
	code, b, _ := fx.do("POST", "/v1/rollouts", adminTok, []byte(req), nil)
	if code != http.StatusCreated {
		fx.t.Fatalf("start: %d %s", code, b)
	}
	var ro Rollout
	json.Unmarshal(b, &ro)
	return &ro
}

func (fx *fixture) action(id, what string, want int) {
	fx.t.Helper()
	if code, b, _ := fx.do("POST", "/v1/rollouts/"+id+"/"+what, adminTok, nil, nil); code != want {
		fx.t.Fatalf("%s: %d %s", what, code, b)
	}
}

func (fx *fixture) tick() *Rollout {
	fx.t.Helper()
	if err := fx.svc.Tick(context.Background()); err != nil {
		fx.t.Fatal(err)
	}
	ros, err := fx.svc.Store.Rollouts(context.Background())
	if err != nil || len(ros) == 0 {
		fx.t.Fatal(err)
	}
	return ros[0]
}

func TestUploadVerifiesSignature(t *testing.T) {
	fx := newFixture(t, nil)
	bin := []byte("the agent")
	otherPriv, _, _ := release.GenerateKey()
	other, _ := release.ParsePrivateKey(otherPriv)
	cases := map[string]string{
		"untrusted key":  release.Sign(other, release.Standard, "0.2.0", "linux-arm64", shaHex(bin)),
		"other version":  release.Sign(fx.key, release.Standard, "0.2.1", "linux-arm64", shaHex(bin)),
		"other platform": release.Sign(fx.key, release.Standard, "0.2.0", "linux-armv7", shaHex(bin)),
		"other bytes":    release.Sign(fx.key, release.Standard, "0.2.0", "linux-arm64", shaHex([]byte("something else"))),
		"not base64":     "%%%",
	}
	for name, sig := range cases {
		if code, b := fx.upload("0.2.0", "linux-arm64", bin, sig); code != http.StatusUnprocessableEntity {
			t.Errorf("%s: %d %s", name, code, b)
		}
	}
	if rs, _ := fx.svc.Store.Releases(context.Background()); len(rs) != 0 {
		t.Fatalf("a refused build was stored: %+v", rs)
	}
	if code, _ := fx.upload("0.2 0", "linux-arm64", bin, ""); code != http.StatusBadRequest {
		t.Errorf("invalid version: %d", code)
	}
	code, b := fx.upload("0.2.0", "linux-arm64", bin, "")
	var rel Release
	json.Unmarshal(b, &rel)
	if code != http.StatusCreated || rel.SHA256 != shaHex(bin) || rel.Size != int64(len(bin)) || rel.URL != "/v1/releases/standard/0.2.0/linux-arm64" || rel.UploadedBy != "operator" {
		t.Fatalf("%d %s", code, b)
	}
}

func TestUploadIdempotentAndConflict(t *testing.T) {
	fx := newFixture(t, nil)
	bin := []byte("the agent")
	if code, _ := fx.upload("0.2.0", "linux-arm64", bin, ""); code != http.StatusCreated {
		t.Fatal(code)
	}
	if code, _ := fx.upload("0.2.0", "linux-arm64", bin, ""); code != http.StatusOK {
		t.Fatalf("same bytes again: %d", code)
	}
	if code, _ := fx.upload("0.2.0", "linux-arm64", []byte("another build"), ""); code != http.StatusConflict {
		t.Fatalf("different bytes: %d", code)
	}
	code, b, h := fx.do("GET", "/v1/releases/standard/0.2.0/linux-arm64", adminTok, nil, nil)
	if code != 200 || string(b) != "the agent" || h.Get("X-Content-SHA256") != shaHex(bin) {
		t.Fatalf("the first build must be kept: %d %q", code, b)
	}
	sig := release.Sign(fx.key, release.Standard, "0.2.0", "linux-arm64", shaHex(bin))
	if code, _, _ := fx.do("POST", "/v1/releases", deviceTok, bin, map[string]string{"X-Release-Version": "0.2.0",
		"X-Release-Platform": "linux-arm64", "X-Release-Signature": sig}); code != http.StatusForbidden {
		t.Fatalf("a station uploaded: %d", code)
	}
	code, b, _ = fx.do("GET", "/v1/releases", adminTok, nil, nil)
	if code != 200 || !strings.Contains(string(b), `"platform":"linux-arm64"`) {
		t.Fatalf("list: %d %s", code, b)
	}
}

func TestDownloadAuth(t *testing.T) {
	fx := newFixture(t, nil)
	fx.mustUpload("0.2.0", "linux-arm64")
	code, b, h := fx.do("GET", "/v1/releases/standard/0.2.0/linux-arm64", deviceTok, nil, nil)
	if code != 200 || string(b) != "agent 0.2.0 linux-arm64" || h.Get("X-Content-SHA256") != shaHex(b) || h.Get("Content-Length") != "23" {
		t.Fatalf("station download: %d %q %v", code, b, h)
	}
	if code, _, _ := fx.do("GET", "/v1/releases/standard/0.2.0/linux-arm64", viewerTok, nil, nil); code != http.StatusForbidden {
		t.Fatalf("viewer: %d", code)
	}
	if code, _, _ := fx.do("GET", "/v1/releases/standard/0.2.0/linux-arm64", "", nil, nil); code != http.StatusUnauthorized {
		t.Fatalf("anonymous: %d", code)
	}
	if code, _, _ := fx.do("GET", "/v1/releases/standard/0.9.0/linux-arm64", deviceTok, nil, nil); code != http.StatusNotFound {
		t.Fatalf("missing: %d", code)
	}
	if code, _, _ := fx.do("GET", "/v1/releases", deviceTok, nil, nil); code != http.StatusForbidden {
		t.Fatalf("a station listed releases: %d", code)
	}
}

func TestPlanRings(t *testing.T) {
	scope := []string{"S01", "S02", "S03", "S04", "S05", "S06", "S07", "S08", "S09", "S10"}
	rings, err := PlanRings(scope, []string{"S03", "S07"}, []int{25, 50, 100})
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	var sizes []int
	seen := map[string]bool{}
	for _, r := range rings {
		names = append(names, r.Name)
		sizes = append(sizes, len(r.Stations))
		for _, s := range r.Stations {
			if seen[s] {
				t.Fatalf("%s in two rings", s)
			}
			seen[s] = true
		}
	}
	if !reflect.DeepEqual(names, []string{"canary", "wave 1", "wave 2", "wave 3"}) || !reflect.DeepEqual(sizes, []int{2, 2, 2, 4}) || len(seen) != 10 {
		t.Fatalf("%v %v", names, sizes)
	}
	if !reflect.DeepEqual(rings[0].Stations, []string{"S03", "S07"}) {
		t.Fatalf("canary %v", rings[0].Stations)
	}
	reversed := make([]string, len(scope))
	for i, s := range scope {
		reversed[len(scope)-1-i] = s
	}
	again, _ := PlanRings(reversed, []string{"S03", "S07"}, []int{25, 50, 100})
	if !reflect.DeepEqual(rings, again) {
		t.Fatalf("not deterministic:\n%v\n%v", rings, again)
	}
	// One station after the canary: the waves that would be empty are left out.
	small, _ := PlanRings([]string{"A", "B"}, []string{"A"}, []int{25, 100})
	if len(small) != 2 || small[1].Name != "wave 1" || len(small[1].Stations) != 1 {
		t.Fatalf("%+v", small)
	}
	if _, err := PlanRings([]string{"A"}, []string{"Z"}, []int{100}); err == nil {
		t.Fatal("a canary outside the scope was accepted")
	}
	if _, err := PlanRings(nil, nil, []int{100}); err == nil {
		t.Fatal("an empty scope was accepted")
	}
}

func TestRequestDefaults(t *testing.T) {
	q := RolloutRequest{Version: "0.2.0"}
	if err := q.Normalize(); err != nil || !reflect.DeepEqual(q.Waves, []int{25, 100}) || *q.SoakMinutes != 30 || *q.TimeoutMinutes != 60 {
		t.Fatal(q, err)
	}
	for _, bad := range []RolloutRequest{{}, {Version: "1", Waves: []int{50, 25, 100}}, {Version: "1", Waves: []int{50}},
		{Version: "1", TimeoutMinutes: new(int)}} {
		if err := bad.Normalize(); err == nil {
			t.Errorf("accepted %+v", bad)
		}
	}
}

func fiveStations() map[string]string {
	return map[string]string{"ST01": "linux-arm64", "ST02": "linux-arm64", "ST03": "linux-arm64", "ST04": "linux-arm64", "ST05": "linux-arm64"}
}

func TestRolloutHappyPath(t *testing.T) {
	fx := newFixture(t, fiveStations())
	fx.mustUpload("0.2.0", "linux-arm64")
	ro := fx.start(`{"version":"0.2.0","canary":["ST01"],"waves":[50,100],"soak_minutes":30,"timeout_minutes":60}`)
	if len(ro.Rings) != 3 || ro.Rings[0].Name != "canary" || len(ro.Rings[1].Stations) != 2 || len(ro.Rings[2].Stations) != 2 {
		t.Fatalf("rings %+v", ro.Rings)
	}
	if code, _, _ := fx.do("POST", "/v1/rollouts", adminTok, []byte(`{"version":"0.2.0"}`), nil); code != http.StatusConflict {
		t.Fatalf("a second rollout started: %d", code)
	}

	ro = fx.tick()
	if fx.dev.given("ST01") != "0.2.0" || fx.dev.setCount() != 1 || ro.Rings[0].State != RingUpdating {
		t.Fatalf("canary not given alone: %v %+v", fx.dev.sets, ro.Rings[0])
	}
	fx.dev.install(fx.clock)
	ro = fx.tick()
	if ro.Rings[0].State != RingSoaking || ro.Stations[0].Passed {
		t.Fatalf("not soaking: %+v %+v", ro.Rings[0], ro.Stations[0])
	}
	fx.advance(20 * time.Minute)
	fx.dev.set("ST01", func(s *StationStatus) { s.Status = "offline" })
	ro = fx.tick()
	if ro.Rings[0].State != RingUpdating {
		t.Fatalf("an offline station kept soaking: %+v", ro.Rings[0])
	}
	fx.dev.set("ST01", func(s *StationStatus) { s.Status = "online" })
	fx.tick()
	fx.advance(20 * time.Minute) // 40 minutes since the start, but only 20 since it came back
	ro = fx.tick()
	if ro.Rings[0].State != RingSoaking || fx.dev.setCount() != 1 {
		t.Fatalf("soak did not restart: %+v", ro.Rings[0])
	}
	fx.advance(11 * time.Minute)
	ro = fx.tick()
	if ro.Rings[0].State != RingPassed || ro.Rings[1].State != RingUpdating || fx.dev.setCount() != 3 {
		t.Fatalf("canary passed, wave 1 must start: %+v %v", ro.Rings, fx.dev.sets)
	}
	for _, id := range ro.Rings[2].Stations {
		if fx.dev.given(id) != "" {
			t.Fatalf("wave 2 station %s given early", id)
		}
	}
	fx.dev.install(fx.clock)
	fx.tick()
	fx.advance(30 * time.Minute)
	ro = fx.tick()
	if ro.Rings[1].State != RingPassed || ro.Rings[2].State != RingUpdating {
		t.Fatalf("%+v", ro.Rings)
	}
	fx.dev.install(fx.clock)
	fx.tick()
	fx.advance(30 * time.Minute)
	ro = fx.tick()
	if ro.State != Completed {
		t.Fatalf("not completed: %s %+v", ro.State, ro.Rings)
	}
	for _, st := range ro.Stations {
		if !st.Passed || st.FromVersion != "0.1.0" || st.Version != "0.2.0" || st.UpdateState != "confirmed" {
			t.Fatalf("%+v", st)
		}
	}
	if fx.dev.setCount() != 5 {
		t.Fatalf("each station is given the build once: %v", fx.dev.sets)
	}
	// A completed rollout no longer blocks deleting its release.
	if code, _, _ := fx.do("DELETE", "/v1/releases/standard/0.2.0/linux-arm64", adminTok, nil, nil); code != http.StatusNoContent {
		t.Fatalf("delete: %d", code)
	}
}

func TestRolloutHaltsOnRollback(t *testing.T) {
	fx := newFixture(t, fiveStations())
	fx.mustUpload("0.2.0", "linux-arm64")
	ro := fx.start(`{"version":"0.2.0","canary":["ST01","ST02"]}`)
	fx.tick()
	fx.dev.install(fx.clock)
	fx.dev.set("ST02", func(s *StationStatus) {
		s.AgentVersion = "0.1.0"
		s.Update = &wire.UpdateStatus{Target: "0.2.0", State: "rolled_back", Detail: "health check failed", Since: fx.clock}
	})
	ro = fx.tick()
	if ro.State != Halted || ro.Rings[0].State != RingFailed || !strings.Contains(ro.HaltReason, "ST02: update rolled_back: health check failed") {
		t.Fatalf("%s %q %+v", ro.State, ro.HaltReason, ro.Rings[0])
	}
	fx.advance(time.Hour)
	fx.tick()
	if fx.dev.setCount() != 2 {
		t.Fatalf("a halted rollout gave more stations the build: %v", fx.dev.sets)
	}
	if code, _, _ := fx.do("DELETE", "/v1/releases/standard/0.2.0/linux-arm64", adminTok, nil, nil); code != http.StatusNoContent {
		t.Fatalf("a halted rollout is not running or paused: %d", code)
	}
}

func TestRolloutResumeAfterHalt(t *testing.T) {
	fx := newFixture(t, map[string]string{"ST01": "linux-arm64", "ST02": "linux-arm64"})
	fx.mustUpload("0.2.0", "linux-arm64")
	ro := fx.start(`{"version":"0.2.0","canary":["ST01"],"soak_minutes":0}`)
	fx.tick()
	fx.dev.set("ST01", func(s *StationStatus) {
		s.Update = &wire.UpdateStatus{Target: "0.2.0", State: "refused", Since: fx.clock}
	})
	if ro = fx.tick(); ro.State != Halted {
		t.Fatal(ro.State)
	}
	fx.action(ro.ID, "pause", http.StatusConflict)
	fx.action(ro.ID, "resume", http.StatusOK)
	ro = fx.tick()
	if ro.State != Running || fx.dev.setCount() != 2 || ro.Rings[0].State != RingUpdating {
		t.Fatalf("the failed station must be given the build again, and its old report ignored: %s %v %+v", ro.State, fx.dev.sets, ro.Rings[0])
	}
	if ro.Stations[0].FromVersion != "0.1.0" {
		t.Fatalf("from_version changed on retry: %+v", ro.Stations[0])
	}
	fx.dev.install(fx.clock)
	ro = fx.tick()
	if ro.Rings[0].State != RingPassed || fx.dev.given("ST02") != "0.2.0" {
		t.Fatalf("%+v", ro.Rings)
	}
	fx.action(ro.ID, "resume", http.StatusConflict)
}

func TestRolloutHaltsOnTimeout(t *testing.T) {
	fx := newFixture(t, fiveStations())
	fx.mustUpload("0.2.0", "linux-arm64")
	fx.start(`{"version":"0.2.0","canary":["ST01"],"timeout_minutes":10}`)
	fx.tick()
	fx.advance(9 * time.Minute)
	if ro := fx.tick(); ro.State != Running {
		t.Fatal(ro.State)
	}
	fx.advance(time.Minute)
	ro := fx.tick()
	if ro.State != Halted || !strings.Contains(ro.HaltReason, "did not pass within 10 minutes: ST01") {
		t.Fatalf("%s %q", ro.State, ro.HaltReason)
	}
	// Resuming restarts the ring's timeout.
	fx.action(ro.ID, "resume", http.StatusOK)
	fx.advance(5 * time.Minute)
	if ro = fx.tick(); ro.State != Running {
		t.Fatalf("timed out again at once: %s %q", ro.State, ro.HaltReason)
	}
}

func TestRolloutPauseResume(t *testing.T) {
	fx := newFixture(t, fiveStations())
	fx.mustUpload("0.2.0", "linux-arm64")
	ro := fx.start(`{"version":"0.2.0","canary":["ST01"],"waves":[100],"soak_minutes":5}`)
	fx.tick()
	fx.action(ro.ID, "pause", http.StatusOK)
	fx.action(ro.ID, "pause", http.StatusConflict)
	if code, _, _ := fx.do("DELETE", "/v1/releases/standard/0.2.0/linux-arm64", adminTok, nil, nil); code != http.StatusConflict {
		t.Fatalf("deleted a release a paused rollout uses: %d", code)
	}
	fx.dev.install(fx.clock)
	fx.tick()
	fx.advance(2 * time.Hour) // longer than the timeout: a paused ring does not time out
	ro = fx.tick()
	if ro.State != Paused || ro.Rings[0].State != RingPassed || ro.Rings[1].State != RingPending || fx.dev.setCount() != 1 {
		t.Fatalf("a paused rollout must not start a ring: %s %+v %v", ro.State, ro.Rings, fx.dev.sets)
	}
	fx.action(ro.ID, "resume", http.StatusOK)
	ro = fx.tick()
	if ro.State != Running || ro.Rings[1].State != RingUpdating || fx.dev.setCount() != 5 {
		t.Fatalf("%s %+v %v", ro.State, ro.Rings, fx.dev.sets)
	}
}

func TestRolloutAbortRestoresFromVersion(t *testing.T) {
	fx := newFixture(t, map[string]string{"ST01": "linux-arm64", "ST02": "linux-armv7", "ST03": "linux-arm64"})
	fx.mustUpload("0.1.0", "linux-arm64") // no 0.1.0 for armv7
	fx.mustUpload("0.2.0", "linux-arm64")
	fx.mustUpload("0.2.0", "linux-armv7")
	ro := fx.start(`{"version":"0.2.0","canary":["ST01","ST02"]}`)
	fx.tick()
	if fx.dev.given("ST01") != "0.2.0" || fx.dev.given("ST02") != "0.2.0" || fx.dev.given("ST03") != "" {
		t.Fatalf("%v", fx.dev.sets)
	}
	code, b, _ := fx.do("POST", "/v1/rollouts/"+ro.ID+"/abort", adminTok, nil, nil)
	json.Unmarshal(b, &ro)
	if code != 200 || ro.State != Aborted {
		t.Fatalf("%d %s", code, b)
	}
	if fx.dev.given("ST01") != "0.1.0" {
		t.Fatalf("ST01 must be set back to 0.1.0: %v", fx.dev.sets)
	}
	fx.dev.mu.Lock()
	a, set := fx.dev.desired["ST02"]
	_, touched := fx.dev.desired["ST03"]
	fx.dev.mu.Unlock()
	if !set || a != nil || touched {
		t.Fatalf("ST02 must be cleared and ST03 left alone: %v", fx.dev.sets)
	}
	fx.action(ro.ID, "abort", http.StatusConflict)
	fx.action(ro.ID, "resume", http.StatusConflict)
	n := fx.dev.setCount()
	fx.tick()
	if fx.dev.setCount() != n {
		t.Fatalf("an aborted rollout kept setting stations: %v", fx.dev.sets)
	}
	// Another rollout may start now.
	fx.start(`{"version":"0.2.0"}`)
}

func TestRolloutAbortRetriesUnreachableDevice(t *testing.T) {
	fx := newFixture(t, map[string]string{"ST01": "linux-arm64"})
	fx.mustUpload("0.1.0", "linux-arm64")
	fx.mustUpload("0.2.0", "linux-arm64")
	ro := fx.start(`{"version":"0.2.0"}`)
	fx.tick()
	real := fx.svc.Device
	fx.svc.Device = &DeviceClient{URL: "http://127.0.0.1:1", Token: fleetTok, HTTP: &http.Client{Timeout: time.Second}}
	fx.action(ro.ID, "abort", http.StatusOK)
	fx.svc.Device = real
	if fx.dev.given("ST01") != "0.2.0" {
		t.Fatal("set back through an unreachable device service")
	}
	fx.tick()
	if fx.dev.given("ST01") != "0.1.0" {
		t.Fatalf("the controller did not retry: %v", fx.dev.sets)
	}
}

func TestNoBuildForPlatform(t *testing.T) {
	fx := newFixture(t, map[string]string{"ST01": "linux-arm64", "ST02": "linux-riscv64", "ST03": ""})
	fx.mustUpload("0.2.0", "linux-arm64")
	if code, b, _ := fx.do("POST", "/v1/rollouts", adminTok, []byte(`{"version":"0.2.0"}`), nil); code != http.StatusBadRequest || !strings.Contains(string(b), "ST02") {
		t.Fatalf("%d %s", code, b)
	}
	if code, _, _ := fx.do("POST", "/v1/rollouts", adminTok, []byte(`{"version":"0.3.0"}`), nil); code != http.StatusBadRequest {
		t.Fatalf("no such release: %d", code)
	}
	// ST03 has not reported a platform yet; when it does, and there is no build for it, its ring halts.
	ro := fx.start(`{"version":"0.2.0","stations":["ST01","ST03"],"canary":["ST03"]}`)
	ro = fx.tick()
	if ro.State != Running || ro.Stations[0].Detail != "has not reported its platform" {
		t.Fatalf("%+v", ro.Stations)
	}
	fx.dev.set("ST03", func(s *StationStatus) { s.Platform = "linux-armv6" })
	ro = fx.tick()
	if ro.State != Halted || !strings.Contains(ro.HaltReason, "no build for linux-armv6") || fx.dev.setCount() != 0 {
		t.Fatalf("%s %q", ro.State, ro.HaltReason)
	}
}

func TestRolloutStateSurvivesRestart(t *testing.T) {
	fx := newFixture(t, fiveStations())
	fx.mustUpload("0.2.0", "linux-arm64")
	ro := fx.start(`{"version":"0.2.0","canary":["ST01"],"waves":[100],"soak_minutes":30}`)
	fx.tick()
	fx.dev.install(fx.clock)
	fx.tick()
	fx.advance(20 * time.Minute)
	fx.tick()

	// A new process with the same state file: the soak that started before the restart still counts.
	again := fx.service(fx.svc.Auth, fx.svc.Device, fx.svc.Keys)
	fx.svc = again
	fx.advance(10 * time.Minute)
	got := fx.tick()
	if got.ID != ro.ID || got.Rings[0].State != RingPassed || got.Rings[1].State != RingUpdating || got.Stations[0].FromVersion != "0.1.0" {
		t.Fatalf("%+v", got)
	}
	if fx.dev.setCount() != 5 {
		t.Fatalf("stations were given the build twice or not at all: %v", fx.dev.sets)
	}
	st, err := again.Store.Rollout(context.Background(), ro.ID)
	if err != nil || !st.Track.Stations["ST01"].Entered {
		t.Fatalf("track not persisted: %+v %v", st, err)
	}
}

func TestRolloutAPI(t *testing.T) {
	fx := newFixture(t, fiveStations())
	fx.mustUpload("0.2.0", "linux-arm64")
	ro := fx.start(`{"version":"0.2.0"}`)
	code, b, _ := fx.do("GET", "/v1/rollouts/"+ro.ID, adminTok, nil, nil)
	if code != 200 || strings.Contains(string(b), "track") || !strings.Contains(string(b), `"state":"running"`) {
		t.Fatalf("%d %s", code, b)
	}
	if code, _, _ := fx.do("GET", "/v1/rollouts/nope", adminTok, nil, nil); code != http.StatusNotFound {
		t.Fatal(code)
	}
	if code, _, _ := fx.do("GET", "/v1/rollouts", deviceTok, nil, nil); code != http.StatusForbidden {
		t.Fatal(code)
	}
	code, b, _ = fx.do("GET", "/v1/rollouts", adminTok, nil, nil)
	if code != 200 || !strings.Contains(string(b), ro.ID) {
		t.Fatalf("%d %s", code, b)
	}
}

func TestFlavorsAreKeptApart(t *testing.T) {
	fx := newFixture(t, fiveStations())
	fx.dev.mu.Lock()
	fx.dev.rows["ST04"].Flavor, fx.dev.rows["ST05"].Flavor = "counter", "counter"
	fx.dev.mu.Unlock()
	fx.mustUpload("0.2.0", "linux-arm64")
	bin := []byte("counter agent 0.2.0")
	sum := shaHex(bin)
	upload := func(flavor, sig string) int {
		code, _, _ := fx.do("POST", "/v1/releases", adminTok, bin, map[string]string{"X-Release-Flavor": flavor,
			"X-Release-Version": "0.2.0", "X-Release-Platform": "linux-arm64", "X-Release-Signature": sig})
		return code
	}
	if code := upload("counter", release.Sign(fx.key, release.Standard, "0.2.0", "linux-arm64", sum)); code != http.StatusUnprocessableEntity {
		t.Fatalf("a standard signature passed for another flavor: %d", code)
	}
	if code := upload("counter", release.Sign(fx.key, "counter", "0.2.0", "linux-arm64", sum)); code != http.StatusCreated {
		t.Fatalf("the same version of another flavor was refused: %d", code)
	}

	if code, b, _ := fx.do("POST", "/v1/rollouts", adminTok, []byte(`{"version":"0.2.0","stations":["ST01","ST04"]}`), nil); code != http.StatusBadRequest || !strings.Contains(string(b), "counter agent") {
		t.Fatalf("a standard rollout took a counter station: %d %s", code, b)
	}
	if code, _, _ := fx.do("POST", "/v1/rollouts", adminTok, []byte(`{"flavor":"acme","version":"0.2.0"}`), nil); code != http.StatusBadRequest {
		t.Fatalf("a rollout of a flavor with no release started: %d", code)
	}
	ro := fx.start(`{"version":"0.2.0","waves":[100],"soak_minutes":0}`)
	if len(ro.Stations) != 3 || ro.Flavor != release.Standard {
		t.Fatalf("a standard rollout covers %+v", ro.Stations)
	}
	fx.action(ro.ID, "abort", http.StatusOK)

	ro = fx.start(`{"flavor":"counter","version":"0.2.0","waves":[100],"soak_minutes":0}`)
	if len(ro.Stations) != 2 || ro.Stations[0].StationID != "ST04" {
		t.Fatalf("a counter rollout covers %+v", ro.Stations)
	}
	fx.tick()
	fx.dev.mu.Lock()
	got := fx.dev.desired["ST04"]
	fx.dev.mu.Unlock()
	if got == nil || got.Flavor != "counter" || got.SHA256 != sum || got.URL != "/v1/releases/counter/0.2.0/linux-arm64" {
		t.Fatalf("ST04 was given %+v", got)
	}
}
