package health

import (
	"context"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestSkewAfterGrace(t *testing.T) {
	k := &Skew{Grace: 10 * time.Minute}
	t0 := time.Date(2026, 12, 6, 0, 0, 0, 0, time.UTC)
	same := map[string]string{"ingest": "1.2.0", "qc": "1.2.0", "alarms": "1.2.0"}
	if got := k.Incidents(t0, same); got != nil {
		t.Fatalf("one version: %+v", got)
	}
	mixed := map[string]string{"ingest": "1.3.0", "qc": "1.2.0", "alarms": "1.2.0", "asl": ""}
	if got := k.Incidents(t0, mixed); got != nil {
		t.Fatalf("skew inside the grace period: %+v", got)
	}
	got := k.Incidents(t0.Add(11*time.Minute), mixed)
	if len(got) != 1 {
		t.Fatalf("no skew incident after the grace period: %+v", got)
	}
	in := got[0]
	if in.Root.Kind != "release" || len(in.Impacted) != 1 || in.Impacted[0].ID != "ingest" {
		t.Fatalf("incident %+v", in)
	}
	if in.Evidence[1] != "1.2.0: alarms, qc" || in.Evidence[2] != "1.3.0: ingest" {
		t.Fatalf("evidence %q", in.Evidence)
	}
	if k.Incidents(t0.Add(12*time.Minute), same) != nil || k.Incidents(t0.Add(13*time.Minute), mixed) != nil {
		t.Fatal("the grace period must restart once versions agree again")
	}
}

func TestCollectVersions(t *testing.T) {
	ready := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Kaldera-Release", "1.2.0")
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer ready.Close()
	app := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/version" {
			http.NotFound(w, r)
			return
		}
		w.Write([]byte(`{"release":"1.3.0","commit":"abc","inputs":"sha256:def"}`))
	}))
	defer app.Close()
	c := &Collector{HTTP: http.DefaultClient, Wiring: Wiring{
		Services: map[string]string{"ingest": ready.URL},
		Versions: map[string]string{"ingest": app.URL, "alarms": app.URL, "gone": "http://127.0.0.1:1"},
	}}
	s := c.Collect(context.Background(), time.Now())
	if s.Services["ingest"] {
		t.Fatal("a 503 is not ready")
	}
	if len(s.Versions) != 2 || s.Versions["ingest"] != "1.2.0" || s.Versions["alarms"] != "1.3.0" {
		t.Fatalf("versions %v", s.Versions)
	}
}

func TestCarriedImagesAreNoSkew(t *testing.T) {
	carried := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"release":"1.3.0","commit":"old","inputs":"sha256:aaa"}`))
	}))
	defer carried.Close()
	rebuilt := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"release":"1.3.0","commit":"new","inputs":"sha256:bbb"}`))
	}))
	defer rebuilt.Close()
	left := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"release":"1.2.0","commit":"old","inputs":"sha256:aaa"}`))
	}))
	defer left.Close()
	wiring := map[string]string{"qc": carried.URL, "ingest": rebuilt.URL}
	c := &Collector{HTTP: http.DefaultClient, Wiring: Wiring{Versions: wiring}}
	k := &Skew{Grace: time.Minute}
	t0 := time.Now()
	k.Incidents(t0, c.Collect(context.Background(), t0).Versions)
	if got := k.Incidents(t0.Add(time.Hour), c.Collect(context.Background(), t0).Versions); got != nil {
		t.Fatalf("an image carried into the release is no skew: %+v", got)
	}
	wiring["alarms"] = left.URL
	k.Incidents(t0, c.Collect(context.Background(), t0).Versions)
	got := k.Incidents(t0.Add(time.Hour), c.Collect(context.Background(), t0).Versions)
	if len(got) != 1 || got[0].Impacted[0].ID != "alarms" {
		t.Fatalf("a pod left on the old release: %+v", got)
	}
}

func TestVersionStates(t *testing.T) {
	now := time.Date(2026, 12, 6, 0, 0, 0, 0, time.UTC)
	b := func(release, commit string) Build {
		return Build{Release: release, Commit: commit, ReadAt: now, Answered: true}
	}
	builds := map[string]Build{
		"ingest": b("1.3.0", "new"), "qc": b("1.3.0", "new"), "alarms": b("1.3.0", "new"),
		"seedlink": b("1.3.0", "old"),
		"asl":      b("1.2.0", "old"),
		"gone":     {Release: "1.2.0", Commit: "old", Answered: false},
		"never":    {},
	}
	v := Versions(now, builds, map[string]string{"ingest": LayerDataServices})
	if v.Release != "1.3.0" {
		t.Fatalf("release %q", v.Release)
	}
	want := map[string]string{"ingest": "current", "qc": "current", "alarms": "current", "seedlink": "carried", "asl": "skewed", "gone": "unreachable", "never": "unreachable"}
	for _, s := range v.Services {
		if s.State != want[s.Service] {
			t.Errorf("%s: %s, want %s", s.Service, s.State, want[s.Service])
		}
	}
	if v.Services[0].Service != "alarms" || v.Services[1].Layer != "" || v.Services[3].Layer != LayerDataServices {
		t.Fatalf("order or layers: %+v", v.Services)
	}
	k := &Skew{}
	got := k.Incidents(now, releases(builds))
	if len(got) != 1 || len(got[0].Impacted) != 1 || got[0].Impacted[0].ID != "asl" {
		t.Fatalf("the skew incident must name exactly the skewed services: %+v", got)
	}

	tie := Versions(now, map[string]Build{"a": b("1.3.0", "x"), "b": b("1.3.0", "y")}, nil)
	for _, s := range tie.Services {
		if s.State != VersionCurrent {
			t.Fatalf("no majority build: nothing is carried: %+v", tie.Services)
		}
	}
	if empty := Versions(now, nil, nil); empty.Release != "" || len(empty.Services) != 0 {
		t.Fatalf("%+v", empty)
	}
}

func TestBuildsKeepTheLastAnswer(t *testing.T) {
	up := true
	app := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !up {
			http.Error(w, "down", http.StatusBadGateway)
			return
		}
		w.Write([]byte(`{"release":"1.3.0","commit":"abc","inputs":"sha256:def","details":{"mode":"claude"}}`))
	}))
	defer app.Close()
	ready := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Kaldera-Release", "1.3.0")
		w.Header().Set("Kaldera-Commit", "abc")
	}))
	defer ready.Close()
	c := &Collector{HTTP: http.DefaultClient, Wiring: Wiring{Services: map[string]string{"ingest": ready.URL}, Versions: map[string]string{"alarms": app.URL}}}
	t0 := time.Date(2026, 12, 6, 0, 0, 0, 0, time.UTC)
	s := c.Collect(context.Background(), t0)
	if a := s.Builds["alarms"]; !a.Answered || a.Inputs != "sha256:def" || !a.ReadAt.Equal(t0) || a.Details["mode"] != "claude" {
		t.Fatalf("alarms %+v", a)
	}
	if i := s.Builds["ingest"]; !i.Answered || i.Commit != "abc" {
		t.Fatalf("ingest from /readyz %+v", i)
	}
	up = false
	s = c.Collect(context.Background(), t0.Add(time.Minute))
	if a := s.Builds["alarms"]; a.Answered || a.Release != "1.3.0" || !a.ReadAt.Equal(t0) {
		t.Fatalf("a service that stops answering keeps its last answer: %+v", a)
	}
	if _, ok := s.Versions["alarms"]; ok {
		t.Fatal("Skew must only see services that answered")
	}
}

func TestEveryRegisteredServiceIsListed(t *testing.T) {
	app := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"release":"1.3.0","commit":"abc"}`))
	}))
	defer app.Close()
	file := filepath.Join(t.TempDir(), "services")
	if err := os.WriteFile(file, []byte("rsam="+app.URL+"\nlogs="+app.URL+"\n\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	c := &Collector{HTTP: http.DefaultClient, Wiring: Wiring{
		Versions:     map[string]string{"alarms": app.URL},
		VersionsFile: file,
		Registered:   map[string]string{"rsam": LayerApplications, "mlpicker": LayerApplications, "magnitude": "bogus"},
	}}
	now := time.Date(2026, 12, 6, 0, 0, 0, 0, time.UTC)
	s := c.Collect(context.Background(), now)
	v := Versions(now, s.Builds, s.Layers)
	got := map[string]string{}
	for _, sv := range v.Services {
		got[sv.Service] = sv.State + "/" + sv.Layer
	}
	want := map[string]string{"alarms": "current/applications", "logs": "current/applications", "rsam": "current/applications",
		"mlpicker": "unknown/applications", "magnitude": "unknown/applications"}
	if !maps.Equal(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
}
