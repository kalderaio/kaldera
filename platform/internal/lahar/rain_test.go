package lahar

import (
	"math"
	"testing"
	"time"
)

func TestTotalsAndEvents(t *testing.T) {
	from := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	xs := make(series, 8*24*6)
	// A shower a week ago, then four wet hours ending now at 6 mm per 10 minutes.
	for i := 100; i < 112; i++ {
		xs[i] = 2
	}
	for i := len(xs) - 24; i < len(xs); i++ {
		xs[i] = 6
	}
	xs[200] = missing
	tot := totalsOf(xs, from, rainStep)
	if tot.R1h != 36 || tot.R3h != 108 || tot.EventMM != 144 || tot.EventHours != 4 || tot.IntensityMMH != 36 {
		t.Fatalf("totals: %+v", tot)
	}
	if tot.Antecedent7d != 0 {
		t.Fatalf("the shower is more than a week before the event: %+v", tot)
	}
	evs := rainEvents(xs, from, rainStep, 5)
	if len(evs) != 2 || evs[0].Ongoing || !evs[1].Ongoing || evs[0].TotalMM != 24 {
		t.Fatalf("events: %+v", evs)
	}
	r := rainReasons(tot, DefaultThresholds())
	kinds := map[string]string{}
	for _, x := range r {
		kinds[x.Kind] = x.Level
	}
	if kinds["rain_1h"] != "watch" || kinds["rain_3h"] != "warning" || kinds["event_total"] != "warning" || kinds["id_curve"] != "warning" {
		t.Fatalf("reasons: %v", kinds)
	}
	if g := gapsOf(xs, from, rainStep); len(g) != 1 || !g[0].From.Equal(from.Add(200*rainStep)) {
		t.Fatalf("gaps: %v", g)
	}
	if v := resample(series{1, missing, 2, missing, missing, missing}, 3, false); v[0] != 3 || !isMissing(v[1]) {
		t.Fatalf("resample: %v", v)
	}
}

func TestIDCurveAndAntecedent(t *testing.T) {
	c := Curve{A: 30, B: 0.6}
	if v := idIntensity(c, 1); v != 30 {
		t.Fatal(v)
	}
	if v := idIntensity(c, 0.01); math.Abs(v-30*math.Pow(1.0/6, -0.6)) > 1e-9 {
		t.Fatal("durations under ten minutes count as ten")
	}
	eff := effectiveAntecedent(series{30, 0, 0, 0})
	if eff[0] != 30 || eff[3] != 15 {
		t.Fatalf("half-life of three days: %v", eff)
	}
}

func TestFindRun(t *testing.T) {
	th := FlowThreshold{Watch: 300, Detection: 800, MinDuration: 120}
	from := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	if r := findRun(series{100, 900, 200, 900, missing}, from, th); r != nil {
		t.Fatalf("single minutes are not a run: %+v", r)
	}
	r := findRun(series{100, 850, 1200, 900, 400, 200}, from, th)
	if r == nil || !r.onset.Equal(from.Add(time.Minute)) || r.peak != 1200 || r.duration != 4*time.Minute {
		t.Fatalf("run: %+v", r)
	}
}

func TestFrontAndArrivals(t *testing.T) {
	on := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	s := []sightingAt{{5, on}, {10, on.Add(1000 * time.Second)}}
	v := frontSpeed(s)
	if v == nil || *v != 5 {
		t.Fatalf("speed %v", v)
	}
	a := arrivals([]Point{{ID: "up", DistanceKm: 3}, {ID: "a", DistanceKm: 15}}, s, v, on.Add(time.Hour))
	if len(a) != 1 || a[0].PointID != "a" || !a[0].ETA.Equal(on.Add(2000*time.Second)) || !a[0].Passed {
		t.Fatalf("arrivals: %+v", a)
	}
	if frontSpeed(s[:1]) != nil {
		t.Fatal("one station gives no speed")
	}
}

func TestSeasons(t *testing.T) {
	cases := map[string]string{"2026-11-01T00:00:00Z": "2026/27", "2026-10-31T23:00:00Z": "2025/26", "2009-12-01T00:00:00Z": "2009/10"}
	for in, want := range cases {
		tm, _ := time.Parse(time.RFC3339, in)
		if got := seasonOf(tm, 11); got != want {
			t.Errorf("%s: %s, want %s", in, got, want)
		}
	}
	if seasonOf(time.Date(2026, 3, 1, 0, 0, 0, 0, time.UTC), 1) != "2026" {
		t.Error("a season starting in January is a calendar year")
	}
}
