package aviation

import (
	"strings"
	"testing"
	"time"
)

func TestRenderFollowsTheTemplate(t *testing.T) {
	at := time.Date(2026, 12, 5, 1, 30, 0, 0, time.UTC)
	f := emptyFields()
	f.Volcano, f.VolcanoName, f.VolcanoNumber, f.Area = "v", "Test Volcano", "999999", "Testland"
	f.Lat, f.Lon, f.SourceElevM = fp(-7.5407), fp(100.4457), fp(2930)
	f.CurrentCode, f.SVO, f.Contacts = "red", "Test observatory", "duty officer ptel +62 812-0000-1234"
	f.Activity, f.OnsetKind, f.OnsetAt, f.DurationKind = "eruption_ongoing", "time", ptime(at.Add(-25*time.Minute)), "ongoing_cons"
	f.CloudKind, f.CloudHeightM, f.CloudUnit, f.CloudAbove, f.HeightSource, f.Movement = "height", fp(7500), "FT", true, "webcam", "SW"
	f.Remarks = "ash column  above summit"
	got := render(&f, issue{At: at, Number: "2026/7", PreviousCode: "orange"})
	want := strings.Join([]string{
		"VONA",
		"DTG: 20261205/0130Z",
		"VOLCANO: TEST VOLCANO 999999",
		"PSN: S0732 E10027",
		"AREA: TESTLAND",
		"SOURCE ELEV: 2930M AMSL",
		"NOTICE NR: 2026/7",
		"CURRENT COLOUR CODE: RED",
		"PREVIOUS COLOUR CODE: ORANGE",
		"SVO: TEST OBSERVATORY",
		"ACT STS: ERUPTION ONGOING",
		"ONSET: 20261205/0105Z",
		"DUR: ONGOING CONS",
		"VA CLD HGT: ABV 25000FT AMSL",
		"HGT SOURCE: WEBCAM",
		"MOV: SW",
		"CTC: DUTY OFFICER PTEL +62 812-0000-1234",
		"RMK: ASH COLUMN ABOVE SUMMIT",
		"NXT NOTICE: A NEW VONA WILL BE ISSUED IF COND CHANGE SIGNIFICANTLY OR IF THE COLOUR CODE CHANGES",
	}, "\n")
	if got != want {
		t.Fatalf("got:\n%s\nwant:\n%s", got, want)
	}
	if s := subject(&f, "2026/7"); s != "VONA TEST VOLCANO 2026/7 RED" {
		t.Fatal(s)
	}
}

func TestRenderQuietNotice(t *testing.T) {
	f := emptyFields()
	f.VolcanoName, f.StatusIndicator, f.NextKind, f.NextAt = "unnamed", "TEST", "by", ptime(time.Date(2026, 12, 6, 0, 0, 0, 0, time.UTC))
	f.SourceElevM, f.SourceElevUnit = fp(-120), "FT"
	got := render(&f, issue{At: time.Date(2026, 12, 5, 0, 0, 0, 0, time.UTC), Number: "2026/1", PreviousCode: "unassigned"})
	for _, line := range []string{"VONA\nSTATUS: TEST\nDTG:", "VOLCANO: UNNAMED\n", "PSN: UNKNOWN", "SOURCE ELEV: 394FT BLW MSL", "ACT STS: NIL", "ONSET: NIL", "DUR: NIL",
		"VA CLD HGT: NO VA CLD PRODUCED", "HGT SOURCE: NO VA CLD PRODUCED", "MOV: NO VA CLD PRODUCED", "RMK: NIL", "NXT NOTICE: WILL BE ISSUED BY 20261206/0000Z"} {
		if !strings.Contains(got, line) {
			t.Errorf("missing %q in\n%s", line, got)
		}
	}
}

func TestCloudValueRounding(t *testing.T) {
	for _, c := range []struct {
		m    float64
		unit string
		want string
	}{{7500, "M", "7500M"}, {7549, "M", "7500M"}, {30, "M", "100M"}, {7500, "FT", "25000FT"}, {200, "FT", "700FT"}, {7500, "KM", "8KM"}, {200, "KM", "1KM"}} {
		if got := cloudValue(c.m, c.unit); got != c.want {
			t.Errorf("cloudValue(%v, %s) = %s, want %s", c.m, c.unit, got, c.want)
		}
	}
	if got := psn(0.99999, -0.5); got != "N0100 W00030" {
		t.Errorf("psn rounding: %s", got)
	}
}

func codes(ps []problem) string {
	var out []string
	for _, p := range ps {
		out = append(out, p.Field+":"+p.Code+":"+p.Level)
	}
	return strings.Join(out, " ")
}

func TestValidateRules(t *testing.T) {
	now := time.Date(2026, 12, 5, 0, 0, 0, 0, time.UTC)
	base := func() Fields {
		f := emptyFields()
		f.Volcano, f.VolcanoName, f.Area, f.SVO, f.Contacts = "v", "TEST", "LAND", "SVO", "CTC"
		return f
	}
	f := base()
	if ps := validate(&f, now, false); len(ps) != 0 {
		t.Fatalf("a quiet notice is valid: %s", codes(ps))
	}
	f.CloudKind, f.CloudHeightM, f.Movement = "height", fp(5000), "W"
	got := codes(validate(&f, now, false))
	if !strings.Contains(got, "cloud_kind:cloudNeedsEruption:error") || !strings.Contains(got, "height_source:required:error") {
		t.Fatalf("ash cloud height needs an eruption: %s", got)
	}
	f = base()
	f.Activity, f.OnsetKind, f.DurationKind, f.CloudKind, f.Movement = "eruption_occurred", "time", "min", "height", "SW"
	f.CloudHeightM, f.SourceElevM, f.HeightSource, f.OnsetAt = fp(2000), fp(2930), "GND", ptime(now.Add(time.Hour))
	got = codes(validate(&f, now, false))
	for _, want := range []string{"onset_at:onsetFuture:error", "duration_value:durationValue:error", "cloud_height_m:cloudBelowSummit:warning"} {
		if !strings.Contains(got, want) {
			t.Errorf("want %s in %s", want, got)
		}
	}
	f = base()
	f.VolcanoName, f.VolcanoNumber, f.Lat, f.CurrentCode, f.NextKind, f.Remarks = "A VERY LONG VOLCANO NAME", "12a", fp(91), "red", "by", "naïve"
	got = codes(validate(&f, now, true))
	for _, want := range []string{"volcano_name:tooLong", "volcano_number:numberFormat", "lat:latRange", "lon:required", "next_at:nextMissing", "current_code:redWithoutEruption:warning", "remarks:aftnChars:warning"} {
		if !strings.Contains(got, want) {
			t.Errorf("want %s in %s", want, got)
		}
	}
}

func TestDue(t *testing.T) {
	sent := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	p := defaultSettings().Reissue
	p.EruptionHours = intp(6)
	n := &Notice{Fields: Fields{CurrentCode: "orange", Activity: "heightened_unrest", NextKind: "conditional"}, SentAt: &sent}
	if d := due(n, p, sent.Add(24*time.Hour)); d.State != "ok" || !d.DueAt.Equal(sent.Add(7*24*time.Hour)) || *d.Reason != "interval" {
		t.Fatalf("orange: %+v", d)
	}
	if d := due(n, p, sent.Add(6*24*time.Hour+time.Hour)); d.State != "soon" {
		t.Fatalf("soon: %+v", d)
	}
	n.Activity = "eruption_ongoing"
	if d := due(n, p, sent.Add(7*time.Hour)); d.State != "overdue" || *d.Reason != "eruption" {
		t.Fatalf("eruption: %+v", d)
	}
	n.CurrentCode, n.Activity = "green", "nil"
	if d := due(n, p, sent.Add(1000*time.Hour)); d.State != "ok" || d.DueAt != nil {
		t.Fatalf("green: %+v", d)
	}
	n.NextKind, n.NextAt = "by", ptime(sent.Add(4*time.Hour))
	if d := due(n, p, sent.Add(3*time.Hour+30*time.Minute)); d.State != "soon" || *d.Reason != "next_by" {
		t.Fatalf("next by: %+v", d)
	}
	if d := due(nil, p, sent); d.State != "none" {
		t.Fatalf("no notice: %+v", d)
	}
}

func TestNextNumber(t *testing.T) {
	num := func(s string) *string { return &s }
	all := []*Notice{
		{ID: "a", Status: "sent", Fields: Fields{Volcano: "v"}, Number: num("2026/3")},
		{ID: "b", Status: "sent", Fields: Fields{Volcano: "v", StatusIndicator: "EXER"}, Number: num("2026/9")},
		{ID: "c", Status: "sent", Fields: Fields{Volcano: "v"}, Number: num("2025/20")},
		{ID: "d", Status: "draft", Fields: Fields{Volcano: "v"}, Number: num("2026/30")},
	}
	if got := nextNumber(all, &Notice{ID: "n", Fields: Fields{Volcano: "v"}}, 2026, 0); got != "2026/4" {
		t.Fatal(got)
	}
	if got := nextNumber(all, &Notice{ID: "n", Fields: Fields{Volcano: "v"}}, 2026, 10); got != "2026/11" {
		t.Fatal(got)
	}
	if got := nextNumber(all, &Notice{ID: "n", Fields: Fields{Volcano: "v", StatusIndicator: "EXER"}}, 2026, 10); got != "2026/10" {
		t.Fatal(got)
	}
	if got := nextNumber(all, &Notice{ID: "n", Fields: Fields{Volcano: "v"}}, 2027, 0); got != "2027/1" {
		t.Fatal(got)
	}
}
