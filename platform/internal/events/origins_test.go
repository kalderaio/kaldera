package events

// Hypocentres.

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"
)

func TestOrigins(t *testing.T) {
	e := setup(t)
	in := input("2026-11-28T01:00:00Z", "VTB")
	in["picks"] = []map[string]any{
		{"sid": "FDSN:XX_ST01_00_H_H_Z", "phase": "P", "time": "2026-11-28T01:00:00.5Z"},
		{"sid": "FDSN:XX_ST01_00_H_H_Z", "phase": "S", "time": "2026-11-28T01:00:01.2Z"},
		{"sid": "FDSN:XX_ST02_00_H_H_Z", "phase": "P", "time": "2026-11-28T01:00:00.7Z"}}
	_, _, b := e.do("POST", "/v1/events", analyst, in)
	ev := e.event(b)
	if ev.Origin != nil {
		t.Fatal("a new event has no origin")
	}
	f := func(v float64) *float64 { return &v }
	loc := Location{BasedOnVersion: 1, Origin: Origin{Method: "grid-l2-homogeneous-v1", Time: time.Date(2026, 11, 28, 0, 59, 59, 800e6, time.UTC),
		Latitude: -7.541, Longitude: 100.446, DepthKm: 1.2, SemiMajorKm: f(0.4), SemiMinorKm: f(0.2), AzimuthDeg: f(30),
		DepthUncertaintyKm: f(0.5), TimeUncertaintyS: f(0.05), RMSS: f(0.03), AzimuthalGapDeg: f(120), UsedPhaseCount: 3,
		UsedStationCount: 2, MinDistanceKm: f(0.9), EarthModel: "homogeneous vp 2.5 vp/vs 1.73"},
		Arrivals: []Arrival{{SID: "FDSN:XX_ST01_00_H_H_Z", Phase: "P", ResidualS: 0.02, DistanceKm: 0.9, AzimuthDeg: 200, Weight: 1},
			{SID: "FDSN:XX_ST01_00_H_H_Z", Phase: "S", ResidualS: -0.04, DistanceKm: 0.9, AzimuthDeg: 200, Weight: 0.5}}}
	path := "/v1/events/" + ev.ID + "/origin"
	if code, _, _ := e.do("PUT", path, analyst, loc); code != 403 {
		t.Fatalf("only the locator may write origins: %d", code)
	}
	stale := loc
	stale.BasedOnVersion = 7
	if code, _, _ := e.do("PUT", path, "locator-0000000000", stale); code != 409 {
		t.Fatalf("an origin for an older version: %d", code)
	}
	bad := loc
	bad.Origin.Latitude = 95
	if code, _, _ := e.do("PUT", path, "locator-0000000000", bad); code != 400 {
		t.Fatalf("out of range: %d", code)
	}
	code, _, b := e.do("PUT", path, "locator-0000000000", loc)
	got := e.event(b)
	if code != 200 || got.Origin == nil || got.Origin.DepthKm != 1.2 || len(got.Origin.Arrivals) != 2 || got.Version != 1 ||
		got.Origin.Author != "locator" || got.Origin.EvaluationMode != "automatic" {
		t.Fatalf("located: %d %s", code, b)
	}

	// The hypocentre list, and QuakeML with the origin (station magnitudes now refer to it).
	_, _, b = e.do("GET", "/v1/hypocenters?start=2026-11-28T00:00:00Z&end=2026-11-29T00:00:00Z", viewer, nil)
	var hs struct{ Rows []Hypocenter }
	json.Unmarshal(b, &hs)
	if len(hs.Rows) != 1 || hs.Rows[0].ID != ev.ID || hs.Rows[0].DepthKm != 1.2 || *hs.Rows[0].SemiMajorKm != 0.4 {
		t.Fatalf("hypocenters: %s", b)
	}
	e.do("PUT", "/v1/events/"+ev.ID+"/measurements", magApp, map[string]any{"based_on_version": 1, "origin_id": got.Origin.ID,
		"magnitudes": []MagnitudeEntry{{Type: "ML", Value: 1.9, Method: "ML-amax-v1"}},
		"amplitudes": []map[string]any{{"sid": "FDSN:XX_ST01_00_H_H_Z", "type": "Amax", "value": 3.1, "unit": "um",
			"begin": "2026-11-28T01:00:00Z", "end": "2026-11-28T01:00:20Z", "method": "disp-amax-v1"}}})
	_, _, b = e.do("GET", "/v1/events/"+ev.ID+"/quakeml", viewer, nil)
	for _, want := range []string{"<origin ", "<depth><value>1200</value><uncertainty>500</uncertainty></depth>",
		"<arrival ", "<stationMagnitude ", "<originID>", "<preferredOriginID>", "<maxHorizontalUncertainty>400<"} {
		if !strings.Contains(string(b), want) {
			t.Fatalf("QuakeML lacks %s:\n%s", want, b)
		}
	}
	if os.Getenv("QUAKEML_OUT") != "" {
		os.WriteFile(os.Getenv("QUAKEML_OUT"), b, 0o644)
	}

	// Every origin is kept: changing the picks leaves the locator's origin as history until it locates again.
	note := input("2026-11-28T01:00:00Z", "VTB")
	note["picks"] = in["picks"]
	note["note"] = "checked"
	_, _, b = e.do("PUT", "/v1/events/"+ev.ID, analyst, note, "If-Match", `"1"`)
	if e.event(b).Origin == nil {
		t.Fatal("a note does not move the event")
	}
	moved := input("2026-11-28T01:00:00Z", "VTB")
	moved["picks"] = in["picks"].([]map[string]any)[:2]
	_, _, b = e.do("PUT", "/v1/events/"+ev.ID, analyst, moved, "If-Match", `"2"`)
	if got := e.event(b); got.Origin == nil || len(got.Origins) != 1 || got.Origin.BasedOnVersion != 1 {
		t.Fatalf("different picks keep the origin as history: %s", b)
	}
}

func TestOriginPreference(t *testing.T) {
	e := setup(t)
	_, _, b := e.do("POST", "/v1/events", analyst, input("2026-11-28T02:00:00Z", "VTA"))
	ev := e.event(b)
	path := "/v1/events/" + ev.ID + "/origin"
	put := func(method, mode string, depth float64) {
		t.Helper()
		loc := Location{BasedOnVersion: 1, Origin: Origin{Method: method, EvaluationMode: mode, Time: time.Date(2026, 11, 28, 2, 0, 0, 0, time.UTC),
			Latitude: -7.54, Longitude: 100.44, DepthKm: depth}}
		who := "locator-0000000000"
		if mode == "manual" {
			who = analyst
		}
		if code, _, b := e.do("PUT", path, who, loc); code != 200 {
			t.Fatalf("%s: %d %s", method, code, b)
		}
	}
	preferred := func() string {
		_, _, b := e.do("GET", "/v1/events/"+ev.ID, viewer, nil)
		return e.event(b).Origin.Method
	}
	// Written newest last, against the default order: relocated, absolute, homogeneous.
	put("growclust-generic-v1", "", 1.1)
	put("nonlinloc-generic-v1", "", 1.5)
	put("grid-l2-homogeneous-v1", "", 2.0)
	if m := preferred(); m != "growclust-generic-v1" {
		t.Fatalf("relocated is preferred by default, got %s", m)
	}
	put("manual-analyst-v1", "manual", 0.9)
	if m := preferred(); m != "manual-analyst-v1" {
		t.Fatalf("a manual origin always wins, got %s", m)
	}

	_, _, b = e.do("GET", "/v1/events/"+ev.ID, viewer, nil)
	got := e.event(b)
	var methods []string
	for _, o := range got.Origins {
		methods = append(methods, o.Method)
	}
	if strings.Join(methods, ",") != "manual-analyst-v1,grid-l2-homogeneous-v1,nonlinloc-generic-v1,growclust-generic-v1" ||
		got.Origin.ID != got.Origins[0].ID || len(got.Origins[0].Arrivals) != 0 || got.PreferredOriginID != got.Origin.ID ||
		!got.Origins[0].Preferred || got.Origins[1].Preferred || got.Origins[3].Kind != "relocated" {
		t.Fatalf("origins, preferred first then newest: %v", methods)
	}

	q := "/v1/hypocenters?start=2026-11-28T00:00:00Z&end=2026-11-29T00:00:00Z"
	for kind, want := range map[string]string{"": "manual-analyst-v1", "preferred": "manual-analyst-v1", "absolute": "nonlinloc-generic-v1",
		"relocated": "growclust-generic-v1", "homogeneous": "grid-l2-homogeneous-v1"} {
		var hs struct{ Rows []Hypocenter }
		_, _, b := e.do("GET", q+"&origin="+kind, viewer, nil)
		json.Unmarshal(b, &hs)
		if len(hs.Rows) != 1 || hs.Rows[0].Method != want || hs.Rows[0].Preferred != (want == "manual-analyst-v1") {
			t.Fatalf("hypocenters origin=%s: %s", kind, b)
		}
	}
	var hs struct{ Rows []Hypocenter }
	_, _, b = e.do("GET", q+"&origins=all", viewer, nil)
	json.Unmarshal(b, &hs)
	if len(hs.Rows) != 4 || !hs.Rows[0].Preferred || hs.Rows[1].Preferred || hs.Rows[1].Method != "growclust-generic-v1" ||
		hs.Rows[0].EvaluationMode != "manual" || hs.Rows[1].CreatedAt.IsZero() {
		t.Fatalf("hypocenters origins=all: %s", b)
	}
	for _, bad := range []string{"&origin=best", "&origins=some"} {
		if code, _, _ := e.do("GET", q+bad, viewer, nil); code != 400 {
			t.Fatalf("%s: %d", bad, code)
		}
	}

	// A volcano preferring absolute locations over relocations; manual still first.
	cfg := testConfig()
	cfg.Volcanoes[0].Location = &LocationSettings{Preference: []string{"absolute", "relocated", "homogeneous"}}
	cfg.Volcanoes[0].Location.Summit.Lat, cfg.Volcanoes[0].Location.Summit.Lon = -7.54, 100.44
	if err := cfg.resolve(); err != nil {
		t.Fatal(err)
	}
	PreferOrigins(cfg)
	t.Cleanup(func() { PreferOrigins(e.cfg) })
	if m := preferred(); m != "manual-analyst-v1" {
		t.Fatalf("manual first whatever the order, got %s", m)
	}
	// Back to the rule: with this order the next location prefers the absolute origin once the manual one is gone.
	put("nonlinloc-generic-v1", "", 1.4)
	if m := preferred(); m != "manual-analyst-v1" {
		t.Fatalf("manual still first, got %s", m)
	}
}

func TestManualOrigin(t *testing.T) {
	e := setup(t)
	_, _, b := e.do("POST", "/v1/events", analyst, input("2026-11-28T03:00:00Z", "VTA"))
	ev := e.event(b)
	path := "/v1/events/" + ev.ID + "/origin"
	at := time.Date(2026, 11, 28, 3, 0, 0, 0, time.UTC)
	auto := Location{BasedOnVersion: 1, Origin: Origin{Method: "nonlinloc-generic-v1", Time: at, Latitude: -7.54, Longitude: 100.44, DepthKm: 2}}
	if code, _, b := e.do("PUT", path, "locator-0000000000", auto); code != 200 {
		t.Fatalf("automatic: %d %s", code, b)
	}
	manual := Location{BasedOnVersion: 1, Origin: Origin{Method: "manual-nonlinloc-generic-v1", EvaluationMode: "manual", Time: at,
		Latitude: -7.541, Longitude: 100.441, DepthKm: 1.5, DepthType: "operator assigned",
		Options: json.RawMessage(`{"model":"generic","depth_km":1.5,"weights":[{"sid":"FDSN:XX_ST01_00_H_H_Z","phase":"S","weight":0}]}`)}}
	if code, _, _ := e.do("PUT", path, "locator-0000000000", manual); code != 403 {
		t.Fatalf("the locator does not write an analyst's origin: %d", code)
	}
	if code, _, _ := e.do("PUT", path, viewer, manual); code != 403 {
		t.Fatalf("a viewer may not: %d", code)
	}
	for name, bad := range map[string]func(*Location){
		"manual without the prefix":  func(l *Location) { l.Origin.Method = "nonlinloc-generic-v1" },
		"automatic with the prefix":  func(l *Location) { l.Origin.EvaluationMode = "automatic" },
		"options that are no object": func(l *Location) { l.Origin.Options = json.RawMessage(`[1]`) },
	} {
		l := manual
		bad(&l)
		if code, _, _ := e.do("PUT", path, analyst, l); code != 400 {
			t.Fatalf("%s: %d", name, code)
		}
	}
	code, _, b := e.do("PUT", path, analyst, manual)
	got := e.event(b)
	if code != 200 || got.Origin == nil || got.Origin.Method != "manual-nonlinloc-generic-v1" || len(got.Origins) != 2 ||
		!strings.Contains(string(got.Origin.Options), `"depth_km":1.5`) || got.Origin.DepthType != "operator assigned" {
		t.Fatalf("an analyst's origin, preferred, with its options: %d %s", code, b)
	}
	again := manual
	again.Origin.Method, again.Origin.DepthKm = "manual-grid-l2-homogeneous-v1", 1.8
	_, _, b = e.do("PUT", path, analyst, again)
	if got := e.event(b); len(got.Origins) != 3 || got.Origin.Method != "manual-grid-l2-homogeneous-v1" ||
		got.Origins[1].Method != "manual-nonlinloc-generic-v1" || got.Origins[2].Method != "nonlinloc-generic-v1" {
		t.Fatalf("a new analyst's origin is preferred, the earlier ones stay: %s", b)
	}
}
