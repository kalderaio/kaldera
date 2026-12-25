package qc

import (
	"context"
	"encoding/json"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/kalderaio/kaldera/platform/internal/settingsdoc"
)

func TestSeedMatchesDefaults(t *testing.T) {
	s := settingsdoc.New(&settingsdoc.File{Path: filepath.Join(t.TempDir(), "s.json")})
	seeded, err := s.SeedFile(context.Background(), "../../../deploy/local/config/qc.json", SettingsKind, ValidateSettings)
	if err != nil || !seeded {
		t.Fatalf("seed: %v %v", seeded, err)
	}
	got, _ := json.Marshal(TuningOf(ConfigFrom(s.Current())))
	want, _ := json.Marshal(TuningOf(Config{}))
	if string(got) != string(want) {
		t.Fatalf("the dev seed drifted from the defaults:\n%s\n%s", got, want)
	}
}

func TestValidateSettings(t *testing.T) {
	for doc, want := range map[string]string{
		`{}`:                                                 "",
		`{"grace":"5m","dead_factor":0.2}`:                   "",
		`{"grace":"soon"}`:                                   "grace",
		`{"dead_factor":1.5}`:                                "dead_factor",
		`{"high_factor":0.5}`:                                "high_factor",
		`{"incomplete_below":2}`:                             "incomplete_below",
		`{"gps":{"locked_re":"("}}`:                          "gps.locked_re",
		`{"soh":{"mass_re":"mass (\\d+)"}}`:                  "2 capture groups",
		`{"soh":{"temp_low_c":-5}}`:                          "both",
		`{"soh":{"battery_warn_v":11,"battery_fault_v":12}}`: "battery_fault_v",
		`{"unknown":1}`:                                      "unknown",
		`{"noise":{"dead_below_nlnm_pct":150}}`:              "dead_below_nlnm_pct",
		`{"noise":{"bands":[{"name":"x","min_period_s":5,"max_period_s":1}]}}`: "noise.bands",
	} {
		_, err := ValidateSettings(DefaultScope, json.RawMessage(doc))
		if want == "" && err != nil || want != "" && (err == nil || !strings.Contains(err.Error(), want)) {
			t.Errorf("%s: got %v, want %q", doc, err, want)
		}
	}
	if _, err := ValidateSettings("network:XX", json.RawMessage(`{}`)); err == nil {
		t.Error("only the default scope is accepted")
	}
}

func TestSetConfigApplies(t *testing.T) {
	e := New(Config{})
	if e.Grace() != 2*time.Minute {
		t.Fatal(e.Grace())
	}
	e.SetConfig(Config{Grace: time.Minute, GPSLocked: regexp.MustCompile(`SYNC OK`)})
	if e.Grace() != time.Minute || e.Tuning().GPS.LockedRe != "SYNC OK" {
		t.Fatalf("not applied: %v %+v", e.Grace(), e.Tuning().GPS)
	}
	if e.Limits()["battery_fault_v"] != 11.5 {
		t.Fatal("defaults are kept for what the change leaves out")
	}
}
