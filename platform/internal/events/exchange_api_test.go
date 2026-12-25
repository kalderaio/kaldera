package events

// External catalogues, QuakeML import and the FDSN event service, through the API.

import (
	"encoding/json"
	"encoding/xml"
	"strings"
	"testing"
)

func TestExternalImport(t *testing.T) {
	e := setup(t)
	// A local event, located, to be matched; and the source agency's document, made by exporting it.
	_, _, b := e.do("POST", "/v1/events", analyst, input("2026-11-20T01:00:02Z", "TECT"))
	local := e.event(b)
	if code, _, b := e.do("PUT", "/v1/events/"+local.ID+"/origin", "locator-0000000000", map[string]any{"based_on_version": 1,
		"origin": map[string]any{"method": "homogeneous-v1", "time": "2026-11-20T01:00:00Z", "latitude": -7.8, "longitude": 100.3,
			"depth_km": 12}, "arrivals": []any{}}); code != 200 {
		t.Fatalf("%d %s", code, b)
	}
	_, _, doc := e.do("GET", "/v1/events/"+local.ID+"/quakeml", viewer, nil)

	ext := map[string]any{"id": "agency", "display_name": "Regional agency", "kind": "external", "volcanoes": []string{"volcano1"},
		"settings": map[string]any{"automatic": []string{}, "source": map[string]any{"agency": "AGENCY"}}}
	if code, _, b := e.do("POST", "/v1/catalogues", analyst, map[string]any{"id": "bad", "display_name": "x", "kind": "external"}); code != 400 {
		t.Fatalf("an external catalogue without a source: %d %s", code, b)
	}
	if code, _, b := e.do("POST", "/v1/catalogues", analyst, ext); code != 201 {
		t.Fatalf("%d %s", code, b)
	}
	in := input("2026-11-20T02:00:00Z", "TECT")
	in["catalogue"] = "agency"
	if code, _, _ := e.do("POST", "/v1/events", analyst, in); code != 400 {
		t.Fatalf("creating an event in an external catalogue: %d", code)
	}
	if code, _, _ := e.do("PUT", "/v1/catalogues/agency", analyst, map[string]any{"display_name": "x", "kind": "research"}); code != 400 {
		t.Fatalf("an external catalogue changes kind: %d", code)
	}

	req := map[string]any{"quakeml": string(doc), "file_name": "agency.xml", "volcano": "volcano1", "type": "TECT", "dry_run": true}
	if code, _, _ := e.do("POST", "/v1/catalogues/agency/import", viewer, req); code != 404 {
		t.Fatalf("an outsider imports: %d", code)
	}
	if code, _, _ := e.do("POST", "/v1/catalogues/main/import", seismo, req); code != 400 {
		t.Fatalf("importing into main: %d", code)
	}
	importPlan := func(dry bool, want int) ImportPlan {
		t.Helper()
		req["dry_run"] = dry
		code, _, b := e.do("POST", "/v1/catalogues/agency/import", analyst, req)
		if code != want {
			t.Fatalf("import %d %s", code, b)
		}
		var p ImportPlan
		json.Unmarshal(b, &p)
		return p
	}
	p := importPlan(true, 200)
	if p.Applied || p.Counts.New != 1 || p.Counts.Matched != 1 || p.Events[0].Match == nil || p.Events[0].Match.Right != local.ID ||
		len(p.Local) != 1 || p.URI != "agency.xml" {
		t.Fatalf("dry run: %+v", p)
	}
	if _, _, b := e.do("GET", "/v1/events?catalogue=agency&volcano=volcano1&start=2026-11-19T00:00:00Z&end=2026-11-21T00:00:00Z", analyst, nil); strings.Contains(string(b), "AGENCY") {
		t.Fatal("a dry run stored events")
	}
	p = importPlan(false, 200)
	if !p.Applied || p.Events[0].ID == "" {
		t.Fatalf("apply: %+v", p)
	}
	_, _, b = e.do("GET", "/v1/events/"+p.Events[0].ID, analyst, nil)
	got := e.event(b)
	if got.Catalogue != "agency" || got.Source == nil || got.Source.PublicID != "smi:id.test/event/"+local.ID || got.Source.URI != "agency.xml" ||
		got.Origin == nil || got.Origin.Latitude != -7.8 || got.Source.ImportedBy == "" {
		t.Fatalf("imported: %+v", got)
	}
	if again := importPlan(true, 200); again.Counts.Unchanged != 1 || again.Counts.New != 0 {
		t.Fatalf("re-import: %+v", again.Counts)
	}

	code, _, b := e.do("GET", "/v1/catalogues/agency/match?with=main&volcano=volcano1&start=2026-11-19T00:00:00Z&end=2026-11-21T00:00:00Z", viewer, nil)
	if code != 404 {
		t.Fatalf("matching a catalogue the caller cannot read: %d", code)
	}
	code, _, b = e.do("GET", "/v1/catalogues/agency/match?with=main&volcano=volcano1&start=2026-11-19T00:00:00Z&end=2026-11-21T00:00:00Z", analyst, nil)
	var m Matching
	json.Unmarshal(b, &m)
	if code != 200 || m.Counts.Both != 1 || len(m.Left) != 1 || len(m.Right) != 1 || *m.Summary.MedianDistanceKm != 0 {
		t.Fatalf("match %d %s", code, b)
	}

	// The FDSN event service: the main catalogue to its viewers, the external one to its members only.
	code, _, b = e.do("GET", "/fdsnws/event/1/query?starttime=2026-11-19&endtime=2026-11-21&includearrivals=true", viewer, nil)
	var qml struct {
		Events []struct {
			ID string `xml:"publicID,attr"`
		} `xml:"eventParameters>event"`
	}
	if err := xml.Unmarshal(b, &qml); code != 200 || err != nil || len(qml.Events) != 1 {
		t.Fatalf("fdsnws xml %d %s", code, b)
	}
	if code, _, _ := e.do("GET", "/fdsnws/event/1/query?catalog=agency&starttime=2026-11-19&endtime=2026-11-21", viewer, nil); code != 400 {
		t.Fatalf("an unreadable catalog: %d", code)
	}
	code, _, b = e.do("GET", "/fdsnws/event/1/query?catalog=agency&starttime=2026-11-19&endtime=2026-11-21&format=text", analyst, nil)
	if code != 200 || !strings.Contains(string(b), "|AGENCY|smi:id.test/event/"+local.ID+"|") {
		t.Fatalf("fdsnws text %d %s", code, b)
	}
	if code, _, _ := e.do("GET", "/fdsnws/event/1/query?starttime=2025-01-01&endtime=2025-01-02", viewer, nil); code != 204 {
		t.Fatalf("no data: %d", code)
	}
	if code, _, _ := e.do("GET", "/fdsnws/event/1/query?minlat=100", viewer, nil); code != 400 {
		t.Fatalf("bad parameter: %d", code)
	}
	if code, _, b := e.do("GET", "/fdsnws/event/1/query?eventid="+local.ID, viewer, nil); code != 200 || !strings.Contains(string(b), local.ID) {
		t.Fatalf("by id: %d", code)
	}
	if code, _, b := e.do("GET", "/fdsnws/event/1/version", "", nil); code != 200 || strings.TrimSpace(string(b)) != fdsnEventVersion {
		t.Fatalf("version %d %s", code, b)
	}
	if code, _, _ := e.do("GET", "/fdsnws/event/1/query", "", nil); code != 401 {
		t.Fatalf("anonymous query: %d", code)
	}
}
