package registry

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

func TestValidateGatewayRules(t *testing.T) {
	stream := func(sys, str, sid string) wire.GatewayStream {
		return wire.GatewayStream{SystemID: sys, StreamID: str, SID: sid}
	}
	cases := []struct {
		name string
		edit func(g *wire.Gateway)
		want string
	}{
		{"no name", func(g *wire.Gateway) { g.DisplayName = "" }, "name"},
		{"host missing", func(g *wire.Gateway) { g.HostAssetID = "ast-nope" }, "does not exist"},
		{"host not a computer", func(g *wire.Gateway) { g.HostAssetID = "ast-srv-01" }, "edge-computer"},
		{"bad canary", func(g *wire.Gateway) { g.CanarySID = "XX.GWA" }, "canary"},
		{"missing link", func(g *wire.Gateway) { g.LinkIDs = []string{"link-nope"} }, "link-nope"},
		{"unknown kind", func(g *wire.Gateway) { g.Sources[0].Kind = "earthworm" }, "kind"},
		{"source twice", func(g *wire.Gateway) { g.Sources = append(g.Sources, g.Sources[0]) }, "listed twice"},
		{"stream twice", func(g *wire.Gateway) {
			g.Sources[0].Streams = append(g.Sources[0].Streams, stream("DL2401", "ST01Z2", "FDSN:XX_ST09_00_H_H_Z"))
		}, "mapped twice"},
		{"two writers", func(g *wire.Gateway) {
			g.Sources[0].Streams = append(g.Sources[0].Streams, stream("DL2499", "ST99Z2", "FDSN:XX_ST01_00_H_H_Z"))
		}, "written by both"},
		{"canary is a stream", func(g *wire.Gateway) { g.CanarySID = "FDSN:XX_ST01_00_H_H_Z" }, "the canary"},
		{"bad sid", func(g *wire.Gateway) { g.Sources[0].Streams[0].SID = "ST01.HHZ" }, "FDSN:"},
		{"bad stream id", func(g *wire.Gateway) { g.Sources[0].Streams[0].StreamID = "" }, "system ID and a stream ID"},
		{"scream with a SeedLink request", func(g *wire.Gateway) {
			g.Sources[0].SeedLink = &wire.GatewaySeedLink{Stations: []string{"XX_ST01"}}
		}, "only a seedlink source"},
		{"seedlink without stations", func(g *wire.Gateway) {
			g.Sources = append(g.Sources, wire.GatewaySource{ID: "sl", Kind: "seedlink"})
		}, "at least one station"},
		{"seedlink wildcard station", func(g *wire.Gateway) {
			g.Sources = append(g.Sources, wire.GatewaySource{ID: "sl", Kind: "seedlink", SeedLink: &wire.GatewaySeedLink{Stations: []string{"XX_ST?"}}})
		}, "NET_STA"},
		{"seedlink bad selector", func(g *wire.Gateway) {
			g.Sources = append(g.Sources, wire.GatewaySource{ID: "sl", Kind: "seedlink", SeedLink: &wire.GatewaySeedLink{Stations: []string{"XX_ST01"}, Select: []string{"HHZ.DD"}}})
		}, "selector"},
		{"seedlink bad begin", func(g *wire.Gateway) {
			g.Sources = append(g.Sources, wire.GatewaySource{ID: "sl", Kind: "seedlink", SeedLink: &wire.GatewaySeedLink{Stations: []string{"XX_ST01"}, Begin: "yesterday"}})
		}, "RFC 3339"},
		{"seedlink bad channel", func(g *wire.Gateway) {
			g.Sources = append(g.Sources, wire.GatewaySource{ID: "sl", Kind: "seedlink", SeedLink: &wire.GatewaySeedLink{Stations: []string{"XX_ST01"}},
				Streams: []wire.GatewayStream{{Network: "XX", Station: "ST01", Channel: "HZ", SID: "FDSN:XX_ST01_00_H_H_Z"}}})
		}, "SEED codes"},
		{"seedlink and scream write one stream", func(g *wire.Gateway) {
			g.Sources = append(g.Sources, wire.GatewaySource{ID: "sl", Kind: "seedlink", SeedLink: &wire.GatewaySeedLink{Stations: []string{"XX_ST01"}},
				Streams: []wire.GatewayStream{{Network: "XX", Station: "ST01", Location: "00", Channel: "HHZ", SID: g.Sources[0].Streams[0].SID}}})
		}, "written by both"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			d := seedDoc(t)
			if len(d.Gateways) == 0 {
				t.Fatal("seed has no gateways")
			}
			c.edit(&d.Gateways[0])
			err := Validate(d)
			if err == nil || !strings.Contains(err.Error(), c.want) {
				t.Fatalf("got %v, want an error about %q", err, c.want)
			}
		})
	}
}

func TestGatewayDesiredFollowsTheRegistry(t *testing.T) {
	d := seedDoc(t)
	ds, ok := GatewayDesired(d, "gw-dev-a")
	if !ok || ds.Version == "" || ds.CanarySID != "FDSN:XX_GWA__L_Y_C" || len(ds.Sources) != 1 || len(ds.Sources[0].Streams) != 24 {
		t.Fatalf("desired: %+v", ds)
	}
	if len(ds.Probes) != 4 {
		t.Fatalf("probes: %+v", ds.Probes)
	}
	again, _ := GatewayDesired(d, "gw-dev-a")
	if again.Version != ds.Version {
		t.Fatal("the same content has two versions")
	}
	d.Gateways[0].Sources[0].Streams = d.Gateways[0].Sources[0].Streams[1:]
	if next, _ := GatewayDesired(d, "gw-dev-a"); next.Version == ds.Version {
		t.Fatal("a changed mapping kept its version")
	}
	if _, ok := GatewayDesired(d, "gw-nope"); ok {
		t.Fatal("desired state for a gateway the registry does not have")
	}
}

// The console maps a discovered stream in one step: it puts the source's mapping with the new stream added.
func TestPutGatewaySourceOverHTTP(t *testing.T) {
	srv, store := newServer(t)
	body := `{"kind":"scream","streams":[{"system_id":"dl2407","stream_id":"st07z2","sid":"FDSN:XX_ST07_00_H_H_Z"}]}`
	if code, _, _ := do(t, srv, "PUT", "/v1/gateways/gw-dev-b/sources/scream", tokViewer, strings.NewReader(body), "application/json"); code != http.StatusForbidden {
		t.Fatalf("viewer changed a mapping: %d", code)
	}
	code, raw, _ := do(t, srv, "PUT", "/v1/gateways/gw-dev-b/sources/scream", tokAdmin, strings.NewReader(body), "application/json")
	var g wire.Gateway
	if json.Unmarshal(raw, &g); code != http.StatusOK || len(g.Sources) != 1 || len(g.Sources[0].Streams) != 1 ||
		g.Sources[0].Streams[0].SystemID != "DL2407" {
		t.Fatalf("put: %d %s", code, raw)
	}
	bad := `{"kind":"scream","streams":[{"system_id":"DL2407","stream_id":"ST07Z2","sid":"nope"}]}`
	if code, _, _ := do(t, srv, "PUT", "/v1/gateways/gw-dev-b/sources/scream", tokAdmin, strings.NewReader(bad), "application/json"); code != http.StatusBadRequest {
		t.Fatalf("bad SID accepted: %d", code)
	}
	if code, _, _ := do(t, srv, "PUT", "/v1/gateways/gw-nope/sources/scream", tokAdmin, strings.NewReader(body), "application/json"); code != http.StatusNotFound {
		t.Fatalf("unknown gateway: %d", code)
	}
	d, _ := store.Snapshot()
	last := d.Events[len(d.Events)-1]
	if last.ObjectType != "gateway" || last.ObjectID != "gw-dev-b" || !strings.Contains(last.Summary, "1 streams mapped (was 24)") {
		t.Fatalf("change log: %+v", last)
	}
	code, raw, _ = do(t, srv, "PATCH", "/v1/gateways/gw-dev-b", tokAdmin, strings.NewReader(`{"link_ids":["link-st01"]}`), "application/json")
	if code != http.StatusOK || !strings.Contains(string(raw), `"link_ids":["link-st01"]`) {
		t.Fatalf("patch: %d %s", code, raw)
	}
	if code, raw, _ := do(t, srv, "DELETE", "/v1/gateways/gw-dev-b", tokAdmin, strings.NewReader(`{}`), "application/json"); code != http.StatusBadRequest {
		t.Fatalf("delete without a reason: %d %s", code, raw)
	}
	if code, raw, _ := do(t, srv, "DELETE", "/v1/gateways/gw-dev-b", tokAdmin, strings.NewReader(`{"reason":"replaced"}`), "application/json"); code != http.StatusNoContent {
		t.Fatalf("delete: %d %s", code, raw)
	}
}

// A SeedLink source is put with its request; codes are cleaned and the request reaches the desired state.
func TestPutSeedLinkSource(t *testing.T) {
	srv, store := newServer(t)
	body := `{"kind":"seedlink","seedlink":{"stations":["xx_st09"," XX_ST08"],"select":["00hh?.d"],"begin":"2026-12-01T00:00:00Z"},
		"streams":[{"network":"xx","station":"st09","location":"--","channel":"hhz","sid":"FDSN:XX_ST09__H_H_Z"}]}`
	code, raw, _ := do(t, srv, "PUT", "/v1/gateways/gw-dev-b/sources/office-sl", tokAdmin, strings.NewReader(body), "application/json")
	if code != http.StatusOK {
		t.Fatalf("put: %d %s", code, raw)
	}
	d, _ := store.Snapshot()
	ds, _ := GatewayDesired(d, "gw-dev-b")
	var sl *wire.GatewaySource
	for i := range ds.Sources {
		if ds.Sources[i].ID == "office-sl" {
			sl = &ds.Sources[i]
		}
	}
	if sl == nil || sl.SeedLink == nil || strings.Join(sl.SeedLink.Stations, ",") != "XX_ST08,XX_ST09" || sl.SeedLink.Select[0] != "00HH?.D" ||
		sl.Streams[0] != (wire.GatewayStream{Network: "XX", Station: "ST09", Channel: "HHZ", SID: "FDSN:XX_ST09__H_H_Z"}) {
		t.Fatalf("desired source: %+v", sl)
	}
}

func TestGatewaysVisibleWithTheirComputer(t *testing.T) {
	srv, _ := newServer(t)
	for _, c := range []struct {
		token string
		want  bool
	}{{tokAdmin, true}, {tokOther, false}} {
		_, raw, _ := do(t, srv, "GET", "/v1/network", c.token, nil, "")
		var d wire.NetworkDocument
		json.Unmarshal(raw, &d)
		if got := len(d.Gateways) > 0; got != c.want {
			t.Errorf("%s sees gateways: %v, want %v", c.token, got, c.want)
		}
	}
}
