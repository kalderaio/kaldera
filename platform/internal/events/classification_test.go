package events

// Suggested types, several magnitudes and catalogue statistics, against PostgreSQL.

import (
	"encoding/json"
	"encoding/xml"
	"fmt"
	"math"
	"strings"
	"testing"
	"time"
)

const classifier = "classifier-0000000"

func TestClassification(t *testing.T) {
	e := setup(t)
	_, _, b := e.do("POST", "/v1/events", analyst, input("2026-11-28T01:00:00Z", "AUTO"))
	ev := e.event(b)
	path := "/v1/events/" + ev.ID + "/classification"
	body := map[string]any{"based_on_version": 1, "suggested_type": "VTA", "confidence": 0.82,
		"probabilities": map[string]float64{"VTA": 0.82, "LF": 0.18}, "signal_class": "vt",
		"features": map[string]float64{"peak_hz": 7.5, "duration_s": 12}, "method": "rules", "model": ""}

	if code, _, _ := e.do("PUT", path, magApp, body); code != 403 {
		t.Fatalf("the magnitude application cannot classify: %d", code)
	}
	bad := map[string]any{}
	for k, v := range body {
		bad[k] = v
	}
	bad["suggested_type"] = "BOGUS"
	if code, _, _ := e.do("PUT", path, classifier, bad); code != 400 {
		t.Fatalf("unknown suggested type: %d", code)
	}
	code, _, b := e.do("PUT", path, classifier, body)
	got := e.event(b)
	if code != 200 || got.Type != "AUTO" || got.Version != 1 || got.Classification == nil ||
		got.Classification.SuggestedType != "VTA" || got.Classification.Features["peak_hz"] != 7.5 || got.Classification.At.IsZero() {
		t.Fatalf("classify %d %s", code, b)
	}
	_, _, b = e.do("GET", "/v1/events/"+ev.ID, viewer, nil)
	if g := e.event(b); g.Classification == nil || g.Classification.BasedOnVersion != 1 || g.Type != "AUTO" {
		t.Fatalf("get %s", b)
	}

	e.do("PUT", "/v1/events/"+ev.ID, analyst, input("2026-11-28T01:00:00Z", "LF"), "If-Match", `"1"`)
	if code, _, _ := e.do("PUT", path, classifier, body); code != 409 {
		t.Fatalf("a classification of an older version: %d", code)
	}
	_, _, b = e.do("GET", "/v1/events/"+ev.ID+"/revisions", viewer, nil)
	var revs struct{ Revisions []Revision }
	json.Unmarshal(b, &revs)
	actions := []string{}
	for _, r := range revs.Revisions {
		actions = append(actions, r.Action+fmt.Sprint(r.Version))
	}
	if strings.Join(actions, ",") != "create1,classify1,update2" {
		t.Fatalf("revisions: %v", actions)
	}
}

func TestMagnitudes(t *testing.T) {
	e := setup(t)
	_, _, b := e.do("POST", "/v1/events", analyst, input("2026-11-28T01:00:00Z", "VTA"))
	ev := e.event(b)
	path := "/v1/events/" + ev.ID + "/measurements"
	u := 0.2
	meas := map[string]any{"based_on_version": 1, "magnitudes": []MagnitudeEntry{
		{Type: "Md", Value: 1.4, Method: "md-v1", StationCount: 3, Uncertainty: &u}, {Type: "ML", Value: 1.7, Method: "ml-v1", StationCount: 2}}}
	code, _, b := e.do("PUT", path, magApp, meas)
	got := e.event(b)
	if code != 200 || got.Magnitude == nil || *got.Magnitude != 1.7 || got.MagnitudeType != "ML" || got.MagnitudeMethod != "ml-v1" ||
		len(got.Magnitudes) != 2 || *got.Magnitudes[0].Uncertainty != 0.2 {
		t.Fatalf("preferred by the volcano's order: %d %s", code, b)
	}
	meas["magnitudes"] = []map[string]any{{"type": "M L", "value": 1}}
	if code, _, _ := e.do("PUT", path, magApp, meas); code != 400 {
		t.Fatalf("a bad magnitude type: %d", code)
	}

	_, _, b = e.do("GET", "/v1/events/"+ev.ID+"/quakeml", viewer, nil)
	var doc struct {
		Event struct {
			Mags []struct {
				ID   string  `xml:"publicID,attr"`
				Type string  `xml:"type"`
				Mag  float64 `xml:"mag>value"`
			} `xml:"magnitude"`
			Preferred string `xml:"preferredMagnitudeID"`
		} `xml:"eventParameters>event"`
	}
	if err := xml.Unmarshal(b, &doc); err != nil || len(doc.Event.Mags) != 2 || doc.Event.Preferred != "smi:id.test/magnitude/"+ev.ID {
		t.Fatalf("quakeml magnitudes: %v %+v", err, doc)
	}
	for _, m := range doc.Event.Mags {
		if (m.ID == doc.Event.Preferred) != (m.Type == "ML") {
			t.Fatalf("the preferred is ML: %+v", doc.Event.Mags)
		}
	}

	// Moving the window clears them, as it clears the preferred magnitude.
	_, _, b = e.do("PUT", "/v1/events/"+ev.ID, analyst, input("2026-11-28T01:00:05Z", "VTA"), "If-Match", `"1"`)
	if g := e.event(b); g.Magnitude != nil || len(g.Magnitudes) != 0 || g.Magnitudes == nil {
		t.Fatalf("cleared: %s", b)
	}
}

func TestStatisticsEndpoint(t *testing.T) {
	e := setup(t)
	t0 := time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)
	for i, m := range []float64{1.0, 1.0, 1.1, 1.3, 1.6} {
		at := t0.Add(time.Duration(i) * time.Hour).Format(time.RFC3339)
		typ := "VTA"
		if i == 4 {
			typ = "LF"
		}
		_, _, b := e.do("POST", "/v1/events", analyst, input(at, typ))
		ev := e.event(b)
		meas := map[string]any{"based_on_version": 1, "magnitudes": []MagnitudeEntry{{Type: "Md", Value: m}}}
		if code, _, b := e.do("PUT", "/v1/events/"+ev.ID+"/measurements", magApp, meas); code != 200 {
			t.Fatalf("%d %s", code, b)
		}
	}
	q := "/v1/seismicity/statistics?start=2026-11-01T00:00:00Z&end=2026-11-02T00:00:00Z"
	code, _, b := e.do("GET", q+"&magnitude_type=Md", viewer, nil)
	var st Statistics
	json.Unmarshal(b, &st)
	if code != 200 || st.Count != 5 || st.MagnitudeType != "Md" || st.B != nil || st.Mc == nil || *st.Mc != 1.2 || st.NAboveMc != 2 ||
		st.Reason == "" || len(st.FMD.Bins) != 7 || st.FMD.Cumulative[0] != 5 || len(st.Energy.Times) != 5 ||
		math.Abs(st.Energy.CumulativeJ["VTA"][4]-(energyJoules(1.0)*2+energyJoules(1.1)+energyJoules(1.3))) > 1 ||
		math.Abs(st.Energy.CumulativeJ["LF"][4]-energyJoules(1.6)) > 1 {
		t.Fatalf("%d %s", code, b)
	}
	code, _, b = e.do("GET", q+"&type=LF", viewer, nil)
	json.Unmarshal(b, &st)
	if code != 200 || st.MagnitudeType != "ML" || st.Count != 0 || st.Mc != nil || len(st.Energy.Times) != 1 {
		t.Fatalf("the volcano's first preference, filtered by type: %d %s", code, b)
	}
	code, _, b = e.do("GET", q+"&type=VTA&type=LF&magnitude_type=Md", viewer, nil)
	json.Unmarshal(b, &st)
	if code != 200 || st.Count != 5 {
		t.Fatalf("repeated type: %d %s", code, b)
	}
	if code, _, _ := e.do("GET", q+"&window=5", viewer, nil); code != 400 {
		t.Fatalf("window too small: %d", code)
	}
}
