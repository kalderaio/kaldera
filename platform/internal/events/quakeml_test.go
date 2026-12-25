package events

// QuakeML export.

import (
	"encoding/xml"
	"os"
	"strings"
	"testing"
)

func TestQuakeML(t *testing.T) {
	e := setup(t)
	in := input("2026-11-28T01:00:00Z", "VTB")
	in["picks"] = []map[string]any{
		{"sid": "FDSN:XX_STN01_00_H_H_Z", "phase": "P", "time": "2026-11-28T01:00:00.5Z", "onset": "impulsive", "polarity": "up"},
		{"sid": "FDSN:XX_STN01_00_H_H_Z", "phase": "S", "time": "2026-11-28T01:00:02Z", "uncertainty_s": 0.1, "probability": 0.71}}
	in["note"] = "felt <in> the village & beyond"
	_, _, b := e.do("POST", "/v1/events", analyst, in)
	ev := e.event(b)
	if ev.Picks[1].Probability == nil || *ev.Picks[1].Probability != 0.71 || ev.Picks[0].Probability != nil {
		t.Fatalf("probability: %+v", ev.Picks)
	}
	mag := 1.9
	e.do("PUT", "/v1/events/"+ev.ID+"/measurements", magApp, map[string]any{"based_on_version": 1,
		"magnitudes": []MagnitudeEntry{{Type: "ML", Value: mag, Method: "ML-amax-v1", StationCount: 1}},
		"amplitudes": []map[string]any{{"sid": "FDSN:XX_STN01_00_H_H_Z", "type": "Amax", "value": 3.1, "unit": "um",
			"begin": "2026-11-28T01:00:00Z", "end": "2026-11-28T01:00:20Z", "method": "disp-amax-v1", "snr": 40}}})
	e.do("POST", "/v1/events", analyst, input("2026-11-28T02:00:00Z", "ROCKFALL"))

	code, h, b := e.do("GET", "/v1/events/quakeml?start=2026-11-28T00:00:00Z&end=2026-11-29T00:00:00Z", viewer, nil)
	if code != 200 || !strings.HasPrefix(h.Get("Content-Type"), "application/xml") {
		t.Fatalf("%d %s", code, b)
	}
	var doc struct {
		Params struct {
			Events []struct {
				ID    string `xml:"publicID,attr"`
				Type  string `xml:"type"`
				Picks []struct {
					Phase string `xml:"phaseHint"`
					WF    struct {
						Net string `xml:"networkCode,attr"`
						Cha string `xml:"channelCode,attr"`
					} `xml:"waveformID"`
				} `xml:"pick"`
				Amp []struct {
					Value float64  `xml:"genericAmplitude>value"`
					Unit  string   `xml:"unit"`
					Notes []string `xml:"comment>text"`
				} `xml:"amplitude"`
				StaCount int      `xml:"magnitude>stationCount"`
				Mag      float64  `xml:"magnitude>mag>value"`
				Comments []string `xml:"comment>text"`
			} `xml:"event"`
		} `xml:"eventParameters"`
	}
	if err := xml.Unmarshal(b, &doc); err != nil {
		t.Fatalf("not well-formed: %v\n%s", err, b)
	}
	evs := doc.Params.Events
	if len(evs) != 2 || evs[0].ID != "smi:id.test/event/"+ev.ID || evs[0].Type != "earthquake" || evs[1].Type != "rockslide" {
		t.Fatalf("events (oldest first, types mapped): %+v", evs)
	}
	q := evs[0]
	if len(q.Picks) != 2 || q.Picks[0].WF.Net != "XX" || q.Picks[0].WF.Cha != "HHZ" || len(q.Amp) != 1 || q.Amp[0].Unit != "m" ||
		q.Amp[0].Value != 3.1e-6 || q.Mag != mag || q.StaCount != 1 || len(q.Amp[0].Notes) != 1 || !strings.HasPrefix(q.Amp[0].Notes[0], "station ML 1.891") {
		t.Fatalf("event content: %+v", q)
	}
	if !strings.Contains(q.Comments[0], "seismic energy "+num(energyJoules(mag))+" J") || !strings.Contains(q.Comments[0], "felt <in> the village & beyond") {
		t.Fatalf("comment: %q", q.Comments[0])
	}
	if code, _, b := e.do("GET", "/v1/events/"+ev.ID+"/quakeml", viewer, nil); code != 200 || !strings.Contains(string(b), ev.ID) {
		t.Fatalf("one event: %d", code)
	}
	if os.Getenv("QUAKEML_OUT") != "" {
		os.WriteFile(os.Getenv("QUAKEML_OUT"), b, 0o644)
	}
}
