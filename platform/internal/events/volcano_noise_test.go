package events

import (
	"encoding/json"
	"testing"
)

func TestNoiseSettings(t *testing.T) {
	doc := `{"timezone":"UTC","stations":["XX.A","XX.B"],"noise":{"enabled":true,"pairs":["XX.A-XX.B","XX.A"]}}`
	out, err := ValidateVolcanoSettings("v1", json.RawMessage(doc))
	if err != nil {
		t.Fatal(err)
	}
	var v Volcano
	_ = json.Unmarshal(out, &v)
	if n := v.Noise; n.Channel != "HHZ" || n.BandHz != [2]float64{0.5, 2} || n.StackDays != 5 || n.CodaS != [2]float64{5, 25} || n.LookbackDays != 30 {
		t.Fatalf("noise defaults: %s", out)
	}
	for _, bad := range []string{
		`{"timezone":"UTC","stations":["XX.A"],"noise":{"pairs":["XX.A-XX.C"]}}`,
		`{"timezone":"UTC","stations":["XX.A"],"noise":{"pairs":["XX.A-XX.A"]}}`,
		`{"timezone":"UTC","stations":["XX.A","XX.B"],"noise":{"pairs":["XX.A","XX.A"]}}`,
		`{"timezone":"UTC","stations":["XX.A"],"noise":{"enabled":true}}`,
		`{"timezone":"UTC","stations":["XX.A"],"noise":{"coda_s":[5,40]}}`,
		`{"timezone":"UTC","stations":["XX.A"],"noise":{"band_hz":[2,1]}}`,
	} {
		if _, err := ValidateVolcanoSettings("v1", json.RawMessage(bad)); err == nil {
			t.Errorf("accepted %s", bad)
		}
	}
}
