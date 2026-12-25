package events

import (
	"encoding/json"
	"math"
	"testing"
	"time"
)

func TestMagnitudeReviewCheck(t *testing.T) {
	at := time.Date(2026, 11, 28, 1, 0, 0, 0, time.UTC)
	ml := 2.1
	ok := MagnitudeReview{BasedOnVersion: 1,
		Amplitudes: []Amplitude{{SID: "FDSN:XX_STN01_00_H_H_E", Type: "AML", Value: 0.8, Unit: "mm", Begin: at, End: at.Add(time.Second),
			Method: "wa-zp-manual-v1", MagnitudeType: "ML", StationMagnitude: &ml}},
		Magnitudes: []MagnitudeEntry{{Type: "ML", Value: 2.1, Method: "ML-wa-manual-v1", StationCount: 1}}, Preferred: "ML"}
	if err := ok.check(); err != nil {
		t.Fatal(err)
	}
	if ok.Amplitudes[0].EvaluationMode != "manual" || ok.Magnitudes[0].EvaluationMode != "manual" {
		t.Fatal("an analyst's values are manual")
	}
	bad := []func(m *MagnitudeReview){
		func(m *MagnitudeReview) { m.Amplitudes[0].Type = "Amax" },
		func(m *MagnitudeReview) { m.Amplitudes[0].SID = "STN01" },
		func(m *MagnitudeReview) { m.Amplitudes[0].Value = math.NaN() },
		func(m *MagnitudeReview) { m.Amplitudes[0].End = at.Add(-time.Second) },
		func(m *MagnitudeReview) { m.Amplitudes = append(m.Amplitudes, m.Amplitudes[0]) },
		func(m *MagnitudeReview) { v := 11.0; m.Amplitudes[0].StationMagnitude = &v },
		func(m *MagnitudeReview) { m.Preferred = "Md" },
		func(m *MagnitudeReview) { m.Magnitudes[0].Value = 12 },
	}
	for i, f := range bad {
		var m MagnitudeReview
		b, _ := json.Marshal(ok)
		_ = json.Unmarshal(b, &m)
		f(&m)
		if err := m.check(); err == nil {
			t.Errorf("case %d: accepted", i)
		}
	}
}

func TestPickFrom(t *testing.T) {
	gs := []MagnitudeEntry{{Type: "Md", Value: 1}, {Type: "ML", Value: 2}}
	if g := pickFrom(gs, "", []string{"ML", "Md"}); g.Type != "ML" {
		t.Fatalf("by order: %v", g)
	}
	if g := pickFrom(gs, "Md", []string{"ML", "Md"}); g.Type != "Md" {
		t.Fatalf("wanted: %v", g)
	}
	if g := pickFrom(gs, "", nil); g.Type != "Md" {
		t.Fatalf("first: %v", g)
	}
	if e := energyJoules(2); math.Abs(math.Log10(e)-(11.8+3-7)) > 1e-9 {
		t.Fatalf("energy %g", e)
	}
}

func TestWoodAndersonSettings(t *testing.T) {
	doc, err := ValidateVolcanoSettings("volcano1", json.RawMessage(`{"display_name":"Volcano 1","timezone":"Asia/Jakarta","magnitude":{"streams":[],"types":[]}}`))
	if err != nil {
		t.Fatal(err)
	}
	var v Volcano
	_ = json.Unmarshal(doc, &v)
	if w := v.Magnitude.WA; w == nil || w.Amplitude != "zero-to-peak" || w.A != 1.11 || w.C != 0.591 {
		t.Fatalf("defaults: %+v", v.Magnitude.WA)
	}
	if _, err := ValidateVolcanoSettings("volcano1", json.RawMessage(`{"timezone":"UTC","magnitude":{"wa":{"amplitude":"rms"}}}`)); err == nil {
		t.Fatal("an unknown amplitude is refused")
	}
	if _, err := ValidateVolcanoSettings("volcano1", json.RawMessage(`{"timezone":"UTC","magnitude":{"wa":{"amplitude":"peak-to-peak","a":1,"b":0.002,"c":-0.5}}}`)); err != nil {
		t.Fatal(err)
	}
}

func TestUncertainPolarity(t *testing.T) {
	types := map[string]bool{"VTA": true}
	vs := map[string]Volcano{"volcano1": {ID: "volcano1"}}
	in := Input{Volcano: "volcano1", Time: "2026-11-28T01:00:00Z", DurationS: 10, Type: "VTA",
		Picks: []Pick{{SID: "FDSN:XX_STN01_00_H_H_Z", Phase: "P", Time: time.Date(2026, 11, 28, 1, 0, 1, 0, time.UTC), Polarity: "uncertain"}}}
	if _, err := in.check(types, vs, "user:ana"); err != nil {
		t.Fatal(err)
	}
	in.Picks[0].Polarity = "sideways"
	if _, err := in.check(types, vs, "user:ana"); err == nil {
		t.Fatal("an unknown polarity is refused")
	}
}

// An analyst's magnitude beside the application's: kept when it measures again, preferred, and only for those
// who may edit the event.
func TestMagnitudeReview(t *testing.T) {
	e := setup(t)
	code, _, b := e.do("POST", "/v1/events", analyst, input("2026-11-28T01:00:00Z", "VTA"))
	ev := e.event(b)
	if code != 201 {
		t.Fatalf("create %d %s", code, b)
	}
	path := "/v1/events/" + ev.ID
	meas := map[string]any{"based_on_version": 1, "amplitudes": []map[string]any{{"sid": "FDSN:XX_STN01_00_H_H_Z", "type": "Amax",
		"value": 3.1, "unit": "um", "begin": "2026-11-28T01:00:00Z", "end": "2026-11-28T01:00:20Z", "method": "disp-amax-v1"}},
		"magnitudes": []map[string]any{{"type": "ML", "value": 1.8, "method": "ML-amax-v1", "station_count": 1}}}
	if code, _, b := e.do("PUT", path+"/measurements", magApp, meas); code != 200 {
		t.Fatalf("measure %d %s", code, b)
	}
	review := map[string]any{"based_on_version": 1, "preferred": "ML",
		"amplitudes": []map[string]any{{"sid": "FDSN:XX_STN01_00_H_H_E", "type": "AML", "value": 0.9, "unit": "mm",
			"begin": "2026-11-28T01:00:02Z", "end": "2026-11-28T01:00:02.2Z", "method": "wa-zp-manual-v1", "magnitude_type": "ML",
			"station_magnitude": 2.2}},
		"magnitudes": []map[string]any{{"type": "ML", "value": 2.2, "method": "ML-wa-manual-v1", "station_count": 1}}}
	if code, _, _ := e.do("PUT", path+"/magnitude", viewer, review); code != 403 {
		t.Fatalf("a viewer cannot review: %d", code)
	}
	code, _, b = e.do("PUT", path+"/magnitude", analyst, review)
	got := e.event(b)
	if code != 200 || got.Version != 1 || got.Magnitude == nil || *got.Magnitude != 2.2 || got.MagnitudeMethod != "ML-wa-manual-v1" ||
		len(got.Amplitudes) != 2 || len(got.Magnitudes) != 2 {
		t.Fatalf("review %d %s", code, b)
	}
	if code, _, b := e.do("PUT", path+"/measurements", magApp, meas); code != 200 || len(e.event(b).Amplitudes) != 2 ||
		*e.event(b).Magnitude != 2.2 {
		t.Fatalf("measuring again keeps the analyst's: %d %s", code, b)
	}
	review["based_on_version"] = 0
	if code, _, _ := e.do("PUT", path+"/magnitude", analyst, review); code != 409 {
		t.Fatalf("an older version: %d", code)
	}
	clear := map[string]any{"based_on_version": 1, "amplitudes": []any{}, "magnitudes": []any{}}
	code, _, b = e.do("PUT", path+"/magnitude", analyst, clear)
	if got := e.event(b); code != 200 || *got.Magnitude != 1.8 || len(got.Amplitudes) != 1 {
		t.Fatalf("clearing returns to the application's: %d %s", code, b)
	}
}
