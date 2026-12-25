package registry

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

func seedDoc(t *testing.T) *wire.NetworkDocument {
	t.Helper()
	d, err := Load(seed)
	if err != nil {
		t.Fatal(err)
	}
	return d
}

func TestSeedAcquisitions(t *testing.T) {
	d := seedDoc(t)
	byMethod := map[string]bool{}
	for _, a := range d.Acquisitions {
		byMethod[a.Method] = true
	}
	for _, m := range []string{"agent-driver", "legacy-script", "gateway"} {
		if !byMethod[m] {
			t.Errorf("seed has no %s acquisition", m)
		}
	}
}

func TestValidateAcquisitionRules(t *testing.T) {
	cases := []struct {
		name string
		edit func(a *wire.Acquisition, d *wire.NetworkDocument)
		want string
	}{
		{"no name", func(a *wire.Acquisition, _ *wire.NetworkDocument) { a.DisplayName = " " }, "name"},
		{"long name", func(a *wire.Acquisition, _ *wire.NetworkDocument) { a.DisplayName = strings.Repeat("x", 121) }, "name"},
		{"method", func(a *wire.Acquisition, _ *wire.NetworkDocument) { a.Method = "cron" }, "method"},
		{"protocol", func(a *wire.Acquisition, _ *wire.NetworkDocument) { a.Protocol = "ftp" }, "protocol"},
		{"output", func(a *wire.Acquisition, _ *wire.NetworkDocument) { a.Output = "email" }, "output"},
		{"state", func(a *wire.Acquisition, _ *wire.NetworkDocument) { a.State = "running" }, "state"},
		{"no instruments", func(a *wire.Acquisition, _ *wire.NetworkDocument) { a.InstrumentIDs = nil }, "at least one instrument"},
		{"missing instrument", func(a *wire.Acquisition, _ *wire.NetworkDocument) { a.InstrumentIDs = []string{"ins-nope"} }, "does not exist"},
		{"host not a computer", func(a *wire.Acquisition, _ *wire.NetworkDocument) { a.HostAssetID = "ast-srv-01" }, "edge-computer"},
		{"host in store", func(a *wire.Acquisition, d *wire.NetworkDocument) {
			h := findAsset(d, a.HostAssetID)
			h.SiteID, h.Lifecycle, h.Placement = "", "in_stock", wire.Placement{Kind: wire.PlaceStorage, Store: "B"}
		}, "not placed at a site"},
		{"no station code", func(a *wire.Acquisition, _ *wire.NetworkDocument) { a.StationCode = "" }, "station code"},
		{"unknown station", func(a *wire.Acquisition, _ *wire.NetworkDocument) { a.StationCode = "ZZ9" }, "no station in use"},
		{"retired station", func(a *wire.Acquisition, d *wire.NetworkDocument) {
			a.StationCode = "ST03"
			retire(d, "site-st03")
		}, "no station in use"},
		{"missing link", func(a *wire.Acquisition, _ *wire.NetworkDocument) { a.LinkIDs = []string{"link-nope"} }, "link-nope"},
		{"agent writes to a database", func(a *wire.Acquisition, _ *wire.NetworkDocument) { a.Output = "database" }, "legacy scripts"},
		{"managed legacy script", func(a *wire.Acquisition, _ *wire.NetworkDocument) { a.Method, a.Output = "legacy-script", "database" }, "not managed"},
		{"endpoint without port", func(a *wire.Acquisition, _ *wire.NetworkDocument) { a.Endpoint = "10.0.0.5" }, "host:port"},
		{"endpoint with credentials", func(a *wire.Acquisition, _ *wire.NetworkDocument) { a.Endpoint = "admin@10.0.0.5:502" }, "credentials"},
		{"endpoint with scheme", func(a *wire.Acquisition, _ *wire.NetworkDocument) { a.Endpoint = "tcp://10.0.0.5:502" }, "credentials"},
		{"bad serial", func(a *wire.Acquisition, _ *wire.NetworkDocument) { a.Endpoint = "serial:ttyUSB0" }, "serial"},
	}
	for _, c := range cases {
		d := seedDoc(t)
		a := &d.Acquisitions[acquisitionIndex(d, "acq-st01-tilt")]
		c.edit(a, d)
		err := Validate(d)
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: got %v, want an error about %q", c.name, err, c.want)
		}
	}

	// Allowed: a legacy script without a station code, serial endpoints, a retired record whose station is gone.
	d := seedDoc(t)
	a := &d.Acquisitions[acquisitionIndex(d, "acq-bravo-weather")]
	a.Endpoint = "serial:/dev/ttyUSB0"
	if err := Validate(d); err != nil {
		t.Errorf("legacy script on a serial port: %v", err)
	}
	a.Endpoint = "serial:COM3"
	if err := Validate(d); err != nil {
		t.Errorf("legacy script on a Windows serial port: %v", err)
	}
	d = seedDoc(t)
	d.Acquisitions[acquisitionIndex(d, "acq-st01-tilt")].State = "retired"
	d.Acquisitions[acquisitionIndex(d, "acq-st01-seismic")].State = "retired"
	retire(d, "site-st01")
	for i := range d.Assets {
		if d.Assets[i].SiteID == "site-st01" {
			d.Assets[i].Lifecycle = "decommissioned"
		}
	}
	if err := Validate(d); err != nil {
		t.Errorf("retired acquisitions at a retired station: %v", err)
	}
}

func retire(d *wire.NetworkDocument, id string) {
	at := time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC)
	s := findSite(d, id)
	s.RetiredAt, s.RetiredReason = &at, "test"
	gone := map[string]bool{}
	kept := d.Links[:0]
	for _, l := range d.Links {
		if l.FromSiteID == id || l.ToSiteID == id {
			gone[l.ID] = true
			continue
		}
		kept = append(kept, l)
	}
	d.Links = kept
	dropLinks(d, gone)
}

func TestAssetOS(t *testing.T) {
	d := seedDoc(t)
	findAsset(d, "ast-srv-01").OS = "linux"
	if err := Validate(d); err == nil || !strings.Contains(err.Error(), "operating system") {
		t.Errorf("os on a server asset: %v", err)
	}
	d = seedDoc(t)
	findAsset(d, "ast-pc-ops").OS = "dos"
	if err := Validate(d); err == nil || !strings.Contains(err.Error(), "os is one of") {
		t.Errorf("unknown os: %v", err)
	}

	srv, _ := newServer(t)
	call := func(method, path, body string) (int, string) {
		code, raw, _ := do(t, srv, method, path, tokAdmin, strings.NewReader(body), "application/json")
		return code, string(raw)
	}
	if code, raw := call("POST", "/v1/assets", `{"kind":"edge-computer","model":"Demo PC","site_id":"site-pos-echo","os":"windows"}`); code != http.StatusCreated || !strings.Contains(raw, `"os":"windows"`) {
		t.Fatalf("create with os: %d %s", code, raw)
	}
	if code, raw := call("POST", "/v1/assets", `{"kind":"monitor","model":"Demo display","store":"B","os":"linux"}`); code != http.StatusBadRequest {
		t.Fatalf("os on a monitor: %d %s", code, raw)
	}
	if code, raw := call("PATCH", "/v1/assets/ast-pc-ops", `{"os":"other"}`); code != http.StatusOK || !strings.Contains(raw, `"os":"other"`) {
		t.Fatalf("patch os: %d %s", code, raw)
	}
	if code, raw := call("PATCH", "/v1/assets/ast-mon-01", `{"os":"linux"}`); code != http.StatusBadRequest {
		t.Fatalf("patch os on a monitor: %d %s", code, raw)
	}
}

func TestAcquisitionsCreateUpdateRetireDelete(t *testing.T) {
	srv, store := newServer(t)
	call := func(method, path, body string) (int, string) {
		code, raw, _ := do(t, srv, method, path, tokAdmin, strings.NewReader(body), "application/json")
		return code, string(raw)
	}
	body := `{"display_name":"ST01 battery","instrument_ids":["ins-st01-batt"],"host_asset_id":"ast-pc-alpha","method":"agent-driver",
		"station_code":"st01","protocol":"modbus-tcp","endpoint":"127.0.0.1:1503","link_ids":["link-st01"]}`
	code, raw := call("POST", "/v1/acquisitions", body)
	if code != http.StatusCreated {
		t.Fatalf("create: %d %s", code, raw)
	}
	var a wire.Acquisition
	_ = json.Unmarshal([]byte(raw), &a)
	if a.ID != "acq-st01-battery" || a.State != "planned" || a.Output != "platform" || a.StationCode != "ST01" {
		t.Fatalf("created %+v", a)
	}
	if code, raw := call("POST", "/v1/acquisitions", body); code != http.StatusCreated || !strings.Contains(raw, `"id":"acq-st01-battery-2"`) {
		t.Fatalf("second with the same name: %d %s", code, raw)
	}
	if code, _, _ := do(t, srv, "POST", "/v1/acquisitions", tokViewer, strings.NewReader(body), "application/json"); code != http.StatusForbidden {
		t.Fatalf("viewer created an acquisition: %d", code)
	}

	if code, raw := call("PATCH", "/v1/acquisitions/acq-st01-battery", `{"state":"managed","software":"agent 1.4"}`); code != http.StatusOK || !strings.Contains(raw, `"managed"`) {
		t.Fatalf("patch: %d %s", code, raw)
	}
	if code, raw := call("PATCH", "/v1/acquisitions/acq-st01-battery", `{"output":"database"}`); code != http.StatusBadRequest || !strings.Contains(raw, "legacy scripts") {
		t.Fatalf("agent writing to a database: %d %s", code, raw)
	}
	if code, raw := call("DELETE", "/v1/acquisitions/acq-st01-battery", `{"reason":"mistake"}`); code != http.StatusBadRequest || !strings.Contains(raw, "retired instead") {
		t.Fatalf("deleted a managed acquisition: %d %s", code, raw)
	}
	if code, raw := call("PATCH", "/v1/acquisitions/acq-st01-battery", `{"state":"retired"}`); code != http.StatusBadRequest || !strings.Contains(raw, "say why") {
		t.Fatalf("retired without a reason: %d %s", code, raw)
	}
	if code, raw := call("PATCH", "/v1/acquisitions/acq-st01-battery", `{"state":"retired","reason":"read by the new logger"}`); code != http.StatusOK {
		t.Fatalf("retire: %d %s", code, raw)
	}
	if code, raw := call("DELETE", "/v1/acquisitions/acq-st01-battery-2", `{}`); code != http.StatusBadRequest {
		t.Fatalf("deleted without a reason: %d %s", code, raw)
	}
	if code, raw := call("DELETE", "/v1/acquisitions/acq-st01-battery-2", `{"reason":"entered twice"}`); code != http.StatusNoContent {
		t.Fatalf("delete: %d %s", code, raw)
	}
	if code, _ := call("PATCH", "/v1/acquisitions/acq-nope", `{"display_name":"x"}`); code != http.StatusNotFound {
		t.Fatalf("patch missing: %d", code)
	}

	doc, _ := store.Snapshot()
	var kinds []string
	for _, e := range doc.Events {
		if e.ObjectType == "acquisition" {
			kinds = append(kinds, e.ObjectID+":"+e.Kind)
		}
	}
	want := "acq-st01-battery:created,acq-st01-battery-2:created,acq-st01-battery:updated,acq-st01-battery:retired,acq-st01-battery-2:deleted"
	if got := strings.Join(kinds, ","); got != want {
		t.Errorf("change log %s, want %s", got, want)
	}
	if last := doc.Events[len(doc.Events)-1]; last.Detail != "entered twice" {
		t.Errorf("delete reason not logged: %+v", last)
	}
}

func TestAcquisitionReferencesAreProtected(t *testing.T) {
	s := openTest(t)
	if err := s.RemoveLink("u", "link-st01", "radio replaced"); err == nil || !strings.Contains(err.Error(), "ST01 tilt over Modbus") {
		t.Errorf("removed a link an acquisition uses: %v", err)
	}
	if _, err := s.RetireSite("u", "site-pos-bravo", "closed"); err == nil || !strings.Contains(err.Error(), "Bravo weather logger") {
		t.Errorf("retired a place whose instrument an acquisition reads: %v", err)
	}
	if _, err := s.TransitionAsset("u", "ast-pc-alpha", Transition{To: "in_stock", Store: "B"}); err == nil || !strings.Contains(err.Error(), "acquisitions still in use") {
		t.Errorf("took an acquisition's computer back to stock: %v", err)
	}

	// Once retired, the link may go and is taken off the record.
	if _, err := s.UpdateAcquisition("u", "acq-st01-tilt", AcquisitionPatch{State: ptr("retired"), Reason: "moved to the gateway"}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.UpdateAcquisition("u", "acq-st01-seismic", AcquisitionPatch{LinkIDs: &[]string{"link-alpha"}}); err != nil {
		t.Fatal(err)
	}
	if err := s.RemoveLink("u", "link-st01", "radio replaced"); err != nil {
		t.Fatal(err)
	}
	doc, _ := s.Snapshot()
	if got := doc.Acquisitions[acquisitionIndex(doc, "acq-st01-tilt")].LinkIDs; len(got) != 0 {
		t.Errorf("retired acquisition still names the removed link: %v", got)
	}
}

func TestAcquisitionVisibility(t *testing.T) {
	srv, _ := newServer(t)
	get := func(tok string) wire.NetworkDocument {
		code, raw, _ := do(t, srv, "GET", "/v1/network", tok, nil, "")
		if code != http.StatusOK {
			t.Fatalf("network: %d", code)
		}
		var d wire.NetworkDocument
		_ = json.Unmarshal(raw, &d)
		return d
	}
	admin, viewer, other := get(tokAdmin), get(tokViewer), get(tokOther)
	if len(admin.Acquisitions) != 3 || admin.Acquisitions[0].Endpoint == "" {
		t.Fatalf("admin sees %+v", admin.Acquisitions)
	}
	if len(viewer.Acquisitions) != 3 {
		t.Fatalf("viewer sees %d acquisitions", len(viewer.Acquisitions))
	}
	for _, a := range viewer.Acquisitions {
		if a.Endpoint != "" {
			t.Errorf("a viewer who is no precise_location_reader sees the endpoint of %s", a.ID)
		}
	}
	if len(other.Acquisitions) != 0 {
		t.Errorf("a viewer of nothing sees %d acquisitions", len(other.Acquisitions))
	}
	if code, _, _ := do(t, srv, "GET", "/v1/objects/acquisition/acq-st01-tilt/events", tokOther, nil, ""); code != http.StatusNotFound {
		t.Errorf("a viewer of nothing read the acquisition's log: %d", code)
	}
}

func TestAcquisitionVisibleThroughItsPlaces(t *testing.T) {
	d := seedDoc(t)
	d.Networks = append(d.Networks, wire.Network{ID: "net-ot", Code: "OT", OrganizationID: d.Organization.ID, Classification: wire.ClassPublic})
	st := *findSite(d, "site-st06")
	st.ID, st.Code, st.NetworkCode, st.Monitors = "site-ot-a", "OTA", "OT", nil
	d.Sites = append(d.Sites, st)
	d.Instruments = append(d.Instruments, wire.Instrument{ID: "ins-ot-a", SiteID: "site-ot-a", Kind: "gnss", Placement: wire.Placement{Kind: wire.PlaceLocal}})
	a := &d.Acquisitions[acquisitionIndex(d, "acq-st01-tilt")]
	a.InstrumentIDs = append(a.InstrumentIDs, "ins-ot-a")
	if err := Validate(d); err != nil {
		t.Fatal(err)
	}
	// A viewer of an instrument's place who views neither the acquisition's station nor its computer's place does
	// not see it; a viewer of the station does, being a viewer of the acquisition in it.
	for _, v := range Visible(d, viewerOf(t, d, "site:site-st01")).Acquisitions {
		if v.ID == "acq-st01-tilt" {
			t.Error("acquisition shown although its computer is at a place the caller may not see")
		}
	}
	v := Visible(d, viewerOf(t, d, "volcano:volcano1"))
	if len(v.Acquisitions) != 3 {
		t.Errorf("a viewer of the station's volcano sees %d acquisitions", len(v.Acquisitions))
	}
	for _, in := range v.Instruments {
		if in.ID == "ins-ot-a" {
			t.Error("an instrument at a hidden place is shown")
		}
	}
}
