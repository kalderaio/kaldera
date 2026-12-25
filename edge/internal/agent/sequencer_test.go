package agent

import (
	"testing"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/edge/driver"
)

func frame(ch string, seq uint64) driver.Frame {
	return driver.Frame{Observation: wire.Observation{ChannelID: ch, Seq: seq}}
}

func TestSequencer(t *testing.T) {
	s := &sequencer{last: map[string]uint64{"tilt-x": 41}, allowed: map[string]bool{"tilt-x": true, "temp": true}}
	out := s.number([]driver.Frame{frame("tilt-x", 0), frame("temp", 0), frame("unregistered", 0)})
	if len(out) != 2 || out[0].Observation.Seq != 42 || out[1].Observation.Seq != 1 {
		t.Fatalf("first read: %+v", out)
	}
	out = s.number([]driver.Frame{frame("tilt-x", 0), frame("temp", 0)})
	if out[0].Observation.Seq != 43 || out[1].Observation.Seq != 2 {
		t.Fatalf("second read: %+v", out)
	}
	// A driver that numbers its own observations (the simulator) keeps them; an old number is never reused.
	out = s.number([]driver.Frame{frame("tilt-x", 50), frame("temp", 2)})
	if len(out) != 1 || out[0].Observation.Seq != 50 {
		t.Fatalf("own numbers: %+v", out)
	}
	if snap := s.snapshot(); snap["tilt-x"] != 50 || snap["temp"] != 2 {
		t.Fatalf("snapshot: %v", snap)
	}
}
