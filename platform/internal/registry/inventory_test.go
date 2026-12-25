package registry

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"strings"
	"testing"

	"github.com/openkaldera/kaldera/platform/internal/inventory"
	"github.com/openkaldera/kaldera/platform/internal/settingsdoc"
)

const inventorySeed = "../../../deploy/local/config/inventory.json"

func newInventoryServer(t *testing.T) (string, func(method, path, tok, body string) (int, []byte, http.Header)) {
	t.Helper()
	srv, _, api := newServerWith(t)
	api.Inventory = NewInventory(settingsdoc.New(&settingsdoc.File{}))
	f, err := os.Open(inventorySeed)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if seeded, err := api.Inventory.Seed(f); err != nil || !seeded {
		t.Fatalf("seed: %v %v", seeded, err)
	}
	return srv.URL, func(method, path, tok, body string) (int, []byte, http.Header) {
		return do(t, srv, method, path, tok, strings.NewReader(body), "application/json")
	}
}

func seedNetwork(t *testing.T) inventory.Network {
	t.Helper()
	inv, err := inventory.Load(inventorySeed)
	if err != nil {
		t.Fatal(err)
	}
	return inv.Networks[0]
}

func TestInventoryReadAndConditionalGet(t *testing.T) {
	url, call := newInventoryServer(t)
	if code, _, _ := call("GET", "/v1/inventory", tokViewer, ""); code != http.StatusForbidden {
		t.Fatalf("a volcano viewer read the whole inventory with its precise locations: %d", code)
	}
	code, raw, h := call("GET", "/v1/inventory", tokAdmin, "")
	var inv inventory.Inventory
	if code != 200 || json.Unmarshal(raw, &inv) != nil || inv.Check() != nil || len(inv.Networks) == 0 {
		t.Fatalf("read: %d %.200s", code, raw)
	}
	c := &inventory.Client{URL: url, Token: tokAdmin}
	if _, err := c.Fetch(context.Background()); err != nil {
		t.Fatal(err)
	}
	if h.Get("ETag") == "" {
		t.Fatal("no ETag")
	}
	if _, err := c.Fetch(context.Background()); err == nil {
		t.Fatal("an unchanged inventory was sent again")
	}
}

func TestInventoryImportDiffApplyRollback(t *testing.T) {
	_, call := newInventoryServer(t)
	n := seedNetwork(t)
	st := &n.Stations[0]
	st.Streams[0].SampleRate = 200
	added := st.Streams[0]
	added.Channel, added.SID = "HHX", strings.Replace(added.SID, "_H_H_Z", "_H_H_X", 1)
	added.SampleRate = 100
	st.Streams = append(st.Streams, added)
	body, _ := json.Marshal(inventory.Inventory{Networks: []inventory.Network{n}})

	code, raw, _ := call("POST", "/v1/inventory/import?format=json&dry_run=true&name=next.json", tokAdmin, string(body))
	var res struct {
		Applied  bool          `json:"applied"`
		Networks []NetworkDiff `json:"networks"`
	}
	if code != 200 || json.Unmarshal(raw, &res) != nil || res.Applied || len(res.Networks) != 1 {
		t.Fatalf("dry run: %d %s", code, raw)
	}
	nd := res.Networks[0]
	if nd.Status != "changed" || nd.Version != 1 || len(nd.Epochs) != 2 {
		t.Fatalf("diff: %+v", nd)
	}
	byStatus := map[string]EpochDiff{}
	for _, e := range nd.Epochs {
		byStatus[e.Status] = e
	}
	if e := byStatus["changed"]; len(e.Fields) != 1 || e.Fields[0] != "sample_rate" || e.Old.SampleRate != 100 || e.New.SampleRate != 200 {
		t.Fatalf("changed epoch: %+v", e)
	}
	if e := byStatus["added"]; e.SID != added.SID {
		t.Fatalf("added epoch: %+v", e)
	}
	if code, raw, _ := call("GET", "/v1/inventory/networks/"+n.Code+"/history", tokAdmin, ""); code != 200 || strings.Count(string(raw), `"version"`) != 1 {
		t.Fatalf("a dry run wrote: %s", raw)
	}
	if code, _, _ := call("POST", "/v1/inventory/import?format=json", tokViewer, string(body)); code != http.StatusForbidden {
		t.Fatalf("a viewer imported: %d", code)
	}
	if code, raw, _ := call("POST", "/v1/inventory/import?format=json&name=next.json", tokAdmin, string(body)); code != 200 || !strings.Contains(string(raw), `"applied":true`) {
		t.Fatalf("apply: %d %s", code, raw)
	}
	_, raw, _ = call("GET", "/v1/inventory", tokAdmin, "")
	if !strings.Contains(string(raw), added.SID) || !strings.Contains(string(raw), `"note":"import json next.json"`) {
		t.Fatalf("after import: %.300s", raw)
	}
	if code, raw, _ := call("POST", "/v1/inventory/import?format=json", tokAdmin, string(body)); code != 200 || !strings.Contains(string(raw), `"status":"unchanged"`) {
		t.Fatalf("same file again: %d %s", code, raw)
	}
	if code, raw, _ := call("POST", "/v1/inventory/networks/"+n.Code+"/rollback", tokAdmin, `{"to":1,"version":2}`); code != 200 || !strings.Contains(string(raw), `"version":3`) {
		t.Fatalf("rollback: %d %s", code, raw)
	}
	if _, raw, _ := call("GET", "/v1/inventory", tokAdmin, ""); strings.Contains(string(raw), added.SID) {
		t.Fatal("rollback kept the imported stream")
	}

	bad := strings.Replace(string(body), added.SID, "FDSN:XX_WRONG", 1)
	if code, raw, _ := call("POST", "/v1/inventory/import?format=json", tokAdmin, bad); code != 400 {
		t.Fatalf("invalid file: %d %s", code, raw)
	}
}

func TestInventoryExportImportAndRegions(t *testing.T) {
	_, call := newInventoryServer(t)
	_, export, _ := call("GET", "/v1/inventory/export", tokAdmin, "")
	if code, raw, _ := call("POST", "/v1/inventory/import?format=export", tokAdmin, string(export)); code != 200 || strings.Contains(string(raw), `"applied":true`) {
		t.Fatalf("own export back: %d %s", code, raw)
	}
	region := `{"networks":[{"code":"YY","stations":[{"code":"R01","latitude":-6,"longitude":107,"elevation_m":1,"restricted":false,
		"streams":[{"sid":"FDSN:YY_R01_00_H_H_Z","kind":"waveform","location":"00","channel":"HHZ","sample_rate":50,"azimuth_deg":0,"dip_deg":-90,"depth_m":0}]}]}]}`
	if code, raw, _ := call("PUT", "/v1/inventory/regions/id-nat2", tokAdmin, region); code != 200 || !strings.Contains(string(raw), `"version":1`) {
		t.Fatalf("region: %d %s", code, raw)
	}
	if _, raw, _ := call("PUT", "/v1/inventory/regions/id-nat2", tokAdmin, region); !strings.Contains(string(raw), `"version":1`) {
		t.Fatalf("an unchanged region wrote a version: %s", raw)
	}
	_, raw, _ := call("GET", "/v1/inventory", tokAdmin, "")
	var inv inventory.Inventory
	_ = json.Unmarshal(raw, &inv)
	found := false
	for _, n := range inv.Networks {
		for _, s := range n.Stations {
			if s.Code == "R01" {
				found = s.HomeRegion == "id-nat2"
			}
		}
	}
	if !found {
		t.Fatalf("federated station not merged with its home region: %.400s", raw)
	}
	n := seedNetwork(t)
	n.Stations[0].HomeRegion = "id-nat2"
	doc, _ := json.Marshal(map[string]any{"version": 1, "doc": n})
	if code, _, _ := call("PUT", "/v1/inventory/networks/"+n.Code, tokAdmin, string(doc)); code != 400 {
		t.Fatalf("a federated station written into this region's network: %d", code)
	}
}
