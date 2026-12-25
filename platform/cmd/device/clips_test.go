package main

import (
	"testing"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

func TestCheckClips(t *testing.T) {
	t0 := time.Date(2026, 12, 1, 3, 0, 0, 0, time.UTC)
	ok := wire.ClipRequest{ID: "c1", SID: "FDSN:XX_STN02_00_V_I_D", From: t0, To: t0.Add(5 * time.Minute)}
	if err := checkClips([]wire.ClipRequest{ok}); err != nil {
		t.Fatal(err)
	}
	for name, cs := range map[string][]wire.ClipRequest{
		"duplicate": {ok, ok},
		"bad id":    {{ID: "a b", SID: ok.SID, From: ok.From, To: ok.To}},
		"bad sid":   {{ID: "c2", SID: "nope", From: ok.From, To: ok.To}},
		"reversed":  {{ID: "c3", SID: ok.SID, From: ok.To, To: ok.From}},
		"too long":  {{ID: "c4", SID: ok.SID, From: t0, To: t0.Add(3 * time.Hour)}},
	} {
		if checkClips(cs) == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestHeartbeatRecordingsCapped(t *testing.T) {
	spans := make([]wire.TimeSpan, wire.MaxRecordingSpans+5)
	out := heartbeatRecordings([]wire.RecordingIndex{{SID: "FDSN:XX_STN02_00_V_I_D", Spans: spans}})
	if len(out[0].Spans) != wire.MaxRecordingSpans {
		t.Fatalf("%d spans", len(out[0].Spans))
	}
}
