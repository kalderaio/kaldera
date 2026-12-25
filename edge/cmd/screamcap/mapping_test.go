package main

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"
)

// The mapping built from a draft and the development inventory equals the hand-written development mapping, and
// what it cannot decide is reported rather than guessed.
func TestMatchStreams(t *testing.T) {
	var inv invFile
	b, err := os.ReadFile("../../../deploy/local/config/inventory.json")
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(b, &inv); err != nil {
		t.Fatal(err)
	}
	var ref struct {
		Streams []draftEntry `json:"streams"`
	}
	b, _ = os.ReadFile("../../../deploy/local/config/scream-map.json")
	json.Unmarshal(b, &ref)

	var draft []draftEntry
	want := map[string]string{}
	for _, e := range ref.Streams {
		if e.SID == "" || strings.HasPrefix(e.StreamID, "GW") {
			continue
		}
		d := draftEntry{SystemID: e.SystemID, StreamID: e.StreamID, Kind: "data", SampleRate: 100}
		if strings.HasSuffix(e.StreamID, "00") {
			d.Kind, d.SampleRate = "status", 0
		}
		draft = append(draft, d)
		want[e.SystemID+"/"+e.StreamID] = e.SID
	}
	draft = append(draft, draftEntry{SystemID: "DL2499", StreamID: "XTRAZ2", Kind: "data", SampleRate: 100},
		draftEntry{SystemID: "DL2401", StreamID: "ST01Z4", Kind: "data", SampleRate: 50}) // a second tap, no channel

	out, problems := matchStreams(draft, inv, map[string]string{"DL2499/XTRAZ2": ""}, time.Now())
	if len(out) != len(want) {
		t.Fatalf("mapped %d, want %d; problems %v", len(out), len(want), problems)
	}
	for _, e := range out {
		if want[e.SystemID+"/"+e.StreamID] != e.SID {
			t.Errorf("%s/%s -> %s, want %s", e.SystemID, e.StreamID, e.SID, want[e.SystemID+"/"+e.StreamID])
		}
	}
	if len(problems) != 1 || !strings.Contains(problems[0], "ST01Z4") {
		t.Fatalf("problems: %v", problems)
	}

	// Two streams onto one SID is refused.
	_, problems = matchStreams([]draftEntry{
		{SystemID: "A", StreamID: "ST01Z2", Kind: "data", SampleRate: 100},
		{SystemID: "B", StreamID: "ST01Z2", Kind: "data", SampleRate: 100},
	}, inv, nil, time.Now())
	if len(problems) != 1 || !strings.Contains(problems[0], "mapped from both") {
		t.Fatalf("duplicate target: %v", problems)
	}
}
