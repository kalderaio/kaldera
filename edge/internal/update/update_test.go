package update

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"strings"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/shared/release"
)

const testPlatform = "linux-arm64"

type fixture struct {
	t     *testing.T
	dir   string
	priv  ed25519.PrivateKey
	keys  []ed25519.PublicKey
	body  []byte
	srv   *httptest.Server
	token string
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	privText, pubText, err := release.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	priv, _ := release.ParsePrivateKey(privText)
	keys, _ := release.ParsePublicKeys(pubText)
	f := &fixture{t: t, dir: t.TempDir(), priv: priv, keys: keys, body: []byte("#!/bin/sh\necho new build\n"), token: "tok-1"}
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+f.token {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		w.Write(f.body)
	}))
	t.Cleanup(f.srv.Close)
	// The running build, as the package-installed binary the guard links current to.
	if err := os.WriteFile(filepath.Join(f.dir, "boot-agent"), []byte("old"), 0o755); err != nil {
		t.Fatal(err)
	}
	return f
}

func (f *fixture) release(version string, body []byte) *wire.AgentRelease {
	sum := sha256.Sum256(body)
	sha := hex.EncodeToString(sum[:])
	return &wire.AgentRelease{Flavor: release.Standard, Version: version, Platform: testPlatform, SHA256: sha, Size: int64(len(body)),
		Signature: release.Sign(f.priv, release.Standard, version, testPlatform, sha), URL: "/v1/releases/standard/" + version + "/" + testPlatform}
}

func (f *fixture) updater(version string, opts ...func(*Options)) *Updater {
	f.t.Helper()
	o := Options{DataDir: f.dir, Version: version, FleetURL: f.srv.URL, Token: f.token, Keys: f.keys,
		Platform: testPlatform, Executable: func() (string, error) { return filepath.Join(f.dir, "boot-agent"), nil }}
	for _, fn := range opts {
		fn(&o)
	}
	u, err := New(o)
	if err != nil {
		f.t.Fatal(err)
	}
	return u
}

// offer runs Offer and waits for the background install to finish.
func offer(t *testing.T, u *Updater, rel *wire.AgentRelease) *wire.UpdateStatus {
	t.Helper()
	u.Offer(context.Background(), rel)
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		u.mu.Lock()
		busy := u.busy
		u.mu.Unlock()
		if !busy {
			return u.Status()
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("install did not finish")
	return nil
}

func TestRefusals(t *testing.T) {
	cases := map[string]struct {
		mutate func(f *fixture, rel *wire.AgentRelease)
		opts   func(*Options)
		want   string
	}{
		"unsigned":       {mutate: func(_ *fixture, r *wire.AgentRelease) { r.Signature = "" }, want: "signature"},
		"no keys":        {opts: func(o *Options) { o.Keys = nil }, want: "no release keys configured"},
		"no fleet":       {opts: func(o *Options) { o.FleetURL = "" }, want: "FLEET_URL"},
		"absolute url":   {mutate: func(_ *fixture, r *wire.AgentRelease) { r.URL = "https://evil.example/agent" }, want: "not a path"},
		"hash mismatch":  {mutate: func(f *fixture, _ *wire.AgentRelease) { f.body = []byte("#!/bin/sh\necho NEW build\n") }, want: "hash"},
		"oversized":      {mutate: func(f *fixture, _ *wire.AgentRelease) { f.body = append(f.body, "extra"...) }, want: "declared"},
		"short":          {mutate: func(f *fixture, _ *wire.AgentRelease) { f.body = f.body[:4] }, want: "declared"},
		"size too large": {mutate: func(_ *fixture, r *wire.AgentRelease) { r.Size = 1 << 40 }, want: "size"},
		"wrong key": {mutate: func(f *fixture, r *wire.AgentRelease) {
			p, _, _ := release.GenerateKey()
			other, _ := release.ParsePrivateKey(p)
			r.Signature = release.Sign(other, r.Flavor, r.Version, r.Platform, r.SHA256)
		}, want: "signature"},
		"wrong platform": {mutate: func(f *fixture, r *wire.AgentRelease) {
			r.Platform = "linux-armv7"
			r.Signature = release.Sign(f.priv, r.Flavor, r.Version, r.Platform, r.SHA256)
		}, want: "linux-armv7"},
		"other flavor": {mutate: func(f *fixture, r *wire.AgentRelease) {
			r.Flavor = "acme"
			r.Signature = release.Sign(f.priv, r.Flavor, r.Version, r.Platform, r.SHA256)
		}, want: "the acme agent"},
		"relabelled flavor": {mutate: func(_ *fixture, r *wire.AgentRelease) { r.Flavor = "acme" }, opts: func(o *Options) { o.Flavor = "acme" }, want: "signature"},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t)
			rel := f.release("0.2.0", f.body)
			if c.mutate != nil {
				c.mutate(f, rel)
			}
			var opts []func(*Options)
			if c.opts != nil {
				opts = append(opts, c.opts)
			}
			u := f.updater("0.1.0", opts...)
			st := offer(t, u, rel)
			if st == nil || st.State != StateRefused || !strings.Contains(st.Detail, c.want) {
				t.Fatalf("status %+v, want refused with %q", st, c.want)
			}
			if _, err := os.Stat(u.l.release("0.2.0")); err == nil {
				t.Fatal("a refused build was installed")
			}
			if _, err := os.Lstat(u.l.current()); err == nil {
				t.Fatal("current was switched for a refused build")
			}
			select {
			case <-u.Installed():
				t.Fatal("handover signalled for a refused build")
			default:
			}
		})
	}
}

func TestSameVersionIsNothingToDo(t *testing.T) {
	f := newFixture(t)
	u := f.updater("0.2.0")
	if st := offer(t, u, f.release("0.2.0", f.body)); st != nil {
		t.Fatalf("status %+v for the running version", st)
	}
}

func TestInstall(t *testing.T) {
	f := newFixture(t)
	u := f.updater("0.1.0")
	if err := u.Bootstrap(); err != nil {
		t.Fatal(err)
	}
	from := u.l.release("0.1.0")
	if got := u.l.target(); got != from {
		t.Fatalf("bootstrap: current -> %q, want %q", got, from)
	}
	if b, _ := os.ReadFile(from); string(b) != "old" {
		t.Fatalf("bootstrap copied %q", b)
	}

	if st := offer(t, u, f.release("0.2.0", f.body)); st.State != StateTrial {
		t.Fatalf("status %+v", st)
	}
	select {
	case <-u.Installed():
	default:
		t.Fatal("no handover signalled")
	}
	to := u.l.release("0.2.0")
	if b, _ := os.ReadFile(to); string(b) != string(f.body) {
		t.Fatal("installed bytes differ")
	}
	if fi, _ := os.Stat(to); fi.Mode().Perm()&0o100 == 0 {
		t.Fatalf("installed build is not executable: %v", fi.Mode())
	}
	if got := u.l.target(); got != to {
		t.Fatalf("current -> %q, want %q", got, to)
	}
	trial, _ := os.ReadFile(u.l.path(trialFile))
	if string(trial) != from+"\n"+to+"\n" {
		t.Fatalf("trial file %q", trial)
	}
	rec, _ := u.l.load()
	if rec.State != StateTrial || rec.From != "0.1.0" || rec.To != "0.2.0" || rec.FromPath != from || rec.ToPath != to ||
		rec.Attempts != 0 || rec.Started.IsZero() {
		t.Fatalf("update.json %+v", rec)
	}
	if tmps, _ := filepath.Glob(filepath.Join(f.dir, releasesDir, downloadGlob)); len(tmps) != 0 {
		t.Fatalf("download left behind: %v", tmps)
	}
}

func TestPlatform(t *testing.T) {
	want := runtime.GOOS + "-" + runtime.GOARCH
	if runtime.GOARCH == "arm" {
		want = Platform() // depends on GOARM; checked below
	}
	if got := Platform(); got != want {
		t.Fatalf("Platform() = %q, want %q", got, want)
	}
	if err := release.Check("0.1.0", Platform()); err != nil {
		t.Fatal(err)
	}
	arm := []debug.BuildSetting{{Key: "GOARM", Value: "7"}}
	if got := platformOf("linux", "arm", arm); got != "linux-armv7" {
		t.Fatal(got)
	}
	if got := platformOf("linux", "arm", []debug.BuildSetting{{Key: "GOARM", Value: "6,softfloat"}}); got != "linux-armv6" {
		t.Fatal(got)
	}
	if got := platformOf("linux", "arm64", arm); got != "linux-arm64" {
		t.Fatal(got)
	}
}
