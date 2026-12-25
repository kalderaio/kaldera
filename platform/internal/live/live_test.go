package live

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
)

func strp(s string) *string { return &s }

func TestCheck(t *testing.T) {
	ok := Input{SiteID: "site-a", Label: "Crater", SourceURL: "rtsp://10.0.0.5:554/Streaming/101"}
	if err := Check("crater-cam", ok); err != nil {
		t.Fatal(err)
	}
	bad := map[string]func(*Input, *string){
		"id":          func(_ *Input, id *string) { *id = "Crater Cam" },
		"site":        func(in *Input, _ *string) { in.SiteID = "" },
		"label":       func(in *Input, _ *string) { in.Label = " " },
		"scheme":      func(in *Input, _ *string) { in.SourceURL = "file:///etc/passwd" },
		"credentials": func(in *Input, _ *string) { in.SourceURL = "rtsp://admin:pw@10.0.0.5/s" },
		"transport":   func(in *Input, _ *string) { in.Transport = "quic" },
	}
	for name, change := range bad {
		in, id := ok, "crater-cam"
		change(&in, &id)
		if err := Check(id, in); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestSourcePutsCredentialsBack(t *testing.T) {
	f := Feed{SourceURL: "rtsp://10.0.0.5:554/s", Username: "viewer"}
	if got := f.Source("p@ss:word"); got != "rtsp://viewer:p%40ss%3Aword@10.0.0.5:554/s" {
		t.Fatal(got)
	}
	if got := (Feed{SourceURL: "rtsp://h/s"}).Source(""); got != "rtsp://h/s" {
		t.Fatal(got)
	}
}

func TestSealer(t *testing.T) {
	s, err := NewSealer(bytes.Repeat([]byte{7}, 32))
	if err != nil {
		t.Fatal(err)
	}
	sealed, _ := s.Seal("secret")
	if bytes.Contains(sealed, []byte("secret")) {
		t.Fatal("not sealed")
	}
	if plain, err := s.Open(sealed); err != nil || plain != "secret" {
		t.Fatal(plain, err)
	}
	sealed[len(sealed)-1] ^= 1
	if _, err := s.Open(sealed); err == nil {
		t.Fatal("a tampered value opened")
	}
}

type fakeRelay struct {
	mu     sync.Mutex
	paths  map[string]pathConf
	calls  []string
	states []map[string]any
}

func (f *fakeRelay) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, r.Method+" "+r.URL.Path)
	switch {
	case r.URL.Path == "/v3/config/paths/list":
		items := []map[string]any{}
		for n, c := range f.paths {
			items = append(items, map[string]any{"name": n, "source": c.Source, "sourceOnDemand": c.SourceOnDemand, "rtspTransport": c.RTSPTransport})
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"items": items})
	case r.URL.Path == "/v3/paths/list":
		items := f.states
		if items == nil {
			items = []map[string]any{{"name": "live/crater", "ready": true, "readers": []any{1, 2}}}
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"items": items})
	case strings.HasPrefix(r.URL.Path, "/v3/config/paths/add/"), strings.HasPrefix(r.URL.Path, "/v3/config/paths/replace/"):
		var c pathConf
		_ = json.NewDecoder(r.Body).Decode(&c)
		f.paths[r.URL.Path[strings.Index(r.URL.Path, "live/"):]] = c
	case strings.HasPrefix(r.URL.Path, "/v3/config/paths/delete/"):
		delete(f.paths, strings.TrimPrefix(r.URL.Path, "/v3/config/paths/delete/"))
	default:
		http.NotFound(w, r)
	}
}

func TestSyncAddsChangesAndRemovesOnlyItsOwnPaths(t *testing.T) {
	fr := &fakeRelay{paths: map[string]pathConf{
		"live/old":    {Source: "rtsp://gone/s"},
		"live/same":   {Source: "rtsp://same/s", SourceOnDemand: true, RTSPTransport: "automatic"},
		"sim/st01":    {Source: "publisher"},
		"live/change": {Source: "rtsp://before/s", SourceOnDemand: true, RTSPTransport: "automatic"},
	}}
	srv := httptest.NewServer(fr)
	defer srv.Close()
	r := &Relay{API: srv.URL}
	feeds := []Feed{{ID: "same", SourceURL: "rtsp://same/s"}, {ID: "change", SourceURL: "rtsp://after/s", Username: "u"}, {ID: "new", SourceURL: "rtsp://new/s", Transport: "tcp"}}
	if err := r.Sync(context.Background(), feeds, nil, func(f Feed) (string, error) { return "pw", nil }); err != nil {
		t.Fatal(err)
	}
	if _, ok := fr.paths["live/old"]; ok {
		t.Error("a removed feed stayed on the relay")
	}
	if _, ok := fr.paths["sim/st01"]; !ok {
		t.Error("a path this service does not manage was removed")
	}
	if fr.paths["live/change"].Source != "rtsp://u:pw@after/s" || fr.paths["live/new"].RTSPTransport != "tcp" {
		t.Errorf("paths: %+v", fr.paths)
	}
	for _, c := range fr.calls {
		if strings.Contains(c, "live/same") {
			t.Error("an unchanged path was rewritten, which would cut off its viewers:", c)
		}
	}
}

// fixture: a registry with an open office and a restricted post.
func fixture(t *testing.T) (*Service, *httptest.Server) {
	t.Helper()
	dir := t.TempDir()
	tokens := `[{"token":"tok-admin-000000","principal":"user:admin"},
		{"token":"tok-viewer-00000","principal":"user:viewer"},
		{"token":"tok-siteop-00000","principal":"user:siteop"}]`
	_ = os.WriteFile(filepath.Join(dir, "tokens.json"), []byte(tokens), 0o600)
	as, err := auth.LoadTokens(filepath.Join(dir, "tokens.json"))
	if err != nil {
		t.Fatal(err)
	}
	doc := wire.NetworkDocument{
		Sites:  []wire.Site{{ID: "site-office", Classification: wire.ClassInternal}, {ID: "site-post", Classification: wire.ClassRestricted}},
		Assets: []wire.Asset{{ID: "cam-1", Kind: "camera", SiteID: "site-post"}, {ID: "tilt-1", Kind: "tiltmeter", SiteID: "site-post"}},
	}
	reg := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") == "" {
			http.Error(w, "no", http.StatusUnauthorized)
			return
		}
		_ = json.NewEncoder(w).Encode(doc)
	}))
	t.Cleanup(reg.Close)
	relay := httptest.NewServer(&fakeRelay{paths: map[string]pathConf{}})
	t.Cleanup(relay.Close)
	sealer, _ := NewSealer(bytes.Repeat([]byte{1}, 32))
	svc := &Service{Store: &FileStore{Path: filepath.Join(dir, "feeds.json")}, Sealer: sealer, Relay: &Relay{API: relay.URL, User: "relay", Password: "relay-pw"},
		Auth: as, Authz: authztest.New(t,
			authz.Tuple{User: "user:admin", Relation: "admin", Object: authz.Platform},
			authz.Tuple{User: "user:viewer", Relation: "viewer", Object: authz.Platform},
			authz.Tuple{User: "user:siteop", Relation: "operator", Object: "site:site-office"},
			authz.Tuple{User: authz.Platform, Relation: "parent", Object: "site:site-office"},
			authz.Tuple{User: authz.Platform, Relation: "parent", Object: "site:site-post"},
		), Places: &Places{Registry: reg.URL}, HookKey: "k"}
	mux := http.NewServeMux()
	svc.Routes(mux)
	api := httptest.NewServer(mux)
	t.Cleanup(api.Close)
	return svc, api
}

func call(t *testing.T, method, url, token string, body any) (int, string) {
	t.Helper()
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req, _ := http.NewRequest(method, url, rd)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(b)
}

func TestFeedsAPI(t *testing.T) {
	svc, api := fixture(t)
	feed := Input{SiteID: "site-post", AssetID: "cam-1", Label: "Crater", SourceURL: "rtsp://10.0.0.5/s", Username: "viewer", Password: strp("cam-secret")}
	if code, _ := call(t, "PUT", api.URL+"/v1/feeds/crater", "tok-viewer-00000", feed); code != http.StatusForbidden {
		t.Fatalf("a viewer changed a feed: %d", code)
	}
	if code, body := call(t, "PUT", api.URL+"/v1/feeds/crater", "tok-admin-000000", feed); code != 200 {
		t.Fatalf("save: %d %s", code, body)
	}
	wrong := feed
	wrong.AssetID = "tilt-1"
	if code, _ := call(t, "PUT", api.URL+"/v1/feeds/other", "tok-admin-000000", wrong); code != http.StatusBadRequest {
		t.Fatal("a tiltmeter was accepted as the camera")
	}
	raw, _ := os.ReadFile(svc.Store.(*FileStore).Path)
	if bytes.Contains(raw, []byte("cam-secret")) {
		t.Fatal("the camera password is stored in plain text")
	}

	_, body := call(t, "GET", api.URL+"/v1/feeds", "tok-admin-000000", nil)
	if !strings.Contains(body, `"source_url":"rtsp://10.0.0.5/s"`) || !strings.Contains(body, `"has_password":true`) || strings.Contains(body, "cam-secret") {
		t.Fatalf("admin list: %s", body)
	}
	if !strings.Contains(body, `"state":{"ready":true,"viewers":2`) {
		t.Fatalf("state missing: %s", body)
	}
	if _, body := call(t, "GET", api.URL+"/v1/feeds", "tok-viewer-00000", nil); strings.Contains(body, "crater") {
		t.Fatalf("viewer saw a restricted place's camera: %s", body)
	}

	feed.Password = nil
	feed.Label = "Crater view"
	call(t, "PUT", api.URL+"/v1/feeds/crater", "tok-admin-000000", feed)
	f, _ := svc.Store.Get(context.Background(), "crater")
	if pw, _ := svc.password(f); pw != "cam-secret" || f.Label != "Crater view" {
		t.Fatalf("password %q label %q", pw, f.Label)
	}
	if code, _ := call(t, "DELETE", api.URL+"/v1/feeds/crater", "tok-admin-000000", nil); code != 200 {
		t.Fatal("delete failed")
	}
}

func TestHook(t *testing.T) {
	svc, api := fixture(t)
	ctx := context.Background()
	_ = svc.Store.Put(ctx, Feed{ID: "post", SiteID: "site-post", SourceURL: "rtsp://h/s"})
	_ = svc.Store.Put(ctx, Feed{ID: "office", SiteID: "site-office", SourceURL: "rtsp://h/s"})
	if err := svc.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	hook := func(key string, q hookRequest) int {
		code, _ := call(t, "POST", api.URL+"/v1/relay/auth?key="+key, "", q)
		return code
	}
	cases := []struct {
		name string
		key  string
		q    hookRequest
		want int
	}{
		{"wrong key", "x", hookRequest{User: "relay", Password: "relay-pw", Action: "api"}, 403},
		{"relay account", "k", hookRequest{User: "relay", Password: "relay-pw", Action: "publish", Path: "sim/st01"}, 200},
		{"relay wrong password", "k", hookRequest{User: "relay", Password: "nope", Action: "api"}, 401},
		{"viewer, open place", "k", hookRequest{Token: "tok-viewer-00000", Action: "read", Path: "live/office", Protocol: "webrtc"}, 200},
		{"viewer, restricted place", "k", hookRequest{Token: "tok-viewer-00000", Action: "read", Path: "live/post"}, 401},
		{"geo, restricted place", "k", hookRequest{Token: "tok-admin-000000", Action: "read", Path: "live/post"}, 200},
		{"no token", "k", hookRequest{Action: "read", Path: "live/office"}, 401},
		{"publish with a token", "k", hookRequest{Token: "tok-admin-000000", Action: "publish", Path: "live/office"}, 401},
		{"unknown feed", "k", hookRequest{Token: "tok-admin-000000", Action: "read", Path: "live/nope"}, 401},
		{"outside live/", "k", hookRequest{Token: "tok-admin-000000", Action: "read", Path: "sim/st01"}, 401},
	}
	for _, c := range cases {
		if got := hook(c.key, c.q); got != c.want {
			t.Errorf("%s: got %d, want %d", c.name, got, c.want)
		}
	}
}
