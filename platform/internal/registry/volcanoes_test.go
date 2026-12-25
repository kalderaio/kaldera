package registry

import (
	"encoding/json"
	"net/http"
	"path/filepath"
	"strings"
	"testing"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

// officeSeed is what a new installation starts with.
const officeSeed = "../../../deploy/k8s/overlays/office/config/network.json"

func TestAnEmptyRegistryTakesItsFirstVolcano(t *testing.T) {
	s, err := OpenStore(officeSeed, filepath.Join(t.TempDir(), "data"))
	if err != nil {
		t.Fatal(err)
	}
	d, _ := s.Snapshot()
	if len(d.Volcanoes)+len(d.Networks)+len(d.Sites)+len(d.Gateways) != 0 || len(d.Units) != 1 {
		t.Fatalf("the office seed must be empty but for its unit: %+v", d)
	}
	v, err := s.CreateVolcano("ana", VolcanoInput{Name: "Mount Sample", Lon: 100.4, Lat: -7.5, ElevationM: 2900, Classification: wire.ClassPublic})
	if err != nil || v.ID != "mount-sample" {
		t.Fatalf("%+v %v", v, err)
	}
	n, err := s.CreateNetwork("ana", NetworkInput{Code: "xx", VolcanoIDs: []string{v.ID}, Classification: wire.ClassInternal})
	if err != nil || n.ID != "net-xx" || n.OrganizationID != d.Organization.ID || n.DisplayName != "XX" {
		t.Fatalf("%+v %v", n, err)
	}
	if _, err := s.CreateSite("ana", SiteInput{Kind: wire.SiteStation, Name: "First", NetworkCode: "XX", Code: "ST01", Monitors: []string{v.ID}, Lon: 100.4, Lat: -7.5}); err != nil {
		t.Fatal(err)
	}
	if d, _ = s.Snapshot(); len(d.Units[0].VolcanoIDs) != 1 || d.Units[0].VolcanoIDs[0] != v.ID {
		t.Fatalf("the unit does not watch the volcano: %+v", d.Units)
	}
}

func TestVolcanoAndNetworkAPI(t *testing.T) {
	srv, store := newServer(t)
	call := func(method, path, tok, body string, want int) []byte {
		t.Helper()
		code, raw, _ := do(t, srv, method, path, tok, strings.NewReader(body), "application/json")
		if code != want {
			t.Fatalf("%s %s %s: %d %s, want %d", method, path, body, code, raw, want)
		}
		return raw
	}
	v2 := `{"id":"volcano2","display_name":"Volcano 2","lon":101,"lat":-7,"elevation_m":1500}`
	call("POST", "/v1/volcanoes", tokViewer, v2, http.StatusForbidden)
	call("POST", "/v1/volcanoes", tokAdmin, v2, http.StatusCreated)
	for _, body := range []string{
		v2, `{"display_name":"","lon":101,"lat":-7}`, `{"display_name":"No position"}`, `{"id":"Bad Id","display_name":"V","lon":101,"lat":-7}`,
		`{"display_name":"火山","lon":101,"lat":-7}`, `{"display_name":"V","lon":101,"lat":-7,"gvp_number":"12"}`,
	} {
		call("POST", "/v1/volcanoes", tokAdmin, body, http.StatusBadRequest)
	}
	call("PATCH", "/v1/volcanoes/volcano2", tokViewer, `{"country":"X"}`, http.StatusForbidden)
	var v wire.Volcano
	if err := json.Unmarshal(call("PATCH", "/v1/volcanoes/volcano2", tokAdmin, `{"display_name":"Second","lat":-7.1}`, http.StatusOK), &v); err != nil {
		t.Fatal(err)
	}
	if v.DisplayName != "Second" || v.Placement.Lat != -7.1 || v.Placement.Lon != 101 || v.Placement.ElevationM != 1500 {
		t.Fatalf("%+v", v)
	}
	call("PATCH", "/v1/volcanoes/nope", tokAdmin, `{"country":"X"}`, http.StatusNotFound)

	call("POST", "/v1/networks", tokViewer, `{"code":"YY"}`, http.StatusForbidden)
	call("POST", "/v1/networks", tokAdmin, `{"code":"YY","volcano_ids":["nope"]}`, http.StatusBadRequest)
	call("POST", "/v1/networks", tokAdmin, `{"code":"YYY"}`, http.StatusBadRequest)
	call("POST", "/v1/networks", tokAdmin, `{"code":"XX"}`, http.StatusBadRequest)
	call("POST", "/v1/networks", tokAdmin, `{"code":"YY","display_name":"Second network"}`, http.StatusCreated)
	call("PATCH", "/v1/networks/net-yy", tokAdmin, `{"volcano_ids":["volcano2"]}`, http.StatusOK)
	call("PATCH", "/v1/networks/net-zz", tokAdmin, `{}`, http.StatusNotFound)
	d, _ := store.Snapshot()
	if n := d.Networks[len(d.Networks)-1]; n.DisplayName != "Second network" || len(n.VolcanoIDs) != 1 {
		t.Fatalf("%+v", n)
	}
}
