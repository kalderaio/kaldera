package fleet

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/shared/release"
)

// setProgram is the device service's PUT .../desired-state/programs/{name}; f.mu is held.
func (f *fakeDevice) setProgram(w http.ResponseWriter, r *http.Request, id, name string) {
	row := f.rows[id]
	if row == nil {
		http.Error(w, "unknown station", http.StatusNotFound)
		return
	}
	var spec *wire.ProgramSpec
	if err := json.NewDecoder(r.Body).Decode(&spec); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	var out []wire.ProgramSpec
	replaced := false
	for _, p := range row.DesiredPrograms {
		if p.Name != name {
			out = append(out, p)
		} else if spec != nil {
			out, replaced = append(out, *spec), true
		}
	}
	if spec != nil && !replaced {
		out = append(out, *spec)
	}
	row.DesiredPrograms = out
	v := ""
	if spec != nil {
		v = spec.Release.Version
	}
	f.sets = append(f.sets, id+":"+name+"="+v)
	w.WriteHeader(http.StatusOK)
}

// runPrograms plays the agents' supervisors: every desired program not running its release installs, confirms
// and runs it.
func (f *fakeDevice) runPrograms(at time.Time) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, row := range f.rows {
		var ps []wire.ProgramStatus
		for _, d := range row.DesiredPrograms {
			cur := wire.ProgramStatus{Name: d.Name, Version: d.Release.Version, Target: d.Release.Version, Run: "running", Update: "confirmed", Since: at}
			for _, p := range row.Programs {
				if p.Name == d.Name && p.Version == d.Release.Version && p.Target == d.Release.Version {
					cur = p
				}
			}
			ps = append(ps, cur)
		}
		row.Programs = ps
	}
}

func (f *fakeDevice) program(id, name string) (wire.ProgramSpec, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return desiredProgram(*f.rows[id], name)
}

func (f *fakeDevice) programStatus(id, name string, change func(*wire.ProgramStatus)) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for i := range f.rows[id].Programs {
		if f.rows[id].Programs[i].Name == name {
			change(&f.rows[id].Programs[i])
		}
	}
}

func (fx *fixture) bundle(m release.Manifest) []byte {
	fx.t.Helper()
	dir := fx.t.TempDir()
	os.WriteFile(filepath.Join(dir, "main.py"), []byte("print('hello')\n"), 0o644)
	b, err := release.Pack(dir, m)
	if err != nil {
		fx.t.Fatal(err)
	}
	return b
}

func (fx *fixture) uploadProgram(name, version, platform string, bundle []byte, sig string) (int, []byte) {
	if sig == "" {
		sig = release.SignProgram(fx.key, name, version, platform, shaHex(bundle))
	}
	code, b, _ := fx.do("POST", "/v1/programs/"+name+"/releases", adminTok, bundle, map[string]string{
		"X-Release-Version": version, "X-Release-Platform": platform, "X-Release-Signature": sig, "Content-Type": "application/gzip"})
	return code, b
}

func (fx *fixture) mustUploadProgram(name, version, platform string) {
	fx.t.Helper()
	b := fx.bundle(release.Manifest{Name: name, Version: version, Command: []string{"python3", "-I", "main.py", platform}})
	if code, body := fx.uploadProgram(name, version, platform, b, ""); code != http.StatusCreated {
		fx.t.Fatalf("upload %s %s %s: %d %s", name, version, platform, code, body)
	}
}

func (fx *fixture) assign(station, name, body string, want int) []byte {
	fx.t.Helper()
	code, b, _ := fx.do("PUT", "/v1/stations/"+station+"/programs/"+name, adminTok, []byte(body), nil)
	if code != want {
		fx.t.Fatalf("assign %s %s %s: %d %s", station, name, body, code, b)
	}
	return b
}

// rawBundle makes a .tar.gz with the given entries, which Pack would never write.
func rawBundle(t *testing.T, entries ...tar.Header) []byte {
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	m, _ := json.Marshal(release.Manifest{Name: "so2", Version: "1.0.0", Command: []string{"./run"}})
	tw.WriteHeader(&tar.Header{Name: release.ManifestFile, Mode: 0o644, Size: int64(len(m)), Typeflag: tar.TypeReg})
	tw.Write(m)
	for _, h := range entries {
		if err := tw.WriteHeader(&h); err != nil {
			t.Fatal(err)
		}
		if h.Size > 0 {
			tw.Write(bytes.Repeat([]byte("x"), int(h.Size)))
		}
	}
	tw.Close()
	gz.Close()
	return buf.Bytes()
}

func TestProgramUpload(t *testing.T) {
	fx := newFixture(t, nil)
	good := fx.bundle(release.Manifest{Name: "so2", Version: "1.0.0", Command: []string{"python3", "-I", "main.py"}})
	otherPriv, _, _ := release.GenerateKey()
	other, _ := release.ParsePrivateKey(otherPriv)
	for name, sig := range map[string]string{
		"untrusted key":   release.SignProgram(other, "so2", "1.0.0", "any", shaHex(good)),
		"agent signature": release.Sign(fx.key, release.Standard, "1.0.0", "any", shaHex(good)),
		"other program":   release.SignProgram(fx.key, "co2", "1.0.0", "any", shaHex(good)),
		"other platform":  release.SignProgram(fx.key, "so2", "1.0.0", "linux-arm64", shaHex(good)),
	} {
		if code, b := fx.uploadProgram("so2", "1.0.0", "any", good, sig); code != http.StatusUnprocessableEntity {
			t.Errorf("%s: %d %s", name, code, b)
		}
	}
	bad := map[string][]byte{
		"manifest names another program": fx.bundle(release.Manifest{Name: "co2", Version: "1.0.0", Command: []string{"x"}}),
		"manifest names another version": fx.bundle(release.Manifest{Name: "so2", Version: "1.0.1", Command: []string{"x"}}),
		"escaping path":                  rawBundle(t, tar.Header{Name: "../evil", Mode: 0o644, Size: 1, Typeflag: tar.TypeReg}),
		"absolute path":                  rawBundle(t, tar.Header{Name: "/etc/evil", Mode: 0o644, Size: 1, Typeflag: tar.TypeReg}),
		"symlink":                        rawBundle(t, tar.Header{Name: "link", Linkname: "/etc/passwd", Typeflag: tar.TypeSymlink}),
		"not a bundle":                   []byte("plain bytes"),
	}
	for name, b := range bad {
		if code, body := fx.uploadProgram("so2", "1.0.0", "any", b, ""); code != http.StatusBadRequest {
			t.Errorf("%s: %d %s", name, code, body)
		}
	}
	if code, _ := fx.uploadProgram("agent", "1.0.0", "any", good, ""); code != http.StatusBadRequest {
		t.Errorf("program named agent: %d", code)
	}
	if code, _ := fx.uploadProgram("so2", "1.0.0", "", good, ""); code != http.StatusBadRequest {
		t.Errorf("no platform: %d", code)
	}
	if rs, _ := fx.svc.Store.ProgramReleases(t.Context()); len(rs) != 0 {
		t.Fatalf("a refused bundle was stored: %+v", rs)
	}

	code, b := fx.uploadProgram("so2", "1.0.0", "any", good, "")
	var rel ProgramRelease
	json.Unmarshal(b, &rel)
	if code != http.StatusCreated || rel.SHA256 != shaHex(good) || rel.URL != "/v1/programs/so2/releases/1.0.0/any" ||
		!reflect.DeepEqual(rel.Command, []string{"python3", "-I", "main.py"}) || rel.UploadedBy != "operator" {
		t.Fatalf("%d %s", code, b)
	}
	if code, _ := fx.uploadProgram("so2", "1.0.0", "any", good, ""); code != http.StatusOK {
		t.Fatalf("same bytes again: %d", code)
	}
	again := fx.bundle(release.Manifest{Name: "so2", Version: "1.0.0", Command: []string{"python3", "main.py"}})
	if code, _ := fx.uploadProgram("so2", "1.0.0", "any", again, ""); code != http.StatusConflict {
		t.Fatalf("different bytes: %d", code)
	}
	code, body, h := fx.do("GET", "/v1/programs/so2/releases/1.0.0/any", deviceTok, nil, nil)
	if code != 200 || !bytes.Equal(body, good) || h.Get("X-Content-SHA256") != shaHex(good) || h.Get("Content-Type") != "application/gzip" {
		t.Fatalf("station download: %d %v", code, h)
	}
	if code, _, _ := fx.do("GET", "/v1/programs/so2/releases/1.0.0/any", adminTok, nil, nil); code != 200 {
		t.Fatalf("admin download: %d", code)
	}
	if code, _, _ := fx.do("GET", "/v1/programs/so2/releases/1.0.0/any", viewerTok, nil, nil); code != http.StatusForbidden {
		t.Fatalf("viewer: %d", code)
	}
	if code, _, _ := fx.do("GET", "/v1/programs/so2/releases/1.0.0/any", "", nil, nil); code != http.StatusUnauthorized {
		t.Fatalf("anonymous: %d", code)
	}
	if code, _, _ := fx.do("GET", "/v1/programs/so2/releases/9.0.0/any", deviceTok, nil, nil); code != http.StatusNotFound {
		t.Fatalf("missing: %d", code)
	}
	if code, _, _ := fx.do("POST", "/v1/programs/so2/releases", deviceTok, good, map[string]string{"X-Release-Version": "1.0.0",
		"X-Release-Platform": "any", "X-Release-Signature": release.SignProgram(fx.key, "so2", "1.0.0", "any", shaHex(good))}); code != http.StatusForbidden {
		t.Fatalf("a station uploaded: %d", code)
	}
	// An agent build and a program release are kept apart.
	if rs, _ := fx.svc.Store.Releases(t.Context()); len(rs) != 0 {
		t.Fatalf("%+v", rs)
	}
}

func TestAssignResolvesPlatform(t *testing.T) {
	fx := newFixture(t, map[string]string{"ST01": "linux-arm64", "ST02": "linux-armv7", "ST03": ""})
	fx.mustUploadProgram("so2", "1.0.0", "linux-arm64")
	fx.mustUploadProgram("so2", "1.0.0", "any")
	fx.mustUploadProgram("co2", "1.0.0", "linux-arm64")

	fx.assign("ST01", "so2", `{"version":"1.0.0","config":{"port":"502","HOST_1":"10.0.0.5"}}`, http.StatusOK)
	fx.assign("ST02", "so2", `{"version":"1.0.0"}`, http.StatusOK)
	fx.assign("ST03", "so2", `{"version":"1.0.0"}`, http.StatusOK)
	for id, want := range map[string]string{"ST01": "linux-arm64", "ST02": "any", "ST03": "any"} {
		spec, ok := fx.dev.program(id, "so2")
		if !ok || spec.Release.Platform != want || spec.Release.Version != "1.0.0" || spec.Release.URL != "/v1/programs/so2/releases/1.0.0/"+want {
			t.Fatalf("%s: %+v", id, spec)
		}
	}
	if spec, _ := fx.dev.program("ST01", "so2"); !reflect.DeepEqual(spec.Config, map[string]string{"PORT": "502", "HOST_1": "10.0.0.5"}) {
		t.Fatalf("config keys are upper-cased: %v", spec.Config)
	}
	fx.assign("ST02", "co2", `{"version":"1.0.0"}`, http.StatusBadRequest) // armv7, and no release for any platform
	fx.assign("ST03", "co2", `{"version":"1.0.0"}`, http.StatusBadRequest) // no platform reported
	fx.assign("ST01", "co2", `{"version":"2.0.0"}`, http.StatusBadRequest)
	fx.assign("ST01", "nope", `{"version":"1.0.0"}`, http.StatusBadRequest)
	fx.assign("ST99", "so2", `{"version":"1.0.0"}`, http.StatusNotFound)

	many := map[string]string{}
	for i := range 51 {
		many["K"+strings.Repeat("X", i%3)+string(rune('A'+i%26))+string(rune('A'+i/26))] = "v"
	}
	manyJSON, _ := json.Marshal(map[string]any{"version": "1.0.0", "config": many})
	for name, body := range map[string]string{
		"bad key":      `{"version":"1.0.0","config":{"A-B":"x"}}`,
		"empty key":    `{"version":"1.0.0","config":{"":"x"}}`,
		"long key":     `{"version":"1.0.0","config":{"` + strings.Repeat("K", 65) + `":"x"}}`,
		"long value":   `{"version":"1.0.0","config":{"K":"` + strings.Repeat("x", 4097) + `"}}`,
		"case clash":   `{"version":"1.0.0","config":{"k":"1","K":"2"}}`,
		"too many":     string(manyJSON),
		"no version":   `{}`,
		"invalid json": `{`,
	} {
		code, b, _ := fx.do("PUT", "/v1/stations/ST01/programs/so2", adminTok, []byte(body), nil)
		if code != http.StatusBadRequest {
			t.Errorf("%s: %d %s", name, code, b)
		}
	}
	if spec, _ := fx.dev.program("ST01", "so2"); spec.Config["PORT"] != "502" {
		t.Fatal("a refused assignment changed the desired state")
	}
	if code, _, _ := fx.do("PUT", "/v1/stations/ST01/programs/so2", deviceTok, []byte(`{"version":"1.0.0"}`), nil); code != http.StatusForbidden {
		t.Fatalf("a station assigned itself a program: %d", code)
	}

	code, b, _ := fx.do("GET", "/v1/programs", adminTok, nil, nil)
	var out struct{ Programs []Program }
	json.Unmarshal(b, &out)
	if code != 200 || len(out.Programs) != 2 || out.Programs[1].ID != "so2" || len(out.Programs[1].Releases) != 2 ||
		!reflect.DeepEqual(out.Programs[1].Stations, []string{"ST01", "ST02", "ST03"}) || len(out.Programs[0].Stations) != 0 {
		t.Fatalf("%d %s", code, b)
	}

	if code, b, _ := fx.do("DELETE", "/v1/programs/so2/releases/1.0.0/any", adminTok, nil, nil); code != http.StatusConflict || !strings.Contains(string(b), "ST0") {
		t.Fatalf("deleted a release stations run: %d %s", code, b)
	}
	for _, id := range []string{"ST02", "ST03"} {
		if code, _, _ := fx.do("DELETE", "/v1/stations/"+id+"/programs/so2", adminTok, nil, nil); code != http.StatusNoContent {
			t.Fatal(code)
		}
		if _, ok := fx.dev.program(id, "so2"); ok {
			t.Fatalf("%s still runs so2", id)
		}
	}
	if code, _, _ := fx.do("DELETE", "/v1/stations/ST99/programs/so2", adminTok, nil, nil); code != http.StatusNotFound {
		t.Fatalf("unassign on an unknown station: %d", code)
	}
	if code, _, _ := fx.do("DELETE", "/v1/programs/so2/releases/1.0.0/any", adminTok, nil, nil); code != http.StatusNoContent {
		t.Fatalf("delete: %d", code)
	}
	if code, _, _ := fx.do("GET", "/v1/programs/so2/releases/1.0.0/any", adminTok, nil, nil); code != http.StatusNotFound {
		t.Fatalf("deleted release served: %d", code)
	}
}

func (fx *fixture) programFixture() {
	fx.mustUploadProgram("so2", "1.0.0", "any")
	fx.mustUploadProgram("so2", "1.1.0", "any")
	for _, id := range []string{"ST01", "ST02", "ST03", "ST04"} {
		fx.assign(id, "so2", `{"version":"1.0.0","config":{"PORT":"50`+id[3:]+`"}}`, http.StatusOK)
	}
	fx.dev.runPrograms(fx.clock)
	fx.dev.mu.Lock()
	fx.dev.sets = nil
	fx.dev.mu.Unlock()
}

func TestProgramRollout(t *testing.T) {
	fx := newFixture(t, fiveStations())
	fx.programFixture()
	fx.mustUpload("0.2.0", "linux-arm64")
	if code, b, _ := fx.do("POST", "/v1/rollouts", adminTok, []byte(`{"program":"so2","version":"2.0.0"}`), nil); code != http.StatusBadRequest {
		t.Fatalf("no such release: %d %s", code, b)
	}
	// ST05 is not assigned so2: it is left out, even when named.
	ro := fx.start(`{"program":"so2","version":"1.1.0","stations":["ST01","ST02","ST03","ST04","ST05"],"canary":["ST01"],"waves":[100],"soak_minutes":30}`)
	if ro.Program != "so2" || len(ro.Stations) != 4 || len(ro.Rings) != 2 || ro.Stations[0].Version != "1.0.0" {
		t.Fatalf("%+v", ro)
	}
	if code, _, _ := fx.do("POST", "/v1/rollouts", adminTok, []byte(`{"version":"0.2.0"}`), nil); code != http.StatusConflict {
		t.Fatalf("an agent rollout started beside a program rollout: %d", code)
	}
	if code, _, _ := fx.do("DELETE", "/v1/programs/so2/releases/1.1.0/any", adminTok, nil, nil); code != http.StatusConflict {
		t.Fatalf("deleted the release a rollout gives: %d", code)
	}

	ro = fx.tick()
	spec, _ := fx.dev.program("ST01", "so2")
	if spec.Release.Version != "1.1.0" || spec.Config["PORT"] != "501" || fx.dev.setCount() != 1 || ro.Rings[0].State != RingUpdating {
		t.Fatalf("canary must get 1.1.0 with its config: %+v %v", spec, fx.dev.sets)
	}
	if ro.Stations[0].FromVersion != "1.0.0" {
		t.Fatalf("%+v", ro.Stations[0])
	}
	fx.dev.mu.Lock()
	agents := len(fx.dev.desired)
	fx.dev.mu.Unlock()
	if agents != 0 {
		t.Fatal("a program rollout set a desired agent")
	}
	// Installed and confirmed, but not running yet: no soak.
	fx.dev.runPrograms(fx.clock)
	fx.dev.programStatus("ST01", "so2", func(p *wire.ProgramStatus) { p.Run = "backoff" })
	if ro = fx.tick(); ro.Rings[0].State != RingUpdating || ro.Stations[0].Detail != "program backoff" {
		t.Fatalf("%+v %+v", ro.Rings[0], ro.Stations[0])
	}
	// Confirmed long ago, the update state is empty: that passes too.
	fx.dev.programStatus("ST01", "so2", func(p *wire.ProgramStatus) { p.Run, p.Update = "running", "" })
	if ro = fx.tick(); ro.Rings[0].State != RingSoaking {
		t.Fatalf("%+v %+v", ro.Rings[0], ro.Stations[0])
	}
	fx.advance(30 * time.Minute)
	ro = fx.tick()
	if ro.Rings[0].State != RingPassed || ro.Rings[1].State != RingUpdating || fx.dev.setCount() != 4 {
		t.Fatalf("canary passed, the wave must start: %+v %v", ro.Rings, fx.dev.sets)
	}
	fx.dev.runPrograms(fx.clock)
	fx.tick()
	fx.advance(29 * time.Minute)
	if ro = fx.tick(); ro.State != Running {
		t.Fatalf("passed before the soak: %s", ro.State)
	}
	fx.advance(time.Minute)
	if ro = fx.tick(); ro.State != Completed {
		t.Fatalf("not completed: %s %+v", ro.State, ro.Stations)
	}
	for _, st := range ro.Stations {
		spec, _ := fx.dev.program(st.StationID, "so2")
		if !st.Passed || st.FromVersion != "1.0.0" || st.Version != "1.1.0" || spec.Config["PORT"] != "50"+st.StationID[3:] {
			t.Fatalf("%+v %+v", st, spec)
		}
	}
	if _, ok := fx.dev.program("ST05", "so2"); ok {
		t.Fatal("ST05 was given the program")
	}
	// The old release is no longer named by any station or unfinished rollout.
	if code, b, _ := fx.do("DELETE", "/v1/programs/so2/releases/1.0.0/any", adminTok, nil, nil); code != http.StatusNoContent {
		t.Fatalf("delete: %d %s", code, b)
	}
}

func TestProgramRolloutHaltsAndAbortRestores(t *testing.T) {
	fx := newFixture(t, fiveStations())
	fx.programFixture()
	// The default scope is the stations so2 is assigned to.
	ro := fx.start(`{"program":"so2","version":"1.1.0","canary":["ST01","ST02"],"soak_minutes":5}`)
	var ids []string
	for _, st := range ro.Stations {
		ids = append(ids, st.StationID)
	}
	sort.Strings(ids)
	if !reflect.DeepEqual(ids, []string{"ST01", "ST02", "ST03", "ST04"}) {
		t.Fatalf("scope %v", ids)
	}
	fx.tick()
	fx.dev.runPrograms(fx.clock)
	fx.dev.programStatus("ST02", "so2", func(p *wire.ProgramStatus) {
		p.Version, p.Run, p.Update, p.Detail = "1.0.0", "running", "rolled_back", "exited during trial"
	})
	ro = fx.tick()
	if ro.State != Halted || !strings.Contains(ro.HaltReason, "ST02: update rolled_back: exited during trial") {
		t.Fatalf("%s %q", ro.State, ro.HaltReason)
	}
	fx.advance(time.Hour)
	fx.tick()
	if fx.dev.setCount() != 2 {
		t.Fatalf("a halted rollout gave more stations the release: %v", fx.dev.sets)
	}
	if code, _, _ := fx.do("DELETE", "/v1/programs/so2/releases/1.0.0/any", adminTok, nil, nil); code != http.StatusConflict {
		t.Fatalf("deleted the release an abort would set back to: %d", code)
	}
	// An operator changed ST01's config meanwhile; abort keeps it.
	fx.dev.mu.Lock()
	for i, p := range fx.dev.rows["ST01"].DesiredPrograms {
		if p.Name == "so2" {
			fx.dev.rows["ST01"].DesiredPrograms[i].Config = map[string]string{"PORT": "9999"}
		}
	}
	fx.dev.mu.Unlock()

	fx.action(ro.ID, "abort", http.StatusOK)
	for _, id := range []string{"ST01", "ST02"} {
		spec, _ := fx.dev.program(id, "so2")
		if spec.Release.Version != "1.0.0" {
			t.Fatalf("%s not set back: %+v %v", id, spec, fx.dev.sets)
		}
	}
	if spec, _ := fx.dev.program("ST01", "so2"); spec.Config["PORT"] != "9999" {
		t.Fatalf("abort lost the config: %v", spec.Config)
	}
	if spec, _ := fx.dev.program("ST02", "so2"); spec.Config["PORT"] != "502" {
		t.Fatalf("abort lost the config: %v", spec.Config)
	}
	if spec, _ := fx.dev.program("ST03", "so2"); spec.Release.Version != "1.0.0" || fx.dev.setCount() != 4 {
		t.Fatalf("stations the rollout never reached are left alone: %v", fx.dev.sets)
	}
	n := fx.dev.setCount()
	fx.tick()
	if fx.dev.setCount() != n {
		t.Fatalf("an aborted rollout kept setting stations: %v", fx.dev.sets)
	}
	// Nothing names 1.1.0 any more.
	if code, b, _ := fx.do("DELETE", "/v1/programs/so2/releases/1.1.0/any", adminTok, nil, nil); code != http.StatusNoContent {
		t.Fatalf("%d %s", code, b)
	}
}

func TestProgramRolloutAbortRetries(t *testing.T) {
	fx := newFixture(t, map[string]string{"ST01": "linux-arm64"})
	fx.mustUploadProgram("so2", "1.0.0", "any")
	fx.mustUploadProgram("so2", "1.1.0", "linux-arm64")
	fx.assign("ST01", "so2", `{"version":"1.0.0"}`, http.StatusOK)
	ro := fx.start(`{"program":"so2","version":"1.1.0"}`)
	fx.tick()
	if spec, _ := fx.dev.program("ST01", "so2"); spec.Release.Platform != "linux-arm64" {
		t.Fatalf("the platform's own release is preferred: %+v", spec.Release)
	}
	real := fx.svc.Device
	fx.svc.Device = &DeviceClient{URL: "http://127.0.0.1:1", Token: fleetTok, HTTP: &http.Client{Timeout: time.Second}}
	fx.action(ro.ID, "abort", http.StatusOK)
	fx.svc.Device = real
	if spec, _ := fx.dev.program("ST01", "so2"); spec.Release.Version != "1.1.0" {
		t.Fatal("set back through an unreachable device service")
	}
	fx.tick()
	if spec, _ := fx.dev.program("ST01", "so2"); spec.Release.Version != "1.0.0" || spec.Release.Platform != "any" {
		t.Fatalf("the controller did not retry: %+v", spec.Release)
	}
}
