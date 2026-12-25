package registry

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
)

// viewerOf returns what a principal granted viewer on objects sees of d, through the authorization model.
func viewerOf(t *testing.T, d *wire.NetworkDocument, objects ...string) Caller {
	t.Helper()
	ts := Structure(d)
	for _, o := range objects {
		ts = append(ts, authz.Tuple{User: "user:t@x.test", Relation: "viewer", Object: o})
	}
	c, err := (&API{Authz: authztest.New(t, ts...)}).callerFor(context.Background(), auth.Token{Principal: "user:t@x.test"})
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func TestStructure(t *testing.T) {
	d := fixture()
	d.Acquisitions = []wire.Acquisition{{ID: "acq", StationCode: "ST01", HostAssetID: "a1"}}
	got := map[string]bool{}
	for _, tu := range Structure(d) {
		got[tu.User+" "+tu.Relation+" "+tu.Object] = true
	}
	for _, want := range []string{
		"platform:kaldera parent volcano:v",
		"volcano:v parent station:ST01",
		"volcano:v2 parent station:ST09",
		"station:ST01 parent site:s1",
		"device:ST01 device station:ST01",
		"volcano:v parent site:office",
		"volcano:v parent site:room",
		"volcano:v parent site:post",
		"site:s1 parent instrument:i1",
		"site:room parent asset:a1",
		"station:ST01 parent acquisition:acq",
		"site:room parent acquisition:acq",
		"site:s1 parent link:l1",
		"site:post parent link:l1",
	} {
		if !got[want] {
			t.Errorf("missing %s", want)
		}
	}
	if len(got) != len(Structure(d)) {
		t.Error("duplicate tuples")
	}
	for k := range got {
		if strings.Contains(k, "stream:") {
			t.Errorf("stream containment is fdsnws's: %s", k)
		}
	}
}

// A change writes the relationships it adds and deletes those it removes; the reconcile at start writes them all.
func TestStructureFollowsChanges(t *testing.T) {
	_, store, api := newServerWith(t)
	ctx := context.Background()
	has := func(user, relation, object string) bool {
		ts, err := api.Authz.Backend().Read(ctx, authz.Filter{User: user, Relation: relation, Object: object})
		return err == nil && len(ts) == 1
	}
	if !has("volcano:volcano1", "parent", "station:ST01") || !has("station:ST01", "parent", "site:site-st01") ||
		!has("device:ST01", "device", "station:ST01") {
		t.Fatal("the reconcile did not write the seed's containment")
	}
	site, err := store.CreateSite("u", SiteInput{Kind: wire.SitePost, Name: "Pos Baru", Monitors: []string{"volcano1"},
		Lon: 100.4, Lat: -7.5, Classification: wire.ClassRestricted})
	if err != nil {
		t.Fatal(err)
	}
	if !has("volcano:volcano1", "parent", "site:"+site.ID) {
		t.Fatal("a new site was not placed in its volcano")
	}
	if err := store.DeleteAsset("u", "ast-spare-seis", "sold"); err != nil {
		t.Fatal(err)
	}
	if has("platform:kaldera", "parent", "asset:ast-spare-seis") {
		t.Error("a deleted asset kept its parent")
	}
}

func TestWritesCheckTheObject(t *testing.T) {
	srv, _, _ := newServerWith(t,
		authz.Tuple{User: "user:other@x.test", Relation: "operator", Object: "station:ST01"})
	post := `{"kind":"post","display_name":"Pos Test","monitors":["volcano1"],"lon":100.4,"lat":-7.5}`
	for _, c := range []struct {
		method, path, token, body string
		want                      int
	}{
		// An operator of ST01 manages its place and what is in it, not the volcano's other places.
		{"PATCH", "/v1/sites/site-st01", tokOther, `{"display_name":"Summit"}`, http.StatusOK},
		{"PATCH", "/v1/sites/site-st02", tokOther, `{"display_name":"x"}`, http.StatusForbidden},
		{"POST", "/v1/sites", tokOther, post, http.StatusForbidden},
		{"POST", "/v1/sites", tokAdmin, post, http.StatusCreated},
		{"POST", "/v1/objects/site/site-st01/events", tokOther, `{"kind":"visit","summary":"ok"}`, http.StatusCreated},
		{"POST", "/v1/objects/site/site-st02/events", tokOther, `{"kind":"visit","summary":"ok"}`, http.StatusForbidden},
		{"POST", "/v1/objects/network/net-xx/events", tokOther, `{"kind":"note","summary":"ok"}`, http.StatusForbidden},
		{"POST", "/v1/instruments", tokOther, `{"site_id":"site-st01","kind":"gnss","model":"x","serial":"1"}`, http.StatusCreated},
		{"POST", "/v1/instruments", tokOther, `{"site_id":"site-st02","kind":"gnss","model":"x","serial":"1"}`, http.StatusForbidden},
		{"PATCH", "/v1/assets/ast-tilt-st01", tokOther, `{"serial":"T2"}`, http.StatusOK},
		{"PATCH", "/v1/assets/ast-srv-01", tokOther, `{"serial":"S2"}`, http.StatusForbidden},
		{"POST", "/v1/links", tokOther, `{"kind":"radio","from_site_id":"site-st01","to_site_id":"site-pos-echo"}`, http.StatusForbidden},
		// A link is managed by the operators of its ends; creating or moving one needs both ends.
		{"PATCH", "/v1/links/link-st01", tokOther, `{"kind":"fibre"}`, http.StatusOK},
		{"PATCH", "/v1/links/link-st02", tokOther, `{"kind":"fibre"}`, http.StatusForbidden},
		{"PATCH", "/v1/links/link-st01", tokOther, `{"to_site_id":"site-pos-echo"}`, http.StatusForbidden},
		{"POST", "/v1/links", tokAdmin, `{"kind":"radio","from_site_id":"site-st01","to_site_id":"site-pos-echo"}`, http.StatusCreated},
		{"PATCH", "/v1/acquisitions/acq-st01-seismic", tokOther, `{"notes":"x"}`, http.StatusOK},
		{"PATCH", "/v1/acquisitions/acq-bravo-weather", tokOther, `{"notes":"x"}`, http.StatusForbidden},
		{"PATCH", "/v1/sites/site-nope", tokOther, `{"display_name":"x"}`, http.StatusForbidden},
		{"PATCH", "/v1/sites/site-nope", tokAdmin, `{"display_name":"x"}`, http.StatusNotFound},
		{"GET", "/v1/changes/verify", tokOther, "", http.StatusForbidden},
		{"GET", "/v1/regions", tokAdmin, "", http.StatusNotFound},
	} {
		code, raw, _ := do(t, srv, c.method, c.path, c.token, strings.NewReader(c.body), "application/json")
		if code != c.want {
			t.Errorf("%s %s: %d %s, want %d", c.method, c.path, code, raw, c.want)
		}
	}
}

func TestPreciseLocationReader(t *testing.T) {
	srv, _, _ := newServerWith(t,
		authz.Tuple{User: "user:viewer@x.test", Relation: "precise_location_reader", Object: "station:ST01"})
	_, raw, _ := do(t, srv, "GET", "/v1/network", tokViewer, nil, "")
	var doc wire.NetworkDocument
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	for _, s := range doc.Sites {
		switch {
		case s.Code == "ST01" && s.Placement.Kind == Redacted:
			t.Error("ST01 redacted for its precise_location_reader")
		case s.Code == "ST02" && s.Placement.Kind != Redacted:
			t.Error("ST02 shown to a precise_location_reader of ST01 only")
		}
		if s.Name != "//registry.openkaldera.org/sites/"+s.ID {
			t.Errorf("site %s named %q", s.ID, s.Name)
		}
		if s.Code == "ST01" && s.StationName != "//registry.openkaldera.org/volcanoes/volcano1/stations/ST01" {
			t.Errorf("station named %q", s.StationName)
		}
	}
	if len(doc.Assets) == 0 || doc.Assets[0].Name == "" || len(doc.SensorChannels) == 0 ||
		doc.SensorChannels[0].Name != "//registry.openkaldera.org/volcanoes/volcano1/stations/ST01/streams/XX_ST01_00_H_H_Z" {
		t.Errorf("names missing: %+v %+v", doc.Assets, doc.SensorChannels)
	}
}
