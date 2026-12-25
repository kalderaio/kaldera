package programs

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/shared/release"
)

const testPlatform = "testos-testarch"

// Scripts the bundles run. Each writes its pid, so tests can check the process is gone.
const (
	forever = `echo $$ > pid; env > env.txt; echo "hello from $KALDERA_PROGRAM_VERSION"; exec sleep 1000`
	crash   = `echo "bye"; exit 3`
)

type fleet struct {
	t        *testing.T
	srv      *httptest.Server
	mu       sync.Mutex
	files    map[string][]byte
	noHeader map[string]bool
	hits     map[string]int
}

func newFleet(t *testing.T) *fleet {
	f := &fleet{t: t, files: map[string][]byte{}, noHeader: map[string]bool{}, hits: map[string]int{}}
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer station-token" {
			http.Error(w, "no token", http.StatusUnauthorized)
			return
		}
		f.mu.Lock()
		b, ok := f.files[r.URL.Path]
		f.hits[r.URL.Path]++
		noHeader := f.noHeader[r.URL.Path]
		f.mu.Unlock()
		if !ok {
			http.NotFound(w, r)
			return
		}
		if !noHeader {
			sum := sha256.Sum256(b)
			w.Header().Set("X-Content-SHA256", hex.EncodeToString(sum[:]))
		}
		w.Write(b)
	}))
	t.Cleanup(f.srv.Close)
	return f
}

func (f *fleet) serve(path string, b []byte) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.files[path] = b
}

func (f *fleet) hitCount(path string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.hits[path]
}

type keys struct {
	priv ed25519.PrivateKey
	pub  []ed25519.PublicKey
}

func newKeys(t *testing.T) keys {
	privText, pubText, err := release.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	priv, _ := release.ParsePrivateKey(privText)
	pub, _ := release.ParsePublicKeys(pubText)
	return keys{priv, pub}
}

func bundle(t *testing.T, name, version, script string) []byte {
	t.Helper()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "run.sh"), []byte(script+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	b, err := release.Pack(dir, release.Manifest{Name: name, Version: version, Command: []string{"sh", "run.sh"}})
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func shaOf(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

// publish serves b and returns a release for it signed with k.
func publish(f *fleet, k keys, name, version, platform string, b []byte) *wire.ProgramRelease {
	url := "/v1/programs/" + name + "/" + version + "/" + platform
	f.serve(url, b)
	sha := shaOf(b)
	return &wire.ProgramRelease{Name: name, Version: version, Platform: platform, SHA256: sha, Size: int64(len(b)),
		Signature: release.SignProgram(k.priv, name, version, platform, sha), URL: url}
}

func options(dir string, f *fleet, k keys) Options {
	return Options{DataDir: dir, FleetURL: f.srv.URL, Token: "station-token", Keys: k.pub, Platform: testPlatform,
		Station: "ST01", Socket: filepath.Join(dir, "agent.sock"), ConfirmAfter: 400 * time.Millisecond,
		BackoffMin: 20 * time.Millisecond, BackoffMax: 200 * time.Millisecond, StopTimeout: 2 * time.Second}
}

func start(t *testing.T, opt Options) *Supervisor {
	t.Helper()
	s, err := New(opt)
	if err != nil {
		t.Fatal(err)
	}
	s.Start()
	t.Cleanup(s.Close)
	return s
}

func statusOf(s *Supervisor, name string) wire.ProgramStatus {
	for _, ps := range s.Status() {
		if ps.Name == name {
			return ps
		}
	}
	return wire.ProgramStatus{}
}

func waitFor(t *testing.T, what string, s *Supervisor, name string, cond func(wire.ProgramStatus) bool) wire.ProgramStatus {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for {
		ps := statusOf(s, name)
		if cond(ps) {
			return ps
		}
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s; status %+v", what, ps)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func spec(rel *wire.ProgramRelease, config map[string]string) []wire.ProgramSpec {
	return []wire.ProgramSpec{{Name: rel.Name, Release: rel, Config: config}}
}

func readPid(t *testing.T, path string) int {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		b, err := os.ReadFile(path)
		if err == nil {
			if pid, err := strconv.Atoi(strings.TrimSpace(string(b))); err == nil {
				return pid
			}
		}
		if time.Now().After(deadline) {
			t.Fatalf("no pid in %s", path)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func waitGone(t *testing.T, pid int) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for syscall.Kill(pid, 0) == nil {
		if time.Now().After(deadline) {
			t.Fatalf("process %d still runs", pid)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func readState(t *testing.T, dir string) *state {
	t.Helper()
	var st state
	b, err := os.ReadFile(filepath.Join(dir, "programs", stateName))
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(b, &st); err != nil {
		t.Fatal(err)
	}
	return &st
}

// escaping is a bundle whose manifest is fine but which also holds a path outside its directory.
func escaping(t *testing.T, name, version string) []byte {
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	mb, _ := json.Marshal(release.Manifest{Name: name, Version: version, Command: []string{"sh", "run.sh"}})
	for _, e := range []struct {
		name string
		body []byte
	}{{release.ManifestFile, mb}, {"../../evil", []byte("x")}} {
		if err := tw.WriteHeader(&tar.Header{Name: e.name, Mode: 0o644, Size: int64(len(e.body)), Typeflag: tar.TypeReg}); err != nil {
			t.Fatal(err)
		}
		tw.Write(e.body)
	}
	tw.Close()
	gz.Close()
	return buf.Bytes()
}

func TestInstallRefusals(t *testing.T) {
	k := newKeys(t)
	other := newKeys(t)
	cases := map[string]func(f *fleet) *wire.ProgramRelease{
		"wrong key": func(f *fleet) *wire.ProgramRelease {
			return publish(f, other, "probe", "1.0.0", "any", bundle(t, "probe", "1.0.0", forever))
		},
		"agent signature": func(f *fleet) *wire.ProgramRelease {
			rel := publish(f, k, "probe", "1.0.0", "any", bundle(t, "probe", "1.0.0", forever))
			rel.Signature = release.Sign(k.priv, release.Standard, rel.Version, rel.Platform, rel.SHA256)
			return rel
		},
		"wrong platform": func(f *fleet) *wire.ProgramRelease {
			return publish(f, k, "probe", "1.0.0", "linux-mips", bundle(t, "probe", "1.0.0", forever))
		},
		"hash mismatch": func(f *fleet) *wire.ProgramRelease {
			b := bundle(t, "probe", "1.0.0", forever)
			rel := publish(f, k, "probe", "1.0.0", "any", b)
			bad := bytes.Clone(b)
			bad[len(bad)/2] ^= 0xff
			f.serve(rel.URL, bad)
			f.noHeader[rel.URL] = true
			return rel
		},
		"served hash header": func(f *fleet) *wire.ProgramRelease {
			b := bundle(t, "probe", "1.0.0", forever)
			rel := publish(f, k, "probe", "1.0.0", "any", b)
			bad := bytes.Clone(b)
			bad[len(bad)/2] ^= 0xff
			f.serve(rel.URL, bad)
			return rel
		},
		"manifest name": func(f *fleet) *wire.ProgramRelease {
			return publish(f, k, "probe", "1.0.0", "any", bundle(t, "other", "1.0.0", forever))
		},
		"manifest version": func(f *fleet) *wire.ProgramRelease {
			return publish(f, k, "probe", "1.0.0", "any", bundle(t, "probe", "0.9.0", forever))
		},
		"escaping path": func(f *fleet) *wire.ProgramRelease {
			return publish(f, k, "probe", "1.0.0", "any", escaping(t, "probe", "1.0.0"))
		},
		"url not a path": func(f *fleet) *wire.ProgramRelease {
			rel := publish(f, k, "probe", "1.0.0", "any", bundle(t, "probe", "1.0.0", forever))
			rel.URL = "https://elsewhere.example/probe"
			return rel
		},
		"oversized": func(f *fleet) *wire.ProgramRelease {
			rel := publish(f, k, "probe", "1.0.0", "any", bundle(t, "probe", "1.0.0", forever))
			rel.Size = 600 << 20
			return rel
		},
	}
	want := map[string]string{
		"wrong key": "signature", "agent signature": "signature", "wrong platform": "this station runs",
		"hash mismatch": "do not match the signed hash", "served hash header": "another hash",
		"manifest name": "manifest is other 1.0.0", "manifest version": "manifest is probe 0.9.0",
		"escaping path": "leaves the bundle", "url not a path": "not a path", "oversized": "out of range",
	}
	for name, mk := range cases {
		t.Run(name, func(t *testing.T) {
			f := newFleet(t)
			rel := mk(f)
			dir := t.TempDir()
			s := start(t, options(dir, f, k))
			s.Reconcile(spec(rel, nil))
			ps := waitFor(t, "refused", s, "probe", func(ps wire.ProgramStatus) bool { return ps.Update == StateRefused })
			if ps.Run != RunAbsent || ps.Target != "1.0.0" || !strings.Contains(ps.Detail, want[name]) {
				t.Fatalf("status %+v, want detail with %q", ps, want[name])
			}
			entries, _ := os.ReadDir(filepath.Join(dir, "programs", "probe"))
			for _, e := range entries {
				t.Errorf("left %s in the program's directory", e.Name())
			}
			if _, err := os.Stat(filepath.Join(dir, "evil")); err == nil {
				t.Fatal("the bundle wrote outside its directory")
			}
			if !readState(t, dir).blocked("probe", rel.Version, rel.SHA256) {
				t.Fatal("refused release not blocked")
			}
			hits := f.hitCount(rel.URL)
			s.Reconcile(spec(rel, nil))
			time.Sleep(50 * time.Millisecond)
			if f.hitCount(rel.URL) != hits {
				t.Fatal("a blocked release was downloaded again")
			}
		})
	}
}

func TestNoKeysRefusesWithoutBlocking(t *testing.T) {
	k := newKeys(t)
	f := newFleet(t)
	rel := publish(f, k, "probe", "1.0.0", "any", bundle(t, "probe", "1.0.0", forever))
	dir := t.TempDir()
	opt := options(dir, f, k)
	opt.Keys = nil
	s := start(t, opt)
	s.Reconcile(spec(rel, nil))
	if ps := statusOf(s, "probe"); ps.Update != StateRefused || ps.Detail != "no release keys configured" {
		t.Fatalf("status %+v", ps)
	}
	s.Close()

	s = start(t, options(dir, f, k))
	s.Reconcile(spec(rel, nil))
	waitFor(t, "running", s, "probe", func(ps wire.ProgramStatus) bool { return ps.Run == RunRunning })
}

func TestRunsWithMinimalEnvironment(t *testing.T) {
	t.Setenv("DEVICE_TOKEN", "secret-token")
	t.Setenv("AGENT_RELEASE_KEYS", "/etc/keys")
	k := newKeys(t)
	f := newFleet(t)
	rel := publish(f, k, "probe", "1.0.0", "any", bundle(t, "probe", "1.0.0", forever))
	dir := t.TempDir()
	s := start(t, options(dir, f, k))
	s.Reconcile(spec(rel, map[string]string{"SITE": "crater-rim", "bad-key": "x"}))
	waitFor(t, "running", s, "probe", func(ps wire.ProgramStatus) bool { return ps.Run == RunRunning })

	vdir := filepath.Join(dir, "programs", "probe", "1.0.0")
	pid := readPid(t, filepath.Join(vdir, "pid"))
	var env string
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
		if b, _ := os.ReadFile(filepath.Join(vdir, "env.txt")); strings.Contains(string(b), "KALDERA_STATION") {
			env = string(b)
			break
		}
	}
	for _, want := range []string{"KALDERA_CONFIG_SITE=crater-rim\n", "KALDERA_AGENT_SOCKET=" + filepath.Join(dir, "agent.sock") + "\n",
		"KALDERA_PROGRAM=probe\n", "KALDERA_PROGRAM_VERSION=1.0.0\n", "KALDERA_STATION=ST01\n", "PATH="} {
		if !strings.Contains(env, want) {
			t.Errorf("environment lacks %q:\n%s", want, env)
		}
	}
	for _, not := range []string{"DEVICE_TOKEN", "secret-token", "AGENT_RELEASE_KEYS", "bad-key"} {
		if strings.Contains(env, not) {
			t.Errorf("environment has %q:\n%s", not, env)
		}
	}
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		log, _ := os.ReadFile(filepath.Join(dir, "programs", "probe", "log"))
		if strings.Contains(string(log), "hello from 1.0.0") {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("log:\n%s", log)
		}
	}
	comps := s.Components()
	if len(comps) != 1 || comps[0].Name != "program:probe" || !comps[0].OK {
		t.Fatalf("components %+v", comps)
	}

	// A configuration change restarts the program with it.
	s.Reconcile(spec(rel, map[string]string{"SITE": "summit"}))
	waitGone(t, pid)
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		if b, _ := os.ReadFile(filepath.Join(vdir, "env.txt")); strings.Contains(string(b), "KALDERA_CONFIG_SITE=summit") {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("not restarted with the new configuration")
		}
	}

	// Removed from the desired state: stopped, files kept.
	pid = readPid(t, filepath.Join(vdir, "pid"))
	s.Reconcile(nil)
	waitGone(t, pid)
	if ps := statusOf(s, "probe"); ps.Run != RunStopped {
		t.Fatalf("status %+v", ps)
	}
	if _, err := os.Stat(vdir); err != nil {
		t.Fatal(err)
	}
}

func TestRestartsWithBackoff(t *testing.T) {
	k := newKeys(t)
	f := newFleet(t)
	rel := publish(f, k, "probe", "1.0.0", "any", bundle(t, "probe", "1.0.0", crash))
	dir := t.TempDir()
	opt := options(dir, f, k)
	opt.BackoffMin, opt.BackoffMax = 50*time.Millisecond, 400*time.Millisecond
	s := start(t, opt)
	s.Reconcile(spec(rel, nil))
	waitFor(t, "first restart", s, "probe", func(ps wire.ProgramStatus) bool { return ps.Restarts >= 1 })
	time.Sleep(1500 * time.Millisecond)
	// 50, 100, 200, 400, 400 ms...: about six restarts in 1.5 s; without backoff there would be hundreds.
	ps := statusOf(s, "probe")
	if ps.Restarts < 3 || ps.Restarts > 9 {
		t.Fatalf("restarts %d in 1.5 s; status %+v", ps.Restarts, ps)
	}
	// A first install has nothing to roll back to: failed, and still restarting.
	if ps.Update != StateFailed || !strings.Contains(ps.Detail, "nothing to roll back to") {
		t.Fatalf("status %+v", ps)
	}
	if c := s.Components(); len(c) != 1 || c[0].OK {
		t.Fatalf("components %+v", c)
	}
	log, _ := os.ReadFile(filepath.Join(dir, "programs", "probe", "log"))
	if strings.Count(string(log), "bye") < 3 {
		t.Fatalf("log:\n%s", log)
	}
}

func TestStopKillsAProgramIgnoringSIGTERM(t *testing.T) {
	k := newKeys(t)
	f := newFleet(t)
	rel := publish(f, k, "probe", "1.0.0", "any", bundle(t, "probe", "1.0.0", `trap '' TERM; echo $$ > pid; while :; do sleep 0.1; done`))
	dir := t.TempDir()
	opt := options(dir, f, k)
	opt.StopTimeout = 300 * time.Millisecond
	s := start(t, opt)
	s.Reconcile(spec(rel, nil))
	waitFor(t, "running", s, "probe", func(ps wire.ProgramStatus) bool { return ps.Run == RunRunning })
	pid := readPid(t, filepath.Join(dir, "programs", "probe", "1.0.0", "pid"))
	began := time.Now()
	s.Close()
	if d := time.Since(began); d > 3*time.Second {
		t.Fatalf("stop took %s", d)
	}
	waitGone(t, pid)
}

func TestUpdateConfirmRollbackAndResume(t *testing.T) {
	k := newKeys(t)
	f := newFleet(t)
	dir := t.TempDir()
	s := start(t, options(dir, f, k))
	cfg := map[string]string{"SITE": "A"}

	v1 := publish(f, k, "probe", "1.0.0", "any", bundle(t, "probe", "1.0.0", forever))
	s.Reconcile(spec(v1, cfg))
	waitFor(t, "1.0.0 confirmed", s, "probe", func(ps wire.ProgramStatus) bool {
		return ps.Version == "1.0.0" && ps.Run == RunRunning && ps.Update == StateConfirmed
	})
	pid1 := readPid(t, filepath.Join(dir, "programs", "probe", "1.0.0", "pid"))

	v2 := publish(f, k, "probe", "2.0.0", "any", bundle(t, "probe", "2.0.0", forever))
	s.Reconcile(spec(v2, cfg))
	waitFor(t, "2.0.0 on trial", s, "probe", func(ps wire.ProgramStatus) bool {
		return ps.Version == "2.0.0" && ps.Run == RunRunning && ps.Update == StateTrial
	})
	waitGone(t, pid1)
	waitFor(t, "2.0.0 confirmed", s, "probe", func(ps wire.ProgramStatus) bool { return ps.Update == StateConfirmed })
	pid2 := readPid(t, filepath.Join(dir, "programs", "probe", "2.0.0", "pid"))

	v3 := publish(f, k, "probe", "3.0.0", "any", bundle(t, "probe", "3.0.0", crash))
	s.Reconcile(spec(v3, cfg))
	ps := waitFor(t, "rolled back", s, "probe", func(ps wire.ProgramStatus) bool { return ps.Update == StateRolledBack })
	if ps.Target != "3.0.0" || !strings.Contains(ps.Detail, "2.0.0 runs again") {
		t.Fatalf("status %+v", ps)
	}
	waitFor(t, "2.0.0 running again", s, "probe", func(ps wire.ProgramStatus) bool {
		return ps.Version == "2.0.0" && ps.Run == RunRunning
	})
	waitGone(t, pid2) // it was stopped for the trial and started again
	st := readState(t, dir)
	if !st.blocked("probe", "3.0.0", v3.SHA256) || st.Programs["probe"].Current != "2.0.0" {
		t.Fatalf("state %+v", st)
	}
	for _, v := range []string{"1.0.0", "3.0.0"} {
		if _, err := os.Stat(filepath.Join(dir, "programs", "probe", v)); !errors.Is(err, os.ErrNotExist) {
			t.Errorf("%s not pruned: %v", v, err)
		}
	}
	hits := f.hitCount(v3.URL)
	s.Reconcile(spec(v3, cfg))
	time.Sleep(50 * time.Millisecond)
	if f.hitCount(v3.URL) != hits || statusOf(s, "probe").Version != "2.0.0" {
		t.Fatal("a rolled back release was tried again")
	}

	// A new supervisor on the same state runs 2.0.0 before any desired state arrives.
	s.Close()
	s = start(t, options(dir, f, k))
	ps = waitFor(t, "2.0.0 resumed", s, "probe", func(ps wire.ProgramStatus) bool {
		return ps.Version == "2.0.0" && ps.Run == RunRunning
	})
	if ps.Update != StateRolledBack {
		t.Fatalf("status %+v", ps)
	}
	b, _ := os.ReadFile(filepath.Join(dir, "programs", "probe", "2.0.0", "env.txt"))
	for deadline := time.Now().Add(5 * time.Second); !strings.Contains(string(b), "KALDERA_CONFIG_SITE=A"); time.Sleep(10 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("resumed without its configuration:\n%s", b)
		}
		b, _ = os.ReadFile(filepath.Join(dir, "programs", "probe", "2.0.0", "env.txt"))
	}
}

func TestTrialSurvivesRestart(t *testing.T) {
	k := newKeys(t)
	f := newFleet(t)
	dir := t.TempDir()
	s := start(t, options(dir, f, k))
	v1 := publish(f, k, "probe", "1.0.0", "any", bundle(t, "probe", "1.0.0", forever))
	s.Reconcile(spec(v1, nil))
	waitFor(t, "1.0.0 confirmed", s, "probe", func(ps wire.ProgramStatus) bool { return ps.Update == StateConfirmed })

	opt := options(dir, f, k)
	opt.ConfirmAfter = time.Hour
	s.Close()
	s = start(t, opt)
	v2 := publish(f, k, "probe", "2.0.0", "any", bundle(t, "probe", "2.0.0", forever))
	s.Reconcile(spec(v2, nil))
	waitFor(t, "2.0.0 on trial", s, "probe", func(ps wire.ProgramStatus) bool {
		return ps.Version == "2.0.0" && ps.Run == RunRunning && ps.Update == StateTrial
	})
	s.Close()
	if tr := readState(t, dir).Programs["probe"].Trial; tr == nil || tr.Version != "2.0.0" {
		t.Fatalf("trial not saved: %+v", tr)
	}

	s = start(t, options(dir, f, k))
	waitFor(t, "2.0.0 confirmed after the restart", s, "probe", func(ps wire.ProgramStatus) bool {
		return ps.Version == "2.0.0" && ps.Update == StateConfirmed
	})
	if st := readState(t, dir).Programs["probe"]; st.Previous != "1.0.0" {
		t.Fatalf("previous %q", st.Previous)
	}
}

func TestLogRotates(t *testing.T) {
	path := filepath.Join(t.TempDir(), "log")
	l := &rotLog{path: path, max: 100}
	for range 30 {
		l.Write([]byte("0123456789\n"))
	}
	l.Close()
	for _, p := range []string{path, path + ".1"} {
		fi, err := os.Stat(p)
		if err != nil || fi.Size() > 100 || fi.Size() == 0 {
			t.Fatalf("%s: %v %v", p, fi, err)
		}
	}
}

func TestLinesKeepTheirStream(t *testing.T) {
	k := newKeys(t)
	f := newFleet(t)
	script := `echo "out one"; echo "err one" >&2; printf 'level=warn msg=x\n' ; printf 'no newline' >&2; exec sleep 1000`
	rel := publish(f, k, "probe", "1.0.0", "any", bundle(t, "probe", "1.0.0", script))
	dir := t.TempDir()
	opt := options(dir, f, k)
	var mu sync.Mutex
	var got []string
	opt.Lines = func(program string, stderr bool, line []byte) {
		mu.Lock()
		defer mu.Unlock()
		got = append(got, program+" "+strconv.FormatBool(stderr)+" "+string(line))
	}
	s := start(t, opt)
	s.Reconcile(spec(rel, nil))
	waitFor(t, "running", s, "probe", func(ps wire.ProgramStatus) bool { return ps.Run == RunRunning })
	deadline := time.Now().Add(5 * time.Second)
	for {
		mu.Lock()
		n := len(got)
		mu.Unlock()
		if n >= 3 || time.Now().After(deadline) {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	s.Reconcile(nil)
	waitFor(t, "stopped", s, "probe", func(ps wire.ProgramStatus) bool { return ps.Run != RunRunning })
	mu.Lock()
	defer mu.Unlock()
	want := map[string]bool{"probe false out one": true, "probe true err one": true, "probe false level=warn msg=x": true, "probe true no newline": true}
	for _, l := range got {
		delete(want, l)
	}
	if len(want) != 0 {
		t.Fatalf("missing %v; got %q", want, got)
	}
	log, _ := os.ReadFile(filepath.Join(dir, "programs", "probe", "log"))
	if !strings.Contains(string(log), "out one") || !strings.Contains(string(log), "err one") {
		t.Fatalf("the log file lost lines:\n%s", log)
	}
}

func TestLineTapSplits(t *testing.T) {
	var out bytes.Buffer
	var lines []string
	tap := &lineTap{w: &out, maxLine: 4, emit: func(l []byte) { lines = append(lines, string(l)) }}
	tap.Write([]byte("ab\ncd"))
	tap.Write([]byte("e\nabcdefghij"))
	tap.flush()
	if strings.Join(lines, "|") != "ab|cde|abcd|efgh|ij" || out.String() != "ab\ncde\nabcdefghij" {
		t.Fatalf("%q %q", lines, out.String())
	}
}
