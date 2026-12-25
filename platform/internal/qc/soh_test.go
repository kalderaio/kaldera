package qc

import (
	"testing"
	"time"

	"github.com/openkaldera/kaldera/shared/mseed3"
)

func TestParseSOH(t *testing.T) {
	p := DefaultSOHPatterns()
	r := ParseSOH(p, "XX_ST01", t0, "Status DL2401\nBattery voltage: 12.62V\nTemperature = 31.5 C\nMass pos Z: -3.5%  Mass pos N: 61%  Mass Position E 2 %\nGPS locked")
	if r == nil || r.BatteryV == nil || *r.BatteryV != 12.62 || r.TemperatureC == nil || *r.TemperatureC != 31.5 {
		t.Fatalf("reading: %+v", r)
	}
	if len(r.MassPos) != 3 || r.MassPos["Z"] != -3.5 || r.MassPos["N"] != 61 || r.MassPos["E"] != 2 {
		t.Fatalf("mass positions: %v", r.MassPos)
	}
	if ParseSOH(p, "XX_ST01", t0, "GPS locked, 9 satellites") != nil {
		t.Fatal("a block without readings produced one")
	}
	if r := ParseSOH(p, "XX_ST01", t0, "supply 9999 V"); r != nil {
		t.Fatalf("an impossible voltage was accepted: %+v", r)
	}
}

func TestSOHFlagsAndPartialBlocks(t *testing.T) {
	e := New(Config{})
	log := func(at time.Time, text string) {
		e.Add(&mseed3.Record{SID: "FDSN:XX_ST01__L_O_G", Start: at, Encoding: mseed3.EncodingText, Text: []byte(text)}, at)
	}
	log(t0, "battery 11.8V temp 30C mass pos Z 10%")
	log(t0.Add(time.Minute), "mass pos N 70%") // a later block with only one value keeps the others
	st := e.SOH(t0.Add(2 * time.Minute))
	if len(st) != 1 || st[0].BatteryV == nil || *st[0].BatteryV != 11.8 || st[0].MassPos["Z"] != 10 || st[0].MassPos["N"] != 70 {
		t.Fatalf("state: %+v", st)
	}
	kinds := map[string]string{}
	for _, f := range st[0].Flags {
		kinds[f.Kind] = f.Severity
	}
	if kinds["battery-low"] != Warning || kinds["mass-position"] != Warning || len(kinds) != 2 {
		t.Fatalf("flags: %+v", st[0].Flags)
	}
	log(t0.Add(3*time.Minute), "battery 11.2V")
	st = e.SOH(t0.Add(4 * time.Minute))
	if st[0].Flags[0].Kind != "battery-low" || st[0].Flags[0].Severity != Fault {
		t.Fatalf("critical battery: %+v", st[0].Flags)
	}
	if got := len(e.TakeSOHReadings()); got != 3 {
		t.Fatalf("%d readings to store, want 3", got)
	}
	if got := len(e.TakeSOHReadings()); got != 0 {
		t.Fatal("readings returned twice")
	}
	// No status for longer than the stale limit: one warning instead of judging old values.
	st = e.SOH(t0.Add(30 * time.Minute))
	if len(st[0].Flags) != 1 || st[0].Flags[0].Kind != "soh-stale" {
		t.Fatalf("stale: %+v", st[0].Flags)
	}
}

// The simulator's status text (edge/cmd/screamsim statusText) parses completely.
func TestParseSimulatorStatus(t *testing.T) {
	r := ParseSOH(DefaultSOHPatterns(), "XX_ST01", t0,
		"screamsim status DL2401 second 10: GPS locked\nBattery voltage: 12.61V\nTemperature: 27.3 C\nMass pos Z: 2.1% Mass pos N: -5.4% Mass pos E: 1.2%")
	if r == nil || *r.BatteryV != 12.61 || *r.TemperatureC != 27.3 || r.MassPos["N"] != -5.4 || len(r.MassPos) != 3 {
		t.Fatalf("%+v", r)
	}
}
