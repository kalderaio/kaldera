package events

import (
	"encoding/json"
	"strings"
	"testing"
)

func mechanismBody(version int) map[string]any {
	return map[string]any{"based_on_version": version, "mechanism": map[string]any{
		"nodal_plane_1": map[string]any{"strike": 120, "dip": 60, "rake": -90}, "nodal_plane_2": map[string]any{"strike": 300, "dip": 30, "rake": -90},
		"p_axis": map[string]any{"trend": 30, "plunge": 75}, "t_axis": map[string]any{"trend": 210, "plunge": 15},
		"station_polarity_count": 6, "misfit": 0, "station_distribution_ratio": 0.5, "plane_uncertainty_deg": 10, "quality": "A",
		"method": "first-motion-grid-v1", "origin_method": "manual-picker", "author": "someone else"}}
}

func TestMechanismReviewCheck(t *testing.T) {
	bad := []func(f map[string]any){
		func(f map[string]any) { f["nodal_plane_1"] = map[string]any{"strike": 400, "dip": 60, "rake": 0} },
		func(f map[string]any) { f["nodal_plane_2"] = map[string]any{"strike": 10, "dip": 95, "rake": 0} },
		func(f map[string]any) { f["preferred_plane"] = 3 },
		func(f map[string]any) { f["station_polarity_count"] = 2 },
		func(f map[string]any) { f["misfit"] = 1.5 },
		func(f map[string]any) { f["quality"] = "E" },
		func(f map[string]any) { f["method"] = "" },
		func(f map[string]any) { f["p_axis"] = map[string]any{"trend": 10, "plunge": -5} },
	}
	for i, change := range bad {
		body := mechanismBody(1)
		change(body["mechanism"].(map[string]any))
		var m MechanismReview
		b, _ := json.Marshal(body)
		_ = json.Unmarshal(b, &m)
		if err := m.check(); err == nil {
			t.Errorf("case %d: accepted", i)
		}
	}
	var ok MechanismReview
	b, _ := json.Marshal(mechanismBody(1))
	_ = json.Unmarshal(b, &ok)
	if err := ok.check(); err != nil {
		t.Fatal(err)
	}
}

// An analyst's focal mechanism: saved with the event without changing its version, refused to a viewer and on a
// stale version, exported in QuakeML and cleared.
func TestMechanismReview(t *testing.T) {
	e := setup(t)
	code, _, b := e.do("POST", "/v1/events", analyst, input("2026-11-28T01:00:00Z", "VTA"))
	ev := e.event(b)
	if code != 201 {
		t.Fatalf("create %d %s", code, b)
	}
	path := "/v1/events/" + ev.ID
	if code, _, _ := e.do("PUT", path+"/mechanism", viewer, mechanismBody(1)); code != 403 {
		t.Fatalf("a viewer saves a mechanism: %d", code)
	}
	if code, _, _ := e.do("PUT", path+"/mechanism", analyst, mechanismBody(0)); code != 409 {
		t.Fatalf("an older version: %d", code)
	}
	code, _, b = e.do("PUT", path+"/mechanism", analyst, mechanismBody(1))
	got := e.event(b)
	if code != 200 || got.Version != 1 || got.FocalMechanism == nil || got.FocalMechanism.NodalPlane2.Strike != 300 ||
		got.FocalMechanism.EvaluationMode != "manual" || got.FocalMechanism.Author == "someone else" || got.FocalMechanism.CreatedAt.IsZero() {
		t.Fatalf("save %d %s", code, b)
	}
	_, _, doc := e.do("GET", path+"/quakeml", viewer, nil)
	if !strings.Contains(string(doc), "<nodalPlane2><strike><value>300</value>") || !strings.Contains(string(doc), "<preferredFocalMechanismID>") {
		t.Fatalf("QuakeML without the mechanism:\n%s", doc)
	}
	code, _, b = e.do("PUT", path+"/mechanism", analyst, map[string]any{"based_on_version": 1, "mechanism": nil})
	if got := e.event(b); code != 200 || got.FocalMechanism != nil {
		t.Fatalf("clear %d %s", code, b)
	}
}
