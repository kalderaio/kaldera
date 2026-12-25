package registry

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
	"testing"

	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
)

const (
	tokAdmin  = "admin-token-0000000001"
	tokViewer = "viewer-token-000000002"
	tokOther  = "other-net-token-00003"
)

// The test principals: an administrator, a viewer of Volcano 1 (the seed's volcano) and a viewer of nothing.
var testGrants = []authz.Tuple{
	{User: "user:admin@x.test", Relation: "admin", Object: authz.Platform},
	{User: "user:viewer@x.test", Relation: "viewer", Object: "volcano:volcano1"},
}

func newServer(t *testing.T) (*httptest.Server, *Store) {
	srv, store, _ := newServerWith(t)
	return srv, store
}

func newServerWith(t *testing.T, grants ...authz.Tuple) (*httptest.Server, *Store, *API) {
	t.Helper()
	dir := t.TempDir()
	tokens := []map[string]any{
		{"token": tokAdmin, "principal": "user:admin@x.test"},
		{"token": tokViewer, "principal": "user:viewer@x.test"},
		{"token": tokOther, "principal": "user:other@x.test"},
	}
	tf := filepath.Join(dir, "tokens.json")
	b, _ := json.Marshal(tokens)
	if err := os.WriteFile(tf, b, 0o600); err != nil {
		t.Fatal(err)
	}
	authStore, err := auth.LoadTokens(tf)
	if err != nil {
		t.Fatal(err)
	}
	store, err := OpenStore(seed, filepath.Join(dir, "data"))
	if err != nil {
		t.Fatal(err)
	}
	api := &API{Store: store, Auth: authStore, Authz: authztest.New(t, append(append([]authz.Tuple{}, testGrants...), grants...)...)}
	store.OnCommit(api.SyncStructure)
	if err := api.Reconcile(context.Background()); err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(api.Handler())
	t.Cleanup(srv.Close)
	return srv, store, api
}

func do(t *testing.T, srv *httptest.Server, method, path, token string, body io.Reader, contentType string) (int, []byte, http.Header) {
	t.Helper()
	req, _ := http.NewRequest(method, srv.URL+path, body)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	res, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	out, _ := io.ReadAll(res.Body)
	return res.StatusCode, out, res.Header
}

func TestWritesNeedOperator(t *testing.T) {
	srv, _ := newServer(t)
	body := `{"kind":"station","network_code":"XX","code":"ST07","display_name":"New","disciplines":["seismic"],"monitors":["volcano1"],"lon":100.4,"lat":-7.5}`
	if code, _, _ := do(t, srv, "POST", "/v1/sites", tokViewer, strings.NewReader(body), "application/json"); code != http.StatusForbidden {
		t.Fatalf("viewer created a site: %d", code)
	}
	if code, _, _ := do(t, srv, "POST", "/v1/sites", "", strings.NewReader(body), "application/json"); code != http.StatusUnauthorized {
		t.Fatalf("anonymous write: %d", code)
	}
	if code, _, _ := do(t, srv, "POST", "/v1/sites", tokAdmin, strings.NewReader(body), "application/json"); code != http.StatusCreated {
		t.Fatalf("admin could not create a site: %d", code)
	}
}

// Any kind of place is created through the same endpoint, and the document rules apply.
func TestCreateFacilities(t *testing.T) {
	srv, _ := newServer(t)
	room := `{"kind":"room","display_name":"Seismic lab","parent_id":"site-kantor-main","plan":{"floor":"2","width_m":5,"depth_m":4,"use":"lab"},"x":0,"y":0}`
	code, raw, _ := do(t, srv, "POST", "/v1/sites", tokAdmin, strings.NewReader(room), "application/json")
	if code != http.StatusCreated || !strings.Contains(string(raw), `"id":"site-seismic-lab"`) {
		t.Fatalf("room under the office: %d %s", code, raw)
	}
	bad := `{"kind":"room","display_name":"Orphan","plan":{"width_m":5,"depth_m":4}}`
	if code, raw, _ := do(t, srv, "POST", "/v1/sites", tokAdmin, strings.NewReader(bad), "application/json"); code != http.StatusBadRequest {
		t.Fatalf("room without parent: %d %s", code, raw)
	}
	post := `{"kind":"post","display_name":"Pos Test","roles":["staffed-post","bogus"],"monitors":["volcano1"],"lon":100.4,"lat":-7.5}`
	if code, raw, _ := do(t, srv, "POST", "/v1/sites", tokAdmin, strings.NewReader(post), "application/json"); code != http.StatusBadRequest || !strings.Contains(string(raw), "bogus") {
		t.Fatalf("post with an unknown role: %d %s", code, raw)
	}
}

func TestViewerSeesPostsRedacted(t *testing.T) {
	srv, _ := newServer(t)
	_, raw, _ := do(t, srv, "GET", "/v1/network", tokViewer, nil, "")
	var doc struct {
		Sites []struct {
			ID        string `json:"id"`
			Kind      string `json:"kind"`
			Placement struct {
				Kind string `json:"kind"`
			} `json:"placement"`
		} `json:"sites"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	posts := 0
	for _, s := range doc.Sites {
		if s.Kind == "post" {
			posts++
			if s.Placement.Kind != "redacted" {
				t.Fatalf("post %s location shown to a viewer who is no precise_location_reader", s.ID)
			}
		}
	}
	if posts != 5 {
		t.Fatalf("viewer of Volcano 1 sees %d posts, want 5", posts)
	}
	_, raw, _ = do(t, srv, "GET", "/v1/network", tokOther, nil, "")
	if strings.Contains(string(raw), "site-pos-") {
		t.Fatal("a viewer of nothing sees the Volcano 1 posts")
	}
}

func TestViewerSeesRedactedGeographyAndOnlyOwnNetwork(t *testing.T) {
	srv, _ := newServer(t)
	_, raw, _ := do(t, srv, "GET", "/v1/network", tokViewer, nil, "")
	var doc struct {
		Sites []struct {
			Code      string `json:"code"`
			Placement struct {
				Kind string `json:"kind"`
			} `json:"placement"`
		} `json:"sites"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	if len(doc.Sites) == 0 {
		t.Fatal("viewer sees no sites in their own network")
	}
	for _, s := range doc.Sites {
		if s.Placement.Kind != "redacted" && s.Code == "ST01" {
			t.Fatalf("restricted site %s not redacted for viewer: %s", s.Code, s.Placement.Kind)
		}
	}
	_, raw, _ = do(t, srv, "GET", "/v1/network", tokOther, nil, "")
	if strings.Contains(string(raw), `"code":"ST01"`) {
		t.Fatal("a viewer of nothing saw Volcano 1's stations")
	}
}

func TestRestrictedPhotoIsNotDownloadableByViewer(t *testing.T) {
	srv, _ := newServer(t)
	code, raw, _ := do(t, srv, "POST", "/v1/attachments?object_type=site&object_id=site-st01&kind=photo&filename=crater.jpg",
		tokAdmin, bytes.NewReader(jpegWithExif()), "image/jpeg")
	if code != http.StatusCreated {
		t.Fatalf("upload: %d %s", code, raw)
	}
	var att struct {
		ID     string `json:"id"`
		SHA256 string `json:"sha256"`
	}
	_ = json.Unmarshal(raw, &att)

	if code, _, _ := do(t, srv, "GET", "/v1/attachments/"+att.ID+"/content", tokViewer, nil, ""); code != http.StatusForbidden {
		t.Fatalf("viewer downloaded a restricted photo: %d", code)
	}
	code, body, hdr := do(t, srv, "GET", "/v1/attachments/"+att.ID+"/content", tokAdmin, nil, "")
	if code != http.StatusOK {
		t.Fatalf("admin download: %d", code)
	}
	if hdr.Get("X-Content-Type-Options") != "nosniff" || !strings.HasPrefix(hdr.Get("Content-Disposition"), "attachment") {
		t.Fatalf("download headers: %v", hdr)
	}
	if bytes.Contains(body, []byte("GPSLatitude")) {
		t.Fatal("location metadata reached the download")
	}
	// The viewer sees the record, but not the hash that would unlock the content.
	_, raw, _ = do(t, srv, "GET", "/v1/attachments/"+att.ID, tokViewer, nil, "")
	if strings.Contains(string(raw), att.SHA256) {
		t.Fatal("viewer metadata exposes the content hash of a restricted file")
	}
}

func TestChangeLogEndpoints(t *testing.T) {
	srv, _ := newServer(t)
	body := `{"kind":"visit","summary":"Routine visit: batteries checked","detail":"Voltage 24.1 V"}`
	code, _, _ := do(t, srv, "POST", "/v1/objects/site/site-st01/events", tokAdmin, strings.NewReader(body), "application/json")
	if code != http.StatusCreated {
		t.Fatalf("add event: %d", code)
	}
	code, raw, _ := do(t, srv, "GET", "/v1/objects/site/site-st01/events", tokViewer, nil, "")
	if code != http.StatusOK || !strings.Contains(string(raw), "Routine visit") {
		t.Fatalf("viewer cannot read the maintenance log: %d", code)
	}
	code, raw, _ = do(t, srv, "GET", "/v1/changes/verify", tokAdmin, nil, "")
	if code != http.StatusOK || !strings.Contains(string(raw), `"intact":true`) {
		t.Fatalf("verify: %d %s", code, raw)
	}
	if code, _, _ := do(t, srv, "GET", "/v1/changes/verify", tokViewer, nil, ""); code != http.StatusForbidden {
		t.Fatalf("viewer may verify the chain: %d", code)
	}
}

func TestBadRequestsSayWhatIsWrong(t *testing.T) {
	srv, _ := newServer(t)
	code, raw, _ := do(t, srv, "POST", "/v1/assets/ast-missing/transitions", tokAdmin, strings.NewReader(`{"to":"installed"}`), "application/json")
	if code != http.StatusNotFound {
		t.Fatalf("missing asset: %d %s", code, raw)
	}
	window := `"captured_from":"2026-10-01T00:00:00Z","captured_to":"2026-10-02T00:00:00Z"`
	code, raw, _ = do(t, srv, "POST", "/v1/datasets", tokAdmin, strings.NewReader(`{"kind":"edm","title":"x","processing_level":"derived",`+window+`}`), "application/json")
	if code != http.StatusBadRequest || !strings.Contains(string(raw), "name the datasets") {
		t.Fatalf("derived without inputs: %d %s", code, raw)
	}
}
