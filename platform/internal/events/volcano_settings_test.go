package events

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/openkaldera/kaldera/platform/internal/settingsdoc"
)

func TestSeedFilesValidate(t *testing.T) {
	// A new installation starts without volcanoes: the console's setup adds the first.
	for path, seeded := range map[string]bool{"../../../deploy/local/config/events.json": true, "../../../deploy/k8s/base/events/events.json": false} {
		s, err := NewSettings(context.Background(), settingsdoc.New(&settingsdoc.File{}), settingsdoc.New(&settingsdoc.File{}))
		if err != nil {
			t.Fatal(err)
		}
		if ok, err := s.Seed(context.Background(), path); err != nil || ok != seeded {
			t.Fatalf("%s: %v %v", path, ok, err)
		}
		if n := len(s.Config().Volcanoes); (n > 0) != seeded {
			t.Fatalf("%s: %d volcanoes", path, n)
		}
	}
}

func TestValidateVolcanoSettings(t *testing.T) {
	ok := `{"display_name":"V","timezone":"UTC","magnitude":{"streams":[],"types":[]},"alerts":{"rules":[]},
		"stations":["XX.A","XX.B","XX.C"],"detector":{"enabled":true},"spectral":{"enabled":true}}`
	out, err := ValidateVolcanoSettings("v1", json.RawMessage(ok))
	if err != nil {
		t.Fatal(err)
	}
	var v Volcano
	_ = json.Unmarshal(out, &v)
	if v.ID != "" || v.Detector.Channel != "HHZ" || v.Detector.LTAS != 30 || v.Spectral.SSAM.Bands != 16 || v.Spectral.LagS != 120 {
		t.Fatalf("defaults: %s", out)
	}
	if out, err := ValidateVolcanoSettings("v1", json.RawMessage(`{"timezone":"UTC","waveforms":{"mains_hz":50}}`)); err != nil {
		t.Fatal(err)
	} else if v = (Volcano{}); json.Unmarshal(out, &v) != nil || v.Waveforms == nil || v.Waveforms.MainsHz != 50 {
		t.Fatalf("waveforms: %s", out)
	}
	ml := func(d string) (*MLDistance, error) {
		out, err := ValidateVolcanoSettings("v1", json.RawMessage(`{"timezone":"UTC","magnitude":{"ml_distance":`+d+`}}`))
		v := Volcano{}
		if err == nil {
			err = json.Unmarshal(out, &v)
		}
		return v.Magnitude.MLDistance, err
	}
	if d, err := ml(`{"a":1.6}`); err != nil || d == nil || *d != (MLDistance{A: 1.6}) {
		t.Fatalf("ml_distance: %v %v", d, err)
	}
	if d, err := ml(`{}`); err != nil || d != nil {
		t.Fatalf("an empty ml_distance is no correction: %v %v", d, err)
	}
	if _, err := ml(`{"a":-1}`); err == nil {
		t.Fatal("a negative ml_distance was accepted")
	}
	sim := `{"timezone":"UTC","stations":["XX.A","XX.B","XX.C"],"similarity":{"enabled":true,"stations":["XX.A","XX.B"]}}`
	out, err = ValidateVolcanoSettings("v1", json.RawMessage(sim))
	if err != nil {
		t.Fatal(err)
	}
	v = Volcano{}
	_ = json.Unmarshal(out, &v)
	if s := v.Similarity; s.Channel != "HHZ" || s.BandHz != [2]float64{2, 10} || s.CCThreshold != 0.8 || s.Match.MADMultiplier != 9 || s.Match.MinStations != 2 || s.Alarm.Factor != 4 {
		t.Fatalf("similarity defaults: %s", out)
	}
	out, err = ValidateVolcanoSettings("v1", json.RawMessage(`{"timezone":"UTC","detector":{"channel":"HHZ,EHZ","split_ratio":5},"rsam":{"input_channel":"HHZ,EHZ,BHZ"}}`))
	if err != nil {
		t.Fatal(err)
	}
	v = Volcano{}
	_ = json.Unmarshal(out, &v)
	if v.Detector.Channel != "HHZ,EHZ" || v.Detector.MergeS != 15 || v.Detector.SplitRatio != 5 || v.RSAM.InputChannel != "HHZ,EHZ,BHZ" {
		t.Fatalf("mixed channels: %s", out)
	}
	asl := `{"timezone":"UTC","stations":["XX.A","XX.B","XX.C","XX.D"],"location":{"summit":{"lat":-7.54,"lon":100.44},"preference":[]},"asl":{"enabled":true,"site_factors":{"XX.A":1.5}}}`
	out, err = ValidateVolcanoSettings("v1", json.RawMessage(asl))
	if err != nil {
		t.Fatal(err)
	}
	v = Volcano{}
	_ = json.Unmarshal(out, &v)
	if a := v.ASL; a.Channel != "HHZ" || a.BandHz != [2]float64{5, 10} || a.Wave != "surface" || a.Q != 50 || a.Grid.SpacingM != 120 || len(a.Stations) != 4 || !*a.DR.Enabled || a.MinStations != 4 {
		t.Fatalf("asl defaults: %s", out)
	}
	for _, bad := range []string{
		`{"timezone":"UTC","stations":["XX.A","XX.B","XX.C","XX.D"],"asl":{"enabled":true}}`,
		`{"timezone":"UTC","stations":["XX.A","XX.B","XX.C"],"location":{"summit":{"lat":-7.5,"lon":100.4},"preference":[]},"asl":{"enabled":true}}`,
		`{"timezone":"UTC","stations":["XX.A"],"asl":{"dr":{"enabled":false},"site_factors":{"XX.B":1}}}`,
		`{"timezone":"UTC","stations":["XX.A"],"asl":{"dr":{"enabled":false},"site_factors":{"XX.A":50}}}`,
		`{"timezone":"UTC","stations":["XX.A"],"asl":{"dr":{"enabled":false},"wave":"love"}}`,
		`{"timezone":"UTC","stations":["XX.A"],"asl":{"dr":{"enabled":false},"grid":{"half_width_km":50,"spacing_m":10}}}`,
		`{"timezone":"UTC","stations":["XX.A"],"similarity":{"enabled":true,"stations":["XX.B"]}}`,
		`{"timezone":"UTC","stations":["XX.A","XX.B"],"similarity":{"cc_threshold":0.3}}`,
		`{"timezone":"UTC","stations":["XX.A"],"similarity":{"enabled":true,"min_stations":2}}`,
		`{"timezone":"UTC","stations":["XX.A","XX.B"],"similarity":{"phase":"Q"}}`,
		`{"timezone":"Nowhere/City"}`,
		`{"timezone":"UTC","stations":["XX.A"],"detector":{"enabled":true}}`,
		`{"timezone":"UTC","detector":{"sta_s":40,"lta_s":30}}`,
		`{"timezone":"UTC","detector":{"merge_s":0.1}}`,
		`{"timezone":"UTC","detector":{"split_ratio":1}}`,
		`{"timezone":"UTC","detector":{"channel":"HHZ,"}}`,
		`{"timezone":"UTC","detector":{"channel":"?HZ"}}`,
		`{"timezone":"UTC","rsam":{"input_channel":"HHZ EHZ"}}`,
		`{"timezone":"UTC","spectral":{"fi":{"lower":[2,1],"upper":[10,20]}}}`,
		`{"timezone":"UTC","stations":["xx.a"]}`,
		`{"timezone":"UTC","alerts":{"webhook":"https://x","rules":[]}}`,
		`{"timezone":"UTC","typo":true}`,
		`{"timezone":"UTC","waveforms":{"mains_hz":120}}`,
		`{"timezone":"UTC","waveforms":{"mains_hz":-50}}`,
	} {
		if _, err := ValidateVolcanoSettings("v1", json.RawMessage(bad)); err == nil {
			t.Errorf("accepted %s", bad)
		}
	}
	if _, err := ValidateVolcanoSettings("Bad Id", json.RawMessage(ok)); err == nil {
		t.Error("accepted a bad id")
	}
}
