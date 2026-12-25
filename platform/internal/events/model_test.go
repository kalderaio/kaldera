package events

// Validation and configuration, without a database.

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestCheckInput(t *testing.T) {
	types := map[string]bool{"VTA": true, "AUTO": true}
	cfg := testConfig()
	if err := cfg.resolve(); err != nil {
		t.Fatal(err)
	}
	vs := cfg.byID()
	ok := Input{Volcano: "volcano1", Time: "2026-11-28T01:02:03.5Z", DurationS: 12, Type: "VTA",
		Picks: []Pick{{SID: "FDSN:XX_STN01_00_H_H_Z", Phase: "P", Time: time.Date(2026, 11, 28, 1, 2, 4, 0, time.UTC)}}}
	p, err := ok.check(types, vs, "ana")
	if err != nil {
		t.Fatal(err)
	}
	if p.EvaluationMode != "manual" || p.EvaluationStatus != "confirmed" || p.Certainty != "known" || p.Picks[0].Author != "ana" || p.Picks[0].Mode != "manual" {
		t.Fatalf("defaults: %+v", p)
	}
	auto := ok
	auto.EvaluationMode = "automatic"
	if p, _ := auto.check(types, vs, "det"); p.EvaluationStatus != "preliminary" {
		t.Fatalf("an automatic event starts preliminary, got %s", p.EvaluationStatus)
	}
	bad := map[string]func(*Input){
		"type":     func(i *Input) { i.Type = "BOGUS" },
		"volcano":  func(i *Input) { i.Volcano = "othervolcano" },
		"time":     func(i *Input) { i.Time = "yesterday" },
		"duration": func(i *Input) { i.DurationS = -1 },
		"status":   func(i *Input) { i.EvaluationStatus = "done" },
		"pick sid": func(i *Input) {
			i.Picks = []Pick{{SID: "STN01", Phase: "P", Time: time.Date(2026, 11, 28, 1, 2, 4, 0, time.UTC)}}
		},
		"pick phase": func(i *Input) {
			i.Picks = []Pick{{SID: "FDSN:X_Y__H_H_Z", Phase: "Pn", Time: time.Date(2026, 11, 28, 1, 2, 4, 0, time.UTC)}}
		},
		"pick far": func(i *Input) {
			i.Picks = []Pick{{SID: "FDSN:X_Y__H_H_Z", Phase: "P", Time: time.Date(2026, 11, 29, 1, 2, 4, 0, time.UTC)}}
		},
		"pick double": func(i *Input) { i.Picks = append(i.Picks, i.Picks[0]) },
		"probability": func(i *Input) { pr := 1.5; i.Picks[0].Probability = &pr },
	}
	for name, f := range bad {
		in := ok
		in.Picks = append([]Pick(nil), ok.Picks...)
		f(&in)
		if _, err := in.check(types, vs, "ana"); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
}

func TestBinsInTimeZone(t *testing.T) {
	cfg := testConfig()
	if err := cfg.resolve(); err != nil {
		t.Fatal(err)
	}
	loc := cfg.Volcanoes[0].loc
	// 27 Nov 18:00 UTC is 28 Nov 01:00 WIB: the first day bin is 28 Nov 00:00 WIB (27 Nov 17:00 UTC).
	b := bins(time.Date(2026, 11, 27, 18, 0, 0, 0, time.UTC), time.Date(2026, 11, 30, 0, 0, 0, 0, time.UTC), "day", loc)
	if len(b) != 3 || !b[0].Equal(time.Date(2026, 11, 27, 17, 0, 0, 0, time.UTC)) || b[0].Format("15:04 -0700") != "00:00 +0700" {
		t.Fatalf("%v", b)
	}
	h := bins(time.Date(2026, 11, 27, 18, 30, 0, 0, time.UTC), time.Date(2026, 11, 27, 21, 0, 0, 0, time.UTC), "hour", loc)
	if len(h) != 3 || h[0].Hour() != 1 {
		t.Fatalf("%v", h)
	}
	// A half-hour zone: hours still start on the local hour.
	ist, _ := time.LoadLocation("Asia/Kolkata")
	h = bins(time.Date(2026, 11, 27, 18, 0, 0, 0, time.UTC), time.Date(2026, 11, 27, 20, 0, 0, 0, time.UTC), "hour", ist)
	if h[0].Minute() != 0 || h[0].UTC().Minute() != 30 {
		t.Fatalf("%v", h)
	}
}

// Integration tests against PostgreSQL (TEST_POSTGRES_URL, e.g. the local stack's
// postgres://iam:iam-dev@localhost:15432/iam?sslmode=disable). Each run uses its own schema.

func TestAlertRuleConfig(t *testing.T) {
	for name, r := range map[string]Rule{
		"bad id":      {ID: "VT Swarm", Types: []string{"VTA"}, Measure: "count", WindowS: 3600, Threshold: 1, Severity: "info"},
		"no types":    {ID: "a", Measure: "count", WindowS: 3600, Threshold: 1, Severity: "info"},
		"bad measure": {ID: "a", Types: []string{"VTA"}, Measure: "rate", WindowS: 3600, Threshold: 1, Severity: "info"},
		"bad window":  {ID: "a", Types: []string{"VTA"}, Measure: "count", WindowS: 10, Threshold: 1, Severity: "info"},
		"zero":        {ID: "a", Types: []string{"VTA"}, Measure: "count", WindowS: 3600, Threshold: 0, Severity: "info"},
		"severity":    {ID: "a", Types: []string{"VTA"}, Measure: "count", WindowS: 3600, Threshold: 1, Severity: "page"},
	} {
		c := testConfig()
		c.Volcanoes[0].Alerts.Rules = []Rule{r}
		if err := c.resolve(); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
	c := testConfig()
	c.Volcanoes[0].Alerts.Rules = []Rule{{ID: "a", Types: []string{"VTA"}, Measure: "count", WindowS: 3600, Threshold: 1, Severity: "info"}}
	if err := c.resolve(); err != nil || c.Volcanoes[0].Alerts.Rules[0].ClearS != 600 || c.Volcanoes[0].Alerts.Rules[0].DisplayName != "a" {
		t.Fatalf("defaults: %v %+v", err, c.Volcanoes[0].Alerts.Rules[0])
	}
}

func TestLocationConfig(t *testing.T) {
	cfg := testConfig()
	if err := cfg.resolve(); err != nil || strings.Join(cfg.Volcanoes[0].prefer, ",") != "manual,relocated,absolute,homogeneous" {
		t.Fatalf("default order without location settings: %v %v", err, cfg.Volcanoes[0].prefer)
	}
	b := []byte(`{"volcanoes":[{"id":"v","timezone":"UTC","location":{"summit":{"lat":-7.5,"lon":100.4},"method":"nonlinloc",
		"model":{"name":"generic","layers":[{"top_km":-3,"vp_km_s":2.5,"vp_vs":1.73}]},"relocation":{"max_pair_km":2}}}]}`)
	var c Config
	if err := json.Unmarshal(b, &c); err != nil {
		t.Fatal(err)
	}
	if err := c.resolve(); err != nil {
		t.Fatal(err)
	}
	l := c.Volcanoes[0].Location
	if strings.Join(l.Preference, ",") != "manual,relocated,absolute,homogeneous" || !strings.Contains(string(l.Model), `"top_km":-3`) {
		t.Fatalf("defaults and passthrough: %+v", l)
	}
	out, _ := json.Marshal(c.Volcanoes[0])
	for _, want := range []string{`"method":"nonlinloc"`, `"layers":[`, `"relocation":{"max_pair_km":2}`, `"preference":["manual"`} {
		if !strings.Contains(string(out), want) {
			t.Fatalf("served without %s: %s", want, out)
		}
	}
	for name, mutate := range map[string]func(l *LocationSettings){
		"method":       func(l *LocationSettings) { l.Method = "hypoinverse" },
		"unknown kind": func(l *LocationSettings) { l.Preference = []string{"absolute", "best"} },
		"twice":        func(l *LocationSettings) { l.Preference = []string{"absolute", "absolute"} },
	} {
		var c Config
		json.Unmarshal(b, &c)
		mutate(c.Volcanoes[0].Location)
		if err := c.resolve(); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}
