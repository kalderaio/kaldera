package live

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func intp(v int) *int { return &v }

func TestCheckStreamingFields(t *testing.T) {
	ok := Input{SiteID: "site-a", Label: "Crater", SourceURL: "rtsp://10.0.0.5/main", SubSourceURL: "rtsp://10.0.0.5/sub", JitterMs: intp(800), StillSID: "FDSN:XX_ST01__I_M_G"}
	if err := Check("crater", ok); err != nil {
		t.Fatal(err)
	}
	bad := map[string]func(*Input){
		"sub credentials": func(in *Input) { in.SubSourceURL = "rtsp://u:p@10.0.0.5/sub" },
		"sub scheme":      func(in *Input) { in.SubSourceURL = "file:///x" },
		"jitter high":     func(in *Input) { in.JitterMs = intp(2001) },
		"jitter negative": func(in *Input) { in.JitterMs = intp(-1) },
		"still path":      func(in *Input) { in.StillSID = "../x" },
	}
	for name, change := range bad {
		in := ok
		change(&in)
		if err := Check("crater", in); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestFeedOfPath(t *testing.T) {
	cases := map[string]struct {
		id  string
		sub bool
		ok  bool
	}{
		"live/crater":     {"crater", false, true},
		"live/crater/sub": {"crater", true, true},
		"live/":           {"", false, false},
		"sim/st01":        {"", false, false},
		"live/a/b":        {"", false, false},
	}
	for path, want := range cases {
		id, sub, ok := feedOfPath(path)
		if ok != want.ok || ok && (id != want.id || sub != want.sub) {
			t.Errorf("%s: got %q %v %v", path, id, sub, ok)
		}
	}
}

func TestSyncWarmAndSubPaths(t *testing.T) {
	fr := &fakeRelay{paths: map[string]pathConf{
		"live/cold/sub": {Source: "rtsp://h/old-sub", SourceOnDemand: true, RTSPTransport: "automatic"},
	}}
	srv := httptest.NewServer(fr)
	defer srv.Close()
	r := &Relay{API: srv.URL}
	feeds := []Feed{
		{ID: "hot", SourceURL: "rtsp://h/main", SubSourceURL: "rtsp://h/sub", Username: "u", Warm: true},
		{ID: "cold", SourceURL: "rtsp://h/cold"},
	}
	if err := r.Sync(context.Background(), feeds, map[string]bool{"hot": true}, func(Feed) (string, error) { return "pw", nil }); err != nil {
		t.Fatal(err)
	}
	if p := fr.paths["live/hot"]; p.SourceOnDemand || p.Source != "rtsp://u:pw@h/main" {
		t.Errorf("warm main: %+v", p)
	}
	if p := fr.paths["live/hot/sub"]; p.SourceOnDemand || p.Source != "rtsp://u:pw@h/sub" {
		t.Errorf("warm sub: %+v", p)
	}
	if p := fr.paths["live/cold"]; !p.SourceOnDemand {
		t.Errorf("a feed not warm is pulled all the time: %+v", p)
	}
	if _, ok := fr.paths["live/cold/sub"]; ok {
		t.Error("a sub stream that was taken away stayed on the relay")
	}
}

func TestWarmSetCapsPerSite(t *testing.T) {
	feeds := []Feed{{ID: "c", SiteID: "a", Warm: true}, {ID: "a", SiteID: "a", Warm: true}, {ID: "b", SiteID: "a", Warm: true},
		{ID: "d", SiteID: "b", Warm: true}, {ID: "e", SiteID: "b"}}
	got := warmSet(feeds, 2)
	if !got["a"] || !got["b"] || got["c"] || !got["d"] || got["e"] {
		t.Fatalf("%v", got)
	}
	if len(warmSet(feeds, 0)) != 0 {
		t.Fatal("a zero cap kept feeds warm")
	}
}

func TestMonitorRateAndOffline(t *testing.T) {
	var m Monitor
	t0 := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	feeds := []Feed{{ID: "hot", Warm: true}, {ID: "cold"}}
	warm := map[string]bool{"hot": true}
	m.Observe(t0, map[string]PathState{"live/hot": {Ready: true, BytesReceived: 0}}, feeds, warm)
	if _, ok := m.Rate("live/hot"); ok {
		t.Fatal("a rate from one sample")
	}
	m.Observe(t0.Add(10*time.Second), map[string]PathState{"live/hot": {Ready: true, BytesReceived: 1_250_000}}, feeds, warm)
	if r, ok := m.Rate("live/hot"); !ok || r.Kbps != 1000 {
		t.Fatalf("rate %+v", r)
	}
	if _, off := m.OfflineSince("hot"); off {
		t.Fatal("a playing warm feed is offline")
	}
	m.Observe(t0.Add(20*time.Second), nil, feeds, warm)
	if since, off := m.OfflineSince("hot"); !off || !since.Equal(t0.Add(20*time.Second)) {
		t.Fatalf("relay down: %v %v", since, off)
	}
	m.Observe(t0.Add(30*time.Second), map[string]PathState{}, feeds, warm)
	if since, _ := m.OfflineSince("hot"); !since.Equal(t0.Add(20 * time.Second)) {
		t.Fatal("offline since moved")
	}
	if _, off := m.OfflineSince("cold"); off {
		t.Fatal("a feed pulled on demand counts as offline")
	}
	if r, ok := m.Rate("live/hot"); !ok || r.Kbps != 1000 {
		t.Fatal("the last measured rate was forgotten")
	}
}

func TestSummarize(t *testing.T) {
	fps := 5.0
	var list []Session
	for i, ms := range []int{100, 200, 300, 400, 5000} {
		list = append(list, Session{At: time.Unix(int64(i), 0), Transport: "webrtc", Stream: "main", Warm: i < 3, FirstFrameMs: intp(ms),
			DurationMs: 60_000, Stalls: 1, FreezeMs: 600, RTTMs: intp(40 + i), FPS: &fps, Width: 1280, Height: 720, KeyframeMs: intp(4000)})
	}
	list = append(list, Session{At: time.Unix(9, 0), Transport: "hls", Stream: "sub", DurationMs: 500})
	h := Summarize(list)
	if h.Sessions != 6 || h.Failed != 1 || h.HLSSessions != 1 {
		t.Fatalf("%+v", h)
	}
	if *h.FirstFrameP50 != 300 || *h.FirstFrameP95 != 5000 || *h.WarmFirstFrameP50 != 200 || *h.ColdFirstFrameP50 != 400 {
		t.Fatalf("quantiles %d %d %d %d", *h.FirstFrameP50, *h.FirstFrameP95, *h.WarmFirstFrameP50, *h.ColdFirstFrameP50)
	}
	if h.StallsPerMin != 1 || h.FreezePct != 1 || !h.KeyframeSlow || *h.RTTMs != 42 || *h.FPS != 5 || h.Width != 1280 {
		t.Fatalf("%+v", h)
	}
	if e := Summarize(nil); e.FirstFrameP50 != nil || e.StallsPerMin != 0 {
		t.Fatalf("empty: %+v", e)
	}
}

func TestSessionCheck(t *testing.T) {
	good := Session{Transport: "webrtc", Stream: "sub", FirstFrameMs: intp(800), DurationMs: 10_000, FreezeMs: 100}
	if err := good.Check(); err != nil {
		t.Fatal(err)
	}
	for name, s := range map[string]Session{
		"transport":   {Transport: "rtsp", Stream: "main"},
		"stream":      {Transport: "hls", Stream: "both"},
		"freeze":      {Transport: "hls", Stream: "main", DurationMs: 10, FreezeMs: 20},
		"first frame": {Transport: "hls", Stream: "main", FirstFrameMs: intp(-5)},
	} {
		if s.Check() == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestStreamingAPI(t *testing.T) {
	svc, api := fixture(t)
	ctx := context.Background()
	admin, viewer := "tok-admin-000000", "tok-viewer-00000"

	if code, _ := call(t, "GET", api.URL+"/v1/settings", viewer, nil); code != 200 {
		t.Fatalf("a platform viewer cannot read the live settings: %d", code)
	}
	if code, _ := call(t, "PUT", api.URL+"/v1/settings", viewer, Settings{WarmPerSite: 1, OfflineWarnMinutes: 5, PageSessions: 4}); code != 403 {
		t.Fatalf("a viewer changed the settings: %d", code)
	}
	if code, _ := call(t, "PUT", api.URL+"/v1/settings", admin, Settings{WarmPerSite: 1, OfflineWarnMinutes: 0, PageSessions: 4}); code != 400 {
		t.Fatalf("a zero offline warning was accepted: %d", code)
	}
	if code, body := call(t, "PUT", api.URL+"/v1/settings", admin, Settings{WarmPerSite: 1, OfflineWarnMinutes: 5, PageSessions: 4}); code != 200 {
		t.Fatalf("settings: %d %s", code, body)
	}

	hot := Input{SiteID: "site-office", Label: "Hot", SourceURL: "rtsp://10.0.0.5/main", SubSourceURL: "rtsp://10.0.0.5/sub", Warm: true, HLS: true, JitterMs: intp(300)}
	if code, body := call(t, "PUT", api.URL+"/v1/feeds/hot", admin, hot); code != 200 {
		t.Fatalf("warm feed: %d %s", code, body)
	}
	second := hot
	second.Label, second.HLS = "Second", false
	if code, body := call(t, "PUT", api.URL+"/v1/feeds/second", admin, second); code != http.StatusConflict || !strings.Contains(body, "always-on") {
		t.Fatalf("a second warm feed over the site's limit: %d %s", code, body)
	}
	second.Warm = false
	if code, _ := call(t, "PUT", api.URL+"/v1/feeds/second", admin, second); code != 200 {
		t.Fatal("a feed pulled on demand was refused")
	}
	f, _ := svc.Store.Get(ctx, "second")
	if f.JitterMs != 300 {
		t.Fatalf("jitter %d", f.JitterMs)
	}
	plain := second
	plain.JitterMs = nil
	call(t, "PUT", api.URL+"/v1/feeds/second", admin, plain)
	if f, _ := svc.Store.Get(ctx, "second"); f.JitterMs != DefaultJitterMs {
		t.Fatalf("default jitter %d", f.JitterMs)
	}

	_, body := call(t, "GET", api.URL+"/v1/feeds", viewer, nil)
	for _, want := range []string{`"sub_path":"live/hot/sub"`, `"warm":true`, `"warm_held":true`, `"hls":true`, `"page_sessions":4`, `"grace_seconds":10`} {
		if !strings.Contains(body, want) {
			t.Errorf("list lacks %s: %s", want, body)
		}
	}
	if strings.Contains(body, "10.0.0.5") {
		t.Fatalf("a viewer saw the camera's address: %s", body)
	}

	report := Session{Transport: "webrtc", Stream: "main", FirstFrameMs: intp(420), DurationMs: 30_000, Stalls: 2, FreezeMs: 300, KeyframeMs: intp(4000)}
	if code, body := call(t, "POST", api.URL+"/v1/feeds/hot/sessions", viewer, report); code != 204 {
		t.Fatalf("report: %d %s", code, body)
	}
	if code, _ := call(t, "POST", api.URL+"/v1/feeds/hot/sessions", viewer, Session{Transport: "x"}); code != 400 {
		t.Fatal("a bad report was kept")
	}
	if code, _ := call(t, "POST", api.URL+"/v1/feeds/nope/sessions", viewer, report); code != 404 {
		t.Fatal("a report on no feed was kept")
	}
	kept, _ := svc.Store.Sessions(ctx, time.Now().Add(-time.Hour))
	if len(kept) != 1 || !kept[0].Warm || kept[0].FeedID != "hot" {
		t.Fatalf("kept %+v", kept)
	}

	_ = svc.Sample(ctx)
	code, body := call(t, "GET", api.URL+"/v1/feeds/health", admin, nil)
	var h struct {
		Feeds []feedHealth `json:"feeds"`
	}
	_ = json.Unmarshal([]byte(body), &h)
	if code != 200 || len(h.Feeds) != 2 || h.Feeds[0].ID != "hot" || *h.Feeds[0].FirstFrameP50 != 420 || !h.Feeds[0].KeyframeSlow || h.Feeds[0].OfflineSince == nil {
		t.Fatalf("health: %d %s", code, body)
	}
	if _, body := call(t, "GET", api.URL+"/v1/feeds/health", viewer, nil); strings.Contains(body, `"hot"`) {
		t.Fatalf("a viewer saw feed health: %s", body)
	}

	if code, body := call(t, "GET", api.URL+"/v1/feeds/offline", viewer, nil); code != 200 || strings.Contains(body, "hot") {
		t.Fatalf("offline before the limit: %d %s", code, body)
	}
	svc.Monitor.mu.Lock()
	svc.Monitor.offline["hot"] = time.Now().Add(-6 * time.Minute)
	svc.Monitor.mu.Unlock()
	if _, body := call(t, "GET", api.URL+"/v1/feeds/offline", viewer, nil); !strings.Contains(body, `"id":"hot"`) {
		t.Fatalf("offline: %s", body)
	}

	if err := svc.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	hook := func(q hookRequest) int {
		code, _ := call(t, "POST", api.URL+"/v1/relay/auth?key=k", "", q)
		return code
	}
	if c := hook(hookRequest{Token: viewer, Action: "read", Path: "live/hot/sub", Protocol: "webrtc"}); c != 200 {
		t.Errorf("sub stream: %d", c)
	}
	if c := hook(hookRequest{Token: viewer, Action: "read", Path: "live/hot", Protocol: "hls"}); c != 200 {
		t.Errorf("HLS on a feed that allows it: %d", c)
	}
	if c := hook(hookRequest{Token: viewer, Action: "read", Path: "live/second", Protocol: "hls"}); c != 401 {
		t.Errorf("HLS on a feed that does not allow it: %d", c)
	}
}

func TestMigrationsLint(t *testing.T) {
	ms, err := Migrations()
	if err != nil || len(ms) == 0 {
		t.Fatal(len(ms), err)
	}
}
