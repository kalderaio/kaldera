package gas

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

type fakeSources struct{}

func (fakeSources) Seismicity(_ context.Context, _ string, from, to time.Time) (*Seismicity, error) {
	s := &Seismicity{Types: []string{"VT", "MP"}, Counts: map[string][]float64{}}
	for d := from; d.Before(to); d = d.Add(24 * time.Hour) {
		s.Bins = append(s.Bins, d)
		s.Counts["VT"] = append(s.Counts["VT"], 3)
		s.Counts["MP"] = append(s.Counts["MP"], 20)
	}
	return s, nil
}

func (fakeSources) ActivityLevels(context.Context, string) (*ActivityLevels, error) {
	return nil, errors.New("503 unavailable")
}

func (fakeSources) Network(context.Context) (*wire.NetworkDocument, error) {
	return &wire.NetworkDocument{Sites: []wire.Site{{Kind: wire.SiteStation, Code: "ST02", NetworkCode: "XX", Monitors: []string{"volcano1"}}}}, nil
}

func (fakeSources) Series(_ context.Context, sid string, from, to time.Time, _ int) ([]SeriesPoint, error) {
	if !strings.Contains(sid, "ST02_RS") {
		return nil, fmt.Errorf("unexpected sid %s", sid)
	}
	if to.Sub(from) > 744*time.Hour {
		return nil, errors.New("413 the window may span at most 744h0m0s")
	}
	return []SeriesPoint{{T: from.Add(time.Hour), V: ptr(120.0)}, {T: from.Add(2 * time.Hour), Min: ptr(100.0), Max: ptr(180.0)}}, nil
}

func (fakeSources) TiltStations(context.Context, string) ([]string, error) { return nil, errNoSource }

func (fakeSources) TiltSeries(context.Context, string, string, time.Time, time.Time) (*TiltSeries, error) {
	return nil, errNoSource
}

func TestScanFluxIntegratesAKnownPlume(t *testing.T) {
	g := ScanGeometry{PlaneBearingDeg: 0, ConeDeg: 90, MinAngleDeg: -80, MaxAngleDeg: 80, StepDeg: 0.5}
	const h, v, peak, sigmaM = 1000.0, 5.0, 200.0, 300.0
	var angles, cols []float64
	for a := g.MinAngleDeg; a <= g.MaxAngleDeg; a += g.StepDeg {
		x := h * math.Tan(a*math.Pi/180)
		angles = append(angles, a)
		cols = append(cols, peak*math.Exp(-0.5*x*x/(sigmaM*sigmaM))/math.Cos(a*math.Pi/180))
	}
	r := scanFlux(g, angles, cols, nil, h, v, 90, "correlation")
	want := peak * sigmaM * math.Sqrt(2*math.Pi) * so2KgPerPpmM * v
	if math.Abs(r.kgS-want)/want > 0.02 {
		t.Fatalf("flux %.3f kg/s, want %.3f", r.kgS, want)
	}
	if r.quality != "good" || r.completeness < 0.95 || math.Abs(r.centre) > 0.5 {
		t.Fatalf("quality %s completeness %.2f centre %.2f", r.quality, r.completeness, r.centre)
	}
	if math.Abs(r.errRel-math.Sqrt(0.15*0.15+heightErrRel*heightErrRel)) > 0.01 {
		t.Fatalf("relative error %.3f", r.errRel)
	}
	along := scanFlux(g, angles, cols, nil, h, v, 0, "correlation")
	if along.kgS > 1e-6 || along.quality != "poor" {
		t.Fatalf("a plume along the scan plane gives %.3f kg/s, quality %s", along.kgS, along.quality)
	}
	cut := scanFlux(g, angles[:len(angles)/2+10], cols[:len(cols)/2+10], nil, h, v, 90, "correlation")
	if cut.completeness > 0.5 || cut.quality == "good" {
		t.Fatalf("a half plume: completeness %.2f quality %s", cut.completeness, cut.quality)
	}
}

func TestTraverseFluxCancelsGoingBack(t *testing.T) {
	var pts []TraversePoint
	for i := -20; i <= 20; i++ {
		pts = append(pts, TraversePoint{Lon: 110 + float64(i)*0.001, Lat: -7.5, Column: 100 * math.Exp(-float64(i*i)/50)})
	}
	one, _, l1 := traverseFlux(pts, 5, 0, "wind_model")
	back := append(append([]TraversePoint{}, pts...), pts[len(pts)-2:]...)
	two, _, _ := traverseFlux(back, 5, 0, "wind_model")
	if one <= 0 || math.Abs(one-two)/one > 0.05 || l1 < 4 || l1 > 5 {
		t.Fatalf("flux %.1f vs %.1f, length %.2f km", one, two, l1)
	}
	if across, _, _ := traverseFlux(pts, 5, 90, "wind_model"); across > one*0.01 {
		t.Fatalf("driving along the plume gives %.1f t/d", across)
	}
}

func TestReadingQualityFromFlags(t *testing.T) {
	r := Reading{SO2PeakPPM: 0.4, R2CO2: ptr(0.9)}
	readingQuality(&r)
	if r.Quality != "poor" || strings.Join(r.Flags, ",") != "low_so2" {
		t.Fatalf("%+v", r)
	}
	r = Reading{SO2PeakPPM: 5, R2CO2: ptr(0.4), Flags: []string{"wind"}}
	readingQuality(&r)
	if r.Quality != "fair" || strings.Join(r.Flags, ",") != "low_fit,wind" {
		t.Fatalf("%+v", r)
	}
	r.Review = &Review{Quality: "good"}
	readingQuality(&r)
	if r.Quality != "good" || r.AutoQuality != "fair" {
		t.Fatalf("a review decides: %+v", r)
	}
}

func TestSampleSeedsAWatchAndAJump(t *testing.T) {
	fx := newFixture(t)
	out := fx.must(200, "GET", "/v1/alarms?volcano=volcano1", viewerTok, nil)
	alarms := objs(out["alarms"])
	flux, co2 := byKey(alarms, "kind", "so2_flux"), byKey(alarms, "kind", "co2_so2")
	if flux == nil || flux["level"] != "watch" || co2 == nil || co2["level"] != "watch" {
		t.Fatalf("alarms: %v", alarms)
	}
	if co2["baseline"].(float64) < 3 || co2["baseline"].(float64) > 5.5 {
		t.Fatalf("baseline %v", co2["baseline"])
	}
	since := flux["since"]
	if err := fx.svc.Evaluate(context.Background()); err != nil {
		t.Fatal(err)
	}
	fx.advance(10 * time.Minute)
	again := byKey(objs(fx.must(200, "GET", "/v1/alarms", viewerTok, nil)["alarms"]), "kind", "so2_flux")
	if again["since"] != since || again["since"] != fx.clock.Add(-10*time.Minute).Format("2006-01-02T15:04:05Z") {
		t.Fatalf("the onset is kept from the evaluation: %v then %v", since, again["since"])
	}

	fx.must(200, "PUT", "/v1/thresholds/volcano1", adminTok, map[string]any{"flux_watch_t_d": 5000, "flux_warning_t_d": 9000, "flux_window_h": 3,
		"ratio_window_h": 6, "baseline_days": 7, "co2_so2_jump": 5, "min_good_scans": 3})
	if a := objs(fx.must(200, "GET", "/v1/alarms?volcano=volcano1", viewerTok, nil)["alarms"]); len(a) != 0 {
		t.Fatalf("raised thresholds clear the alarms: %v", a)
	}
	fx.svc.Evaluate(context.Background())
	hist := objs(fx.must(200, "GET", "/v1/alarms?volcano=volcano1", viewerTok, nil)["history"])
	if len(hist) != 2 || hist[0]["ended_at"] == nil {
		t.Fatalf("history: %v", hist)
	}
	fx.refused(400, "above flux_watch", "PUT", "/v1/thresholds/volcano1", adminTok, map[string]any{"flux_watch_t_d": 500, "flux_warning_t_d": 400,
		"flux_window_h": 3, "ratio_window_h": 6, "baseline_days": 7, "co2_so2_jump": 2, "min_good_scans": 3})
	fx.must(403, "PUT", "/v1/thresholds/volcano1", analystTok, map[string]any{})
}

func TestOverviewAndDailyFlux(t *testing.T) {
	fx := newFixture(t)
	o := fx.must(200, "GET", "/v1/overview?volcano=volcano1", viewerTok, nil)
	plume := o["plume"].(map[string]any)
	if plume["flux_t_d"].(float64) < 700 || plume["direction_deg"].(float64) < 180 || plume["direction_deg"].(float64) > 320 {
		t.Fatalf("plume %v", plume)
	}
	states := map[string]string{}
	for _, x := range objs(o["instruments"]) {
		states[x["instrument_id"].(string)] = x["state"].(string)
	}
	if states["doas-west"] != "ok" || states["mg-rim-west"] != "ok" || states["doas-mobile"] != "field" {
		t.Fatalf("states %v", states)
	}
	if o["samples_pending"].(float64) != 6 {
		t.Fatalf("pending %v", o["samples_pending"])
	}
	days := objs(fx.must(200, "GET", "/v1/flux/daily?volcano=volcano1&days=30", viewerTok, nil)["days"])
	if len(days) != 30 {
		t.Fatalf("%d days", len(days))
	}
	early, late := days[3]["mean_t_d"].(float64), days[29]["mean_t_d"].(float64)
	if early > 450 || late < 900 || days[3]["used"].(float64) < 40 {
		t.Fatalf("flux rises from %.0f to %.0f (%v scans)", early, late, days[3]["used"])
	}
	withTraverse := 0
	for _, d := range days {
		if d["traverse_t_d"] != nil {
			withTraverse++
		}
	}
	if withTraverse != 4 {
		t.Fatalf("%d days with traverses", withTraverse)
	}
	fx.refused(400, "volcano is required", "GET", "/v1/flux/daily", viewerTok, nil)
	past := objs(fx.must(200, "GET", "/v1/flux/daily?volcano=volcano1&days=5&to="+fx.now().Add(-72*time.Hour).UTC().Format(time.RFC3339), viewerTok, nil)["days"])
	if len(past) != 5 || past[4]["day"] != days[len(days)-4]["day"] {
		t.Fatalf("days ending in the past: %v", past)
	}
	fx.must(401, "GET", "/v1/overview?volcano=volcano1", "", nil)
}

func TestScansWriteAndReview(t *testing.T) {
	fx := newFixture(t)
	list := objs(fx.must(200, "GET", "/v1/scans?instrument=doas-west&from=2026-11-20T00:00:00Z", viewerTok, nil)["scans"])
	if len(list) < 20 {
		t.Fatalf("%d scans today", len(list))
	}
	id := list[0]["id"].(string)
	one := fx.must(200, "GET", "/v1/scans/"+id, viewerTok, nil)
	if len(one["profile"].(map[string]any)["columns"].([]any)) != 51 || one["geometry"] == nil {
		t.Fatalf("scan detail %v", one["scan"])
	}

	angles, cols := []float64{}, []float64{}
	for a := -80.0; a <= 80; a += 4 {
		angles = append(angles, a)
		cols = append(cols, 10+300*math.Exp(-0.5*math.Pow(a/12, 2)))
	}
	body := map[string]any{"instrument_id": "doas-west", "started_at": "2026-11-20T08:00:00Z", "plume_height_m": 900, "plume_speed_ms": 6,
		"plume_direction_deg": 250, "speed_source": "correlation", "angles": angles, "columns": cols}
	fx.must(403, "POST", "/v1/scans", analystTok, body)
	sc := fx.must(201, "POST", "/v1/scans", feederTok, body)
	if sc["flux_t_d"].(float64) < 100 || sc["origin"] != "instrument" || sc["id"] != "sc-doas-west-1795161600" {
		t.Fatalf("scan %v", sc)
	}
	fx.refused(400, "same length", "POST", "/v1/scans", feederTok, map[string]any{"instrument_id": "doas-west", "started_at": "2026-11-20T08:00:00Z",
		"plume_height_m": 900, "plume_speed_ms": 6, "plume_direction_deg": 250, "speed_source": "correlation", "angles": angles[:3], "columns": cols})
	fx.refused(400, "not a scanning DOAS", "POST", "/v1/scans", feederTok, map[string]any{"instrument_id": "mg-rim-west"})
	fx.refused(400, "flux_kg_s", "POST", "/v1/scans", feederTok, map[string]any{"instrument_id": "doas-west", "started_at": "2026-11-20T08:00:00Z",
		"plume_height_m": 900, "plume_speed_ms": 6, "plume_direction_deg": 250, "speed_source": "correlation"})

	fx.must(403, "PUT", "/v1/scans/"+sc["id"].(string)+"/review", contribTok, map[string]any{"quality": "poor"})
	rv := fx.must(200, "PUT", "/v1/scans/"+sc["id"].(string)+"/review", analystTok, map[string]any{"quality": "poor", "note": "cloud in the field of view"})
	if rv["quality"] != "poor" || rv["review"].(map[string]any)["by"] != analyst {
		t.Fatalf("review %v", rv)
	}
	again := fx.must(201, "POST", "/v1/scans", feederTok, body)
	if again["quality"] != "poor" {
		t.Fatalf("a re-sent scan keeps its review: %v", again["quality"])
	}
	fx.refused(400, "at most 31 days", "GET", "/v1/scans?from=2026-09-01T00:00:00Z", viewerTok, nil)
}

func TestMultigasReadings(t *testing.T) {
	fx := newFixture(t)
	body := map[string]any{"instrument_id": "mg-rim-west", "readings": []any{
		map[string]any{"at": "2026-11-20T07:45:00Z", "so2_peak_ppm": 0.3, "co2_so2": 9, "r2_co2": 0.9},
		map[string]any{"at": "2026-11-20T07:50:00Z", "so2_peak_ppm": 8, "co2_so2": 4, "h2s_so2": 0.2, "r2_co2": 0.95, "flags": []string{"wind"}},
	}}
	out := fx.must(201, "POST", "/v1/multigas", feederTok, body)
	rs := objs(out["readings"])
	if rs[0]["quality"] != "poor" || rs[1]["quality"] != "fair" {
		t.Fatalf("readings %v", rs)
	}
	fx.refused(400, "unknown flag", "POST", "/v1/multigas", feederTok, map[string]any{"instrument_id": "mg-rim-west", "readings": []any{map[string]any{"at": "2026-11-20T07:45:00Z", "so2_peak_ppm": 3, "co2_so2": 4, "flags": []string{"magic"}}}})
	fx.refused(400, "at least one of", "POST", "/v1/multigas", feederTok, map[string]any{"instrument_id": "mg-rim-west", "readings": []any{map[string]any{"at": "2026-11-20T07:45:00Z", "so2_peak_ppm": 3}}})
	fx.refused(400, "not a MultiGAS", "POST", "/v1/multigas", feederTok, map[string]any{"instrument_id": "doas-west", "readings": []any{map[string]any{}}})
	list := objs(fx.must(200, "GET", "/v1/multigas?instrument=mg-rim-west&from=2026-11-20T07:40:00Z", viewerTok, nil)["readings"])
	if len(list) != 3 {
		t.Fatalf("%d readings", len(list))
	}
	rv := fx.must(200, "PUT", "/v1/multigas/"+rs[0]["id"].(string)+"/review", analystTok, map[string]any{"quality": "fair"})
	if rv["quality"] != "fair" || rv["auto_quality"] != "poor" {
		t.Fatalf("review %v", rv)
	}
}

func TestSampleCustodyAndResults(t *testing.T) {
	fx := newFixture(t)
	camp := fx.must(201, "POST", "/v1/campaigns", contribTok, map[string]any{"volcano_id": "volcano1", "title": "Test campaign", "started_on": "2026-11-19", "team": []string{"A", "B"}})
	cid := camp["id"].(string)
	fx.refused(400, "started_on", "POST", "/v1/campaigns", contribTok, map[string]any{"volcano_id": "volcano1", "title": "x", "started_on": "2026-11-20", "ended_on": "2026-11-01"})
	fx.must(403, "POST", "/v1/campaigns", viewerTok, map[string]any{})
	smp := fx.must(201, "POST", "/v1/samples", contribTok, map[string]any{"campaign_id": cid, "fumarole_id": "fu-north-1", "code": "T-1",
		"collected_at": "2026-11-19T03:00:00Z", "collected_by": "A", "temperature_c": 420, "method": "giggenbach"})
	sid := smp["id"].(string)
	if smp["status"] != "collected" || smp["holder"] != "A" {
		t.Fatalf("sample %v", smp)
	}
	fx.refused(409, "another sample has the code", "POST", "/v1/samples", contribTok, map[string]any{"campaign_id": cid, "fumarole_id": "fu-north-1", "code": "t-1",
		"collected_at": "2026-11-19T03:00:00Z", "collected_by": "A", "method": "direct"})
	results := map[string]any{"lab": "Lab", "analysed_on": "2026-11-20", "mol_pct": map[string]any{"H2O": 92, "CO2": 5, "SO2": 1.5, "H2S": 0.5, "N2": 1}}
	fx.refused(409, "once the lab has received", "PUT", "/v1/samples/"+sid+"/results", contribTok, results)
	fx.refused(400, "holder is required", "POST", "/v1/samples/"+sid+"/custody", contribTok, map[string]any{"action": "shipped"})
	fx.must(200, "POST", "/v1/samples/"+sid+"/custody", contribTok, map[string]any{"action": "shipped", "holder": "Courier"})
	fx.refused(409, "cannot be shipped", "POST", "/v1/samples/"+sid+"/custody", contribTok, map[string]any{"action": "shipped", "holder": "Courier"})
	fx.must(200, "POST", "/v1/samples/"+sid+"/custody", contribTok, map[string]any{"action": "received", "holder": "Lab"})
	fx.refused(400, "add up to 50", "PUT", "/v1/samples/"+sid+"/results", contribTok, map[string]any{"lab": "Lab", "analysed_on": "2026-11-20", "mol_pct": map[string]any{"H2O": 49, "CO2": 1}})
	fx.refused(400, "unknown species", "PUT", "/v1/samples/"+sid+"/results", contribTok, map[string]any{"lab": "Lab", "analysed_on": "2026-11-20", "mol_pct": map[string]any{"H2O": 99, "Xe": 1}})
	done := fx.must(200, "PUT", "/v1/samples/"+sid+"/results", contribTok, results)
	ratios := done["ratios"].(map[string]any)
	if done["status"] != "analysed" || ratios["co2_so2"] != 3.333 || ratios["co2_st"] != 2.5 {
		t.Fatalf("results %v %v", done["status"], ratios)
	}
	fx.refused(409, "give a correction", "PUT", "/v1/samples/"+sid+"/results", contribTok, results)
	results["correction"] = "CO2 re-run"
	corr := fx.must(200, "PUT", "/v1/samples/"+sid+"/results", contribTok, results)
	if n := len(corr["custody"].([]any)); n != 5 {
		t.Fatalf("custody has %d entries", n)
	}
	fx.refused(409, "stays on record", "DELETE", "/v1/samples/"+sid, contribTok, nil)
	fx.refused(409, "has samples", "DELETE", "/v1/campaigns/"+cid, contribTok, nil)
	fx.refused(409, "has samples", "DELETE", "/v1/fumaroles/fu-north-1", adminTok, nil)
	view := fx.must(200, "GET", "/v1/campaigns/"+cid, viewerTok, nil)
	if st := view["campaign"].(map[string]any)["stats"].(map[string]any); st["analysed"] != 1.0 || st["max_temperature_c"] != 420.0 {
		t.Fatalf("stats %v", st)
	}
}

func TestImportFluxAndResults(t *testing.T) {
	fx := newFixture(t)
	csv := "#NOVAC flux log\nstarttime,flux_[kg/s],windspeed,winddirection,plumeheight,plumecompleteness,fluxok\n" +
		"2026-11-18 03:00:00,12.5,6.2,250,900,0.95,1\n2026-11-18 03:15:00,9.1,6.0,252,900,0.6,1\n2026-11-18 03:30:00,oops,6,250,900,1,1\n"
	req := map[string]any{"kind": "flux", "instrument_id": "doas-northwest", "csv": csv, "dry_run": true}
	dry := fx.must(200, "POST", "/v1/import", contribTok, req)
	if dry["valid"] != 2.0 || len(dry["errors"].([]any)) != 1 || dry["written"] != 0.0 {
		t.Fatalf("dry run %v", dry)
	}
	if p := objs(dry["preview"]); p[0]["flux_t_d"] != 1080.0 || p[1]["quality"] != "poor" {
		t.Fatalf("preview %v", p)
	}
	req["dry_run"] = false
	fx.refused(409, "line 5", "POST", "/v1/import", contribTok, req)
	req["csv"] = strings.Replace(csv, "oops", "10", 1)
	if out := fx.must(200, "POST", "/v1/import", contribTok, req); out["written"] != 3.0 {
		t.Fatalf("import %v", out)
	}
	fx.must(403, "POST", "/v1/import", viewerTok, req)

	res := "code;lab;analysed_on;H2O;CO2;SO2;H2S;HCl\nSMP-2-01;Lab X;2026-11-20;93;4.2;1.5;0.8;0.5\nSMP-2-03;Lab X;2026-11-20;93;4.2;1.5;0.8;0.5\n"
	out := fx.must(200, "POST", "/v1/import", contribTok, map[string]any{"kind": "results", "campaign_id": "cp-sample-recent", "csv": res, "dry_run": true})
	errs := objs(out["errors"])
	if out["valid"] != 1.0 || len(errs) != 1 || !strings.Contains(errs[0]["message"].(string), "in transit") {
		t.Fatalf("results import %v", out)
	}
	mg := "time,so2_peak_ppm,co2_so2,h2s_so2,r2_co2,flags\n2026-11-20T06:00:00Z,4.1,5.2,0.3,0.92,wind\n"
	if out := fx.must(200, "POST", "/v1/import", contribTok, map[string]any{"kind": "multigas", "instrument_id": "mg-rim-south", "csv": mg}); out["written"] != 1.0 {
		t.Fatalf("multigas import %v", out)
	}
}

func TestInstrumentsAndTraverses(t *testing.T) {
	fx := newFixture(t)
	base := map[string]any{"id": "doas-test", "kind": "scanning_doas", "volcano_id": "e2e-gas", "display_name": "Test", "lon": 100.4, "lat": -7.5}
	fx.refused(400, "scan geometry", "POST", "/v1/instruments", adminTok, base)
	base["scan"] = map[string]any{"plane_bearing_deg": 0, "cone_deg": 90, "min_angle_deg": -80, "max_angle_deg": 80, "step_deg": 4}
	fx.must(403, "POST", "/v1/instruments", contribTok, base)
	in := fx.must(201, "POST", "/v1/instruments", adminTok, base)
	if in["name"] != "//gas.openkaldera.org/instruments/doas-test" {
		t.Fatalf("name %v", in["name"])
	}
	fx.refused(409, "exists", "POST", "/v1/instruments", adminTok, base)
	fx.refused(400, "cannot change", "PATCH", "/v1/instruments/doas-test", adminTok, map[string]any{"kind": "multigas"})
	fx.must(200, "PATCH", "/v1/instruments/doas-test", adminTok, map[string]any{"active": false})
	fx.refused(409, "not active", "POST", "/v1/scans", feederTok, map[string]any{"instrument_id": "doas-test"})
	fx.must(204, "DELETE", "/v1/instruments/doas-test", adminTok, nil)

	var pts []any
	for i := -20; i <= 20; i++ {
		pts = append(pts, map[string]any{"lon": 100.40 + float64(i)*0.002, "lat": -7.6, "column_ppmm": 5 + 200*math.Exp(-float64(i*i)/40)})
	}
	tr := fx.must(201, "POST", "/v1/traverses", contribTok, map[string]any{"volcano_id": "volcano1", "instrument_id": "doas-mobile", "started_at": "2026-11-20T02:00:00Z",
		"ended_at": "2026-11-20T03:00:00Z", "plume_speed_ms": 5, "plume_direction_deg": 180, "speed_source": "wind_model", "points": pts})
	if tr["flux_t_d"].(float64) < 50 {
		t.Fatalf("traverse %v", tr["flux_t_d"])
	}
	fx.refused(400, "not a mobile DOAS", "POST", "/v1/traverses", contribTok, map[string]any{"volcano_id": "volcano1", "instrument_id": "doas-west"})
	list := objs(fx.must(200, "GET", "/v1/traverses?volcano=volcano1", viewerTok, nil)["traverses"])
	if len(list) != 5 || list[0]["points"] != nil {
		t.Fatalf("%d traverses", len(list))
	}
	fx.must(204, "DELETE", "/v1/traverses/"+tr["id"].(string), contribTok, nil)
}

func TestTrendsJoinTheOtherServices(t *testing.T) {
	fx := newFixture(t)
	tr := fx.must(200, "GET", "/v1/trends?volcano=volcano1&days=30", viewerTok, nil)
	if len(tr["days"].([]any)) != 30 || len(tr["flux"].([]any)) != 30 {
		t.Fatalf("days %v", len(tr["days"].([]any)))
	}
	sz := tr["seismicity"].(map[string]any)
	if sz["state"] != "ok" || sz["counts"].(map[string]any)["MP"].([]any)[0] != 20.0 {
		t.Fatalf("seismicity %v", sz)
	}
	rsam := tr["rsam"].(map[string]any)
	if rsam["state"] != "ok" || rsam["station"] != "ST02" || rsam["values"].([]any)[0] != 130.0 {
		t.Fatalf("rsam %v", rsam)
	}
	long := fx.must(200, "GET", "/v1/trends?volcano=volcano1&days=90", viewerTok, nil)
	if r := long["rsam"].(map[string]any); r["state"] != "ok" || len(r["values"].([]any)) != 90 || r["values"].([]any)[0] != 130.0 {
		t.Fatalf("rsam over 90 days, read in windows fdsnws serves: %v", r)
	}
	if tr["tilt"].(map[string]any)["state"] != "not_configured" {
		t.Fatalf("tilt %v", tr["tilt"])
	}
	co2 := objs(tr["ratios"].(map[string]any)["co2_so2"])
	if co2[29]["median"].(float64) < 4.5 || co2[5]["median"].(float64) > 4.5 {
		t.Fatalf("co2/so2 %v … %v", co2[5], co2[29])
	}
	kinds := map[string]int{}
	for _, m := range objs(tr["markers"]) {
		kinds[m["kind"].(string)]++
	}
	if kinds["campaign"] != 2 {
		t.Fatalf("markers %v", kinds)
	}
}

// TestRecordConsoleFixture writes the responses the console's tests replay, when GAS_RECORD names a file.
func TestRecordConsoleFixture(t *testing.T) {
	path := os.Getenv("GAS_RECORD")
	if path == "" {
		t.Skip("GAS_RECORD not set")
	}
	fx := newFixture(t)
	fx.svc.Evaluate(context.Background())
	fx.advance(20 * time.Minute)
	out := map[string]any{"recorded_at": fx.clock}
	get := func(key, p string) map[string]any {
		var v map[string]any
		if code := fx.do("GET", p, adminTok, nil, &v); code != 200 {
			t.Fatalf("%s: %d %v", p, code, v)
		}
		out[key] = v
		return v
	}
	get("/overview", "/v1/overview?volcano=volcano1")
	get("/instruments", "/v1/instruments?volcano=volcano1")
	get("/fumaroles", "/v1/fumaroles?volcano=volcano1")
	get("/campaigns", "/v1/campaigns?volcano=volcano1")
	get("/thresholds", "/v1/thresholds?volcano=volcano1")
	get("/alarms", "/v1/alarms?volcano=volcano1")
	get("/flux/daily", "/v1/flux/daily?volcano=volcano1&days=30")
	get("/trends", "/v1/trends?volcano=volcano1&days=30")
	get("/samples", "/v1/samples?volcano=volcano1")
	trs := get("/traverses", "/v1/traverses?volcano=volcano1")
	for _, x := range objs(trs["traverses"]) {
		get("/traverses/"+x["id"].(string), "/v1/traverses/"+x["id"].(string))
	}
	for _, c := range objs(out["/campaigns"].(map[string]any)["campaigns"]) {
		get("/campaigns/"+c["id"].(string), "/v1/campaigns/"+c["id"].(string))
	}
	from := fx.clock.Add(-24 * time.Hour).Format(time.RFC3339)
	for _, in := range []string{"doas-west", "doas-northwest"} {
		sc := get("/scans?instrument="+in, "/v1/scans?instrument="+in+"&from="+from)
		list := objs(sc["scans"])
		for _, x := range list[:min(3, len(list))] {
			get("/scans/"+x["id"].(string), "/v1/scans/"+x["id"].(string))
		}
	}
	mfrom := fx.clock.Add(-72 * time.Hour).Format(time.RFC3339)
	get("/multigas", "/v1/multigas?volcano=volcano1&from="+mfrom)
	b, _ := json.Marshal(out)
	if err := os.WriteFile(path, b, 0o644); err != nil {
		t.Fatal(err)
	}
}
