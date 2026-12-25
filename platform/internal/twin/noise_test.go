package twin

import (
	"encoding/json"
	"slices"
	"testing"
)

// QC's noise PSD reaches station health: the noisiest channel's height above the NLNM, and the psd flags as reasons.
func TestStationNoiseFromQC(t *testing.T) {
	f := newFakeSources()
	if err := json.Unmarshal([]byte(`{"streams":[
		{"sid":"FDSN:XX_ST01_00_H_H_Z","latency_p95":1,"noise":{"nlnm_distance_db":24.5}},
		{"sid":"FDSN:XX_ST01_00_H_H_N","latency_p95":1,"noise":{"nlnm_distance_db":31.2}},
		{"sid":"FDSN:XX_ST01_00_H_H_E","latency_p95":1,"noise":{"nlnm_distance_db":-18},
		 "flags":[{"kind":"psd-dead","severity":"fault","since":"2026-11-02T08:00:00Z","detail":"below the NLNM"}]}]}`), f.qc); err != nil {
		t.Fatal(err)
	}
	s := world(t, f).States["ST01"]
	if s.Metrics == nil || s.Metrics.NoiseDB == nil || *s.Metrics.NoiseDB != 31.2 {
		t.Fatalf("metrics %+v", s.Metrics)
	}
	if s.Condition != Degraded || !slices.Contains(s.Reasons, "qc:psd-dead") {
		t.Fatalf("%s %v", s.Condition, s.Reasons)
	}
	quiet := s
	m := *s.Metrics
	quiet.Metrics = &m
	m.NoiseDB = fptr(33)
	if significant(s, quiet) {
		t.Fatal("a 2 dB move is not a change")
	}
	m.NoiseDB = fptr(36)
	if !significant(s, quiet) {
		t.Fatal("a 5 dB move is a change")
	}
}
