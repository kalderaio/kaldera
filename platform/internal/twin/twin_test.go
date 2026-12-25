package twin

import (
	"context"
	"math"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

func world(t *testing.T, f *fakeSources) *World {
	t.Helper()
	ctx := context.Background()
	p := &Poll{At: time.Date(2026, 11, 2, 9, 0, 0, 0, time.UTC)}
	p.Doc, _ = f.Network(ctx)
	p.Gateways, _ = f.Gateways(ctx)
	p.Stations, _ = f.Stations(ctx)
	p.QC, _ = f.QC(ctx)
	return NewWorld(p)
}

func edgesFrom(g *Graph, id string) []Edge {
	var out []Edge
	for _, e := range g.Edges {
		if e.From == id {
			out = append(out, e)
		}
	}
	return out
}

func TestGraphFromRegistryAndGateways(t *testing.T) {
	w := world(t, newFakeSources())
	g := w.Graph
	kinds := map[string]int{}
	for _, n := range g.Nodes {
		kinds[n.Kind]++
	}
	if kinds["station"] != 5 || kinds["post"] != 3 || kinds["office"] != 1 || kinds["gateway"] != 2 || kinds["host"] != 1 || kinds["platform"] != 1 {
		t.Fatalf("kinds %v", kinds)
	}
	st04 := edgesFrom(g, "ST04")
	var roles []string
	groups := map[string]bool{}
	for _, e := range st04 {
		roles = append(roles, e.Role)
		if e.Role == "gateway" {
			groups[e.Group] = true
		}
	}
	for _, r := range []string{"power", "telemetry", "gateway"} {
		if !slices.Contains(roles, r) {
			t.Errorf("ST04 has no %s edge: %v", r, roles)
		}
	}
	if len(groups) != 1 {
		t.Errorf("the two gateways must be alternatives in one group: %v", groups)
	}
	// The link of a post hangs off the post toward the office; the room is folded into the office.
	if e := edgesFrom(g, "link-alpha"); len(e) != 1 || e[0].To != "site-office" {
		t.Errorf("link-alpha relays to %v", e)
	}
	if e := edgesFrom(g, "ST01"); !slices.ContainsFunc(e, func(e Edge) bool { return e.To == "host:ast-pc" && e.Role == "acquisition" }) {
		t.Errorf("ST01 needs its acquisition computer: %v", e)
	}
	n, _ := g.node("ST01")
	if !slices.Contains(n.Channels, "FDSN:XX_ST01_00_H_H_Z") || slices.Contains(n.Channels, "FDSN:XX_ST01__L_O_G") || !slices.Contains(n.Channels, "battery-v") {
		t.Errorf("ST01 channels %v", n.Channels)
	}
}

func TestPropagateOverAlternatives(t *testing.T) {
	g := world(t, newFakeSources()).Graph
	one := g.Propagate([]string{"gw:gw-a"})
	if one["ST01"].Effect != Degraded {
		t.Errorf("one gateway down: ST01 %v, want degraded", one["ST01"])
	}
	both := g.Propagate([]string{"gw:gw-a", "gw:gw-b"})
	for _, st := range allStations {
		if both[st].Effect != Down {
			t.Errorf("both gateways down: %s %v, want down", st, both[st])
		}
	}
	post := g.Propagate([]string{"site-pos-alpha"})
	for _, st := range []string{"ST01", "ST02", "ST04"} {
		if post[st].Effect != Down || post[st].Path[len(post[st].Path)-1] != "site-pos-alpha" {
			t.Errorf("Alpha down: %s %v", st, post[st])
		}
	}
	if _, hit := post["ST03"]; hit {
		t.Error("ST03 is behind another post")
	}
	if _, hit := post["site-pos-bravo"]; hit {
		t.Error("Bravo does not need Alpha")
	}
}

func TestConditionFromSources(t *testing.T) {
	f := newFakeSources()
	f.gateways[0].Status.Links[1] = GatewayLink{LinkID: "link-st01", Up: false}
	f.qc.SOH = append(f.qc.SOH, struct {
		Station      string             `json:"station"`
		BatteryV     *float64           `json:"battery_v"`
		TemperatureC *float64           `json:"temperature_c"`
		MassPct      map[string]float64 `json:"mass_position_pct"`
		Flags        []Flag             `json:"flags"`
	}{Station: "XX_ST04", BatteryV: fptr(11.4), MassPct: map[string]float64{"Z": -60, "N": 3}, Flags: []Flag{{Kind: "battery-low", Severity: "fault"}, {Kind: "mass-position", Severity: "warning"}}})
	w := world(t, f)
	st01 := w.States["ST01"]
	if st01.Condition != Down || st01.Reasons[0] != "upstream:link-st01" {
		t.Errorf("ST01 %+v", st01)
	}
	if l := w.States["link-st01"]; l.Condition != Down || l.Reasons[0] != "link-down" || *l.Metrics.LossPct != 100 {
		t.Errorf("link-st01 %+v", l)
	}
	st04 := w.States["ST04"]
	if st04.Condition != Degraded || !slices.Contains(st04.Reasons, "battery-fault") || !slices.Contains(st04.Reasons, "mass-position") {
		t.Errorf("ST04 %+v", st04)
	}
	if *st04.Metrics.BatteryV != 11.4 || *st04.Metrics.MassMaxPct != 60 {
		t.Errorf("ST04 metrics %+v", st04.Metrics)
	}
	if r := w.States["ST01"]; r.Reported == nil || r.Desired == nil || r.Desired.ConfigVersion != 3 || r.Reported.AgentVersion != "0.1.0" {
		t.Errorf("ST01 configuration %+v %+v", r.Reported, r.Desired)
	}
}

// As of a past time: the day's snapshot with the later changes applied, for a link that went down and came back.
func TestAsOfReconstruction(t *testing.T) {
	fx := newFixture(t)
	fx.poll(0)
	start := fx.clock
	fx.src.set(func(f *fakeSources) { f.gateways[0].Status.Links[1].Up = false })
	fx.poll(2 * time.Hour)
	wentDown := fx.clock
	fx.src.set(func(f *fakeSources) { f.gateways[0].Status.Links[1].Up = true })
	fx.poll(3 * time.Hour)
	cameBack := fx.clock
	fx.poll(time.Hour)

	var snap Snapshot
	cond := func(at time.Time, id string) string {
		fx.must(200, "GET", "/v1/snapshot?at="+url.QueryEscape(iso(at)), adminTok, nil, &snap)
		if snap.Live {
			t.Fatalf("snapshot at %s is live", at)
		}
		for _, n := range snap.Nodes {
			if n.ID == id {
				return n.Condition
			}
		}
		return "missing"
	}
	if c := cond(start.Add(time.Hour), "ST01"); c != OK {
		t.Errorf("before the outage ST01 is %s", c)
	}
	if c := cond(wentDown.Add(time.Hour), "ST01"); c != Down {
		t.Errorf("during the outage ST01 is %s", c)
	}
	if c := cond(wentDown.Add(time.Hour), "link-st01"); c != Down {
		t.Errorf("during the outage link-st01 is %s", c)
	}
	if c := cond(cameBack.Add(10*time.Minute), "ST01"); c != OK {
		t.Errorf("after the outage ST01 is %s", c)
	}
	if c := cond(start.Add(-time.Hour), "ST01"); c != Unknown {
		t.Errorf("before the first record ST01 is %s, not unknown", c)
	}
	fx.refused(400, "RFC 3339", "GET", "/v1/snapshot?at=yesterday", adminTok, nil)
	fx.refused(422, "future", "GET", "/v1/snapshot?at="+url.QueryEscape(iso(fx.clock.Add(48*time.Hour))), adminTok, nil)
	fx.refused(422, "kept", "GET", "/v1/snapshot?at="+url.QueryEscape(iso(fx.clock.Add(-40*24*time.Hour))), adminTok, nil)

	var tl Timeline
	fx.must(200, "GET", "/v1/timeline?from="+url.QueryEscape(iso(start))+"&to="+url.QueryEscape(iso(fx.clock)), adminTok, nil, &tl)
	if row := tl.Nodes["ST01"]; !strings.Contains(row, "x") || row[0] != 'o' || len(row) != len(tl.Times) {
		t.Errorf("ST01 timeline %q", row)
	}
	fx.refused(400, "whole number of hours", "GET", "/v1/timeline?step_s=600", adminTok, nil)
	fx.refused(400, "before", "GET", "/v1/timeline?from="+url.QueryEscape(iso(fx.clock))+"&to="+url.QueryEscape(iso(start)), adminTok, nil)

	var ch struct{ Changes []Change }
	fx.must(200, "GET", "/v1/changes?node=ST01&from="+url.QueryEscape(iso(start)), adminTok, nil, &ch)
	var downs, ups int
	for _, c := range ch.Changes {
		if c.Source == "twin" && c.Kind == "condition" && c.NodeID == "ST01" {
			if c.To == Down {
				downs++
			} else if c.To == OK && c.From == Down {
				ups++
			}
		}
	}
	if downs != 1 || ups != 1 {
		t.Errorf("ST01 condition changes: %d down, %d up: %+v", downs, ups, ch.Changes)
	}
	if !slices.IsSortedFunc(ch.Changes, func(a, b Change) int { return b.At.Compare(a.At) }) {
		t.Error("changes are not newest first")
	}
	fx.refused(404, "no such node", "GET", "/v1/changes?node=nowhere", adminTok, nil)
}

func TestChangesMergedFromSources(t *testing.T) {
	fx := newFixture(t)
	day := fx.clock.Add(-24 * time.Hour)
	fx.src.set(func(f *fakeSources) {
		f.regChanges = []wire.ObjectEvent{{ID: "e1", At: day, Actor: "ana@x.test", ObjectType: "asset", ObjectID: "ast-pc", ObjectName: "//registry/assets/ast-pc", Kind: "maintenance", Summary: "Fan replaced"},
			{ID: "e2", At: day.Add(time.Hour), ObjectType: "site", ObjectID: "site-st04", Kind: "updated", Summary: "Fence"}}
		var inc Incident
		inc.Key, inc.OpenedAt, inc.Reason, inc.Root.Kind, inc.Root.ID = "gw-b-offline", day.Add(2*time.Hour), "gateway offline", "gateway", "gw-b"
		f.incidents = []Incident{inc}
		var sc Schedule
		sc.ID, sc.Station, sc.Title, sc.Name = "ms-1", "ST04", "Power check", "//planner/maintenance/ms-1"
		sc.Log = append(sc.Log, struct {
			ID    string     `json:"id"`
			Day   string     `json:"day"`
			At    *time.Time `json:"at"`
			By    string     `json:"by"`
			Notes string     `json:"notes"`
		}{ID: "ml-1", Day: day.Format("2006-01-02"), By: "tech@x.test", Notes: "ok"})
		f.maintenance = []Schedule{sc}
		var task Task
		task.ID, task.Title, task.Stations, task.Status = "t-1", "Replace battery", []string{"ST01"}, "done"
		task.Activity = append(task.Activity, struct {
			ID   string    `json:"id"`
			At   time.Time `json:"at"`
			By   string    `json:"by"`
			Kind string    `json:"kind"`
			From string    `json:"from"`
			To   string    `json:"to"`
		}{ID: "a-1", At: day.Add(3 * time.Hour), Kind: "status", From: "todo", To: "done"})
		f.tasks = []Task{task}
	})
	fx.poll(0)
	fx.poll(time.Minute)
	var ch struct{ Changes []Change }
	fx.must(200, "GET", "/v1/changes?from="+url.QueryEscape(iso(day.Add(-time.Hour))), adminTok, nil, &ch)
	by := map[string]Change{}
	for _, c := range ch.Changes {
		by[c.ID] = c
	}
	want := map[string]struct{ node, source, kind string }{
		"rg-e1": {"host:ast-pc", "registry", "visit"}, "rg-e2": {"ST04", "registry", "structure"},
		"pl-ml-1": {"ST04", "planner", "visit"}, "pt-a-1": {"ST01", "planner", "note"},
	}
	for id, w := range want {
		c, ok := by[id]
		if !ok || c.NodeID != w.node || c.Source != w.source || c.Kind != w.kind {
			t.Errorf("%s: %+v, want %+v", id, c, w)
		}
	}
	if c := by["hl-gw-b-offline-"+strconv.FormatInt(day.Add(2*time.Hour).Unix(), 10)]; c.NodeID != "gw:gw-b" || c.Source != "health" {
		t.Errorf("incident %+v", c)
	}
	if by["rg-e2"].Station != "ST04" {
		t.Errorf("a station's own place change belongs to the station: %+v", by["rg-e2"])
	}
}

func TestImpact(t *testing.T) {
	fx := newFixture(t)
	fx.src.set(func(f *fakeSources) {
		ev := CatalogueEvent{ID: "ev1", Time: fx.clock.Add(-time.Hour)}
		ev.Origin = &struct {
			Latitude  float64 `json:"latitude"`
			Longitude float64 `json:"longitude"`
		}{-7.54, 100.45}
		for _, st := range []string{"ST01", "ST02", "ST03", "ST04", "ST05"} {
			ev.Picks = append(ev.Picks, struct {
				SID   string `json:"sid"`
				Phase string `json:"phase"`
			}{"FDSN:XX_" + st + "_00_H_H_Z", "P"})
		}
		ev2 := ev
		ev2.ID, ev2.Picks = "ev2", ev.Picks[2:]
		f.events = []CatalogueEvent{ev, ev2}
	})
	fx.poll(0)
	var imp Impact
	fx.must(200, "POST", "/v1/impact", adminTok, map[string]any{"failed": []string{"gw:gw-a"}}, &imp)
	if len(imp.StationsLost) != 0 || len(imp.StationsDegraded) != 5 {
		t.Errorf("one gateway: lost %v degraded %v", imp.StationsLost, imp.StationsDegraded)
	}
	fx.must(200, "POST", "/v1/impact", adminTok, map[string]any{"failed": []string{"gw:gw-a", "gw:gw-b"}}, &imp)
	if len(imp.StationsLost) != 5 || imp.Summary.ChannelsLost == 0 {
		t.Errorf("both gateways: lost %v", imp.StationsLost)
	}
	fx.must(200, "POST", "/v1/impact", adminTok, map[string]any{"failed": []string{"site-pos-alpha"}}, &imp)
	if !slices.Equal(imp.StationsLost, []string{"ST01", "ST02", "ST04"}) {
		t.Errorf("Alpha: lost %v", imp.StationsLost)
	}
	// The failed post shows as failed; the post without stations is not affected.
	if !slices.ContainsFunc(imp.Affected, func(a Affected) bool { return a.ID == "site-pos-alpha" && a.Effect == Down }) {
		t.Errorf("the failed node is missing from affected: %+v", imp.Affected)
	}
	if slices.ContainsFunc(imp.Affected, func(a Affected) bool { return a.ID == "site-pos-bravo" }) {
		t.Error("Bravo is not affected")
	}
	// ev1 was picked by all five: it loses three and keeps two, so it can no longer be located. ev2 was picked by ST03,
	// ST04, ST05: it loses ST04 and was never locatable with three.
	if imp.Summary.EventsChecked != 2 || imp.Summary.EventsDegraded != 2 || imp.Summary.EventsUnlocatable != 1 {
		t.Errorf("events %+v", imp.Summary)
	}
	if imp.Summary.LocatableKm2After >= imp.Summary.LocatableKm2Before {
		t.Errorf("coverage did not shrink: %+v", imp.Summary)
	}
	fx.refused(400, "at least one", "POST", "/v1/impact", adminTok, map[string]any{"failed": []string{}})
	fx.refused(422, "unknown node", "POST", "/v1/impact", adminTok, map[string]any{"failed": []string{"nowhere"}})
	fx.refused(422, "platform", "POST", "/v1/impact", adminTok, map[string]any{"failed": []string{"platform"}})
	many := make([]string, 21)
	for i := range many {
		many[i] = "x" + strconv.Itoa(i)
	}
	fx.refused(400, "at most 20", "POST", "/v1/impact", adminTok, map[string]any{"failed": many})
}

func TestScenarios(t *testing.T) {
	fx := newFixture(t)
	fx.poll(0)
	var sc Scenario
	fx.must(201, "POST", "/v1/scenarios", analystTok, map[string]any{"title": " Alpha dark ", "failed": []string{"site-pos-alpha"}}, &sc)
	if sc.Title != "Alpha dark" || sc.Summary.StationsLost != 3 || sc.CreatedBy != "ana@x.test" || !strings.HasPrefix(sc.Name, "//twin.openkaldera.org/scenarios/") {
		t.Errorf("created %+v", sc)
	}
	fx.must(200, "PATCH", "/v1/scenarios/"+sc.ID, adminTok, map[string]any{"failed": []string{"gw:gw-a", "gw:gw-b"}}, &sc)
	if sc.Summary.StationsLost != 5 || sc.Title != "Alpha dark" {
		t.Errorf("patched %+v", sc)
	}
	var list struct{ Scenarios []Scenario }
	fx.must(200, "GET", "/v1/scenarios", viewerTok, nil, &list)
	if len(list.Scenarios) != 1 {
		t.Errorf("list %+v", list)
	}
	fx.refused(403, "forbidden", "POST", "/v1/scenarios", viewerTok, map[string]any{"title": "x", "failed": []string{"ST01"}})
	fx.refused(400, "title is required", "POST", "/v1/scenarios", adminTok, map[string]any{"failed": []string{"ST01"}})
	fx.refused(400, "120", "POST", "/v1/scenarios", adminTok, map[string]any{"title": strings.Repeat("x", 121), "failed": []string{"ST01"}})
	fx.refused(422, "unknown node", "PATCH", "/v1/scenarios/"+sc.ID, adminTok, map[string]any{"failed": []string{"nope"}})
	fx.refused(404, "no such scenario", "GET", "/v1/scenarios/nope", adminTok, nil)
	fx.must(204, "DELETE", "/v1/scenarios/"+sc.ID, adminTok, nil, nil)
	fx.refused(404, "no such scenario", "DELETE", "/v1/scenarios/"+sc.ID, adminTok, nil)
}

// sohSeries is a battery falling 0.05 V a day (with a daily swing) and a mass position drifting, over 20 days.
func sohSeries(now time.Time, days int, slope float64) []SOHReading {
	var out []SOHReading
	for h := days * 24; h > 0; h-- {
		at := now.Add(-time.Duration(h) * time.Hour)
		d := float64(days*24-h) / 24
		v := 12.6 - slope*d + 0.1*math.Sin(2*math.Pi*float64(at.Hour())/24)
		out = append(out, SOHReading{At: at, BatteryV: fptr(v), MassPos: map[string]float64{"Z": 5 + 0.1*d, "N": 1}})
	}
	return out
}

// A trend this flat would cross in the year 14000 or so, a time JSON cannot carry.
func TestANearlyFlatTrendNeverCrosses(t *testing.T) {
	now := float64(time.Date(2026, 12, 25, 5, 51, 0, 0, time.UTC).UnixMilli())
	line := func(perDay float64) *fit {
		var s []sample
		for i := 0; i < 20; i++ {
			at := now - float64(20-i)*dayMs
			s = append(s, sample{at, 12.6 + perDay*(at-now)/dayMs})
		}
		return fitLine(s)
	}
	if at := line(-1e-7).crossing(12, true, now); at != nil {
		t.Errorf("a flat trend crosses at %v", msTime(*at))
	}
	if at := line(-0.05).crossing(12, true, now); at == nil || math.Abs((*at-now)/dayMs-12) > 0.01 {
		t.Errorf("a falling trend crosses at %v, want in 12 days", at)
	}
}

func TestForecastsAndPredictions(t *testing.T) {
	fx := newFixture(t)
	fx.src.set(func(f *fakeSources) {
		f.soh["XX_ST04"] = sohSeries(fx.clock, 20, 0.05)
		f.soh["XX_ST01"] = sohSeries(fx.clock, 20, 0)
	})
	fx.poll(0)
	if err := fx.svc.RunForecasts(context.Background()); err != nil {
		t.Fatal(err)
	}
	var fcs struct{ Forecasts []Forecast }
	fx.must(200, "GET", "/v1/forecasts?station=ST04", adminTok, nil, &fcs)
	var battery *Forecast
	for i, f := range fcs.Forecasts {
		if f.Metric == "battery_v" {
			battery = &fcs.Forecasts[i]
		}
	}
	if battery == nil || battery.CrossesWarningAt == nil || battery.SlopePerDay > -0.04 || len(battery.Projection) != 31 || battery.Direction != "falling" {
		t.Fatalf("ST04 battery forecast %+v", battery)
	}
	if !strings.Contains(battery.Method, "daily minimum") || len(battery.History) < 18 {
		t.Errorf("method %q, %d days", battery.Method, len(battery.History))
	}
	var preds struct{ Predictions []Prediction }
	fx.must(200, "GET", "/v1/predictions", adminTok, nil, &preds)
	if len(preds.Predictions) != 1 {
		t.Fatalf("predictions %+v", preds.Predictions)
	}
	p := preds.Predictions[0]
	if p.Kind != "battery" || p.Station != "ST04" || p.State != PredOpen || p.Suggested.Action != "replace_battery" || p.Due.After(p.CrossesAt) {
		t.Errorf("prediction %+v", p)
	}
	// A flat battery and a station without history give no prediction.
	for _, x := range preds.Predictions {
		if x.Station == "ST01" || x.Station == "ST02" {
			t.Errorf("unexpected prediction %+v", x)
		}
	}
	fx.must(200, "GET", "/v1/forecasts?station=ST02", adminTok, nil, &fcs)
	if len(fcs.Forecasts) != 0 {
		t.Errorf("ST02 has no state-of-health history but got %+v", fcs.Forecasts)
	}

	path := "/v1/predictions/" + p.ID
	var summary Summary
	fx.must(200, "GET", "/v1/summary", adminTok, nil, &summary)
	if summary.Stations.Total != 5 || summary.Gateways.Total != 2 || summary.ForecastIssues14d < 1 || summary.OpenPredictions < 1 {
		t.Errorf("summary %+v", summary)
	}
	fx.refused(400, "reason is required", "POST", path+"/dismiss", adminTok, map[string]any{})
	fx.refused(403, "forbidden", "POST", path+"/dismiss", viewerTok, map[string]any{"reason": "x"})
	fx.must(200, "POST", path+"/dismiss", analystTok, map[string]any{"reason": "Battery replaced yesterday"}, &p)
	if p.State != PredDismissed || p.DismissedBy != "ana@x.test" {
		t.Errorf("dismissed %+v", p)
	}
	fx.refused(409, "already dismissed", "POST", path+"/dismiss", analystTok, map[string]any{"reason": "again"})
	// A refit keeps the decision.
	_ = fx.svc.RunForecasts(context.Background())
	fx.must(200, "GET", path, adminTok, nil, &p)
	if p.State != PredDismissed {
		t.Errorf("refit lost the dismissal: %+v", p)
	}
	fx.must(200, "POST", path+"/restore", analystTok, nil, &p)
	fx.refused(409, "only a dismissed", "POST", path+"/restore", analystTok, nil)
	fx.refused(400, "task_id", "POST", path+"/task", analystTok, map[string]any{})
	fx.must(200, "POST", path+"/task", analystTok, map[string]any{"task_id": "t-9", "task_name": "//planner.openkaldera.org/tasks/t-9"}, &p)
	if p.State != PredPlanned || p.TaskID != "t-9" {
		t.Errorf("planned %+v", p)
	}
	fx.refused(409, "already recorded", "POST", path+"/task", analystTok, map[string]any{"task_id": "t-10"})
	fx.refused(409, "close the task", "POST", path+"/dismiss", analystTok, map[string]any{"reason": "x"})
	fx.refused(404, "no such prediction", "POST", "/v1/predictions/nope/dismiss", analystTok, map[string]any{"reason": "x"})

	// The prediction closes when its Planner task is done.
	fx.src.set(func(f *fakeSources) { f.tasks = []Task{{ID: "t-9", Status: "done"}} })
	_ = fx.svc.RunForecasts(context.Background())
	fx.must(200, "GET", path, adminTok, nil, &p)
	if p.State != PredClosed {
		t.Errorf("task done but prediction %+v", p)
	}
	fx.must(200, "GET", "/v1/predictions", adminTok, nil, &preds)
	for _, x := range preds.Predictions {
		if x.ID == p.ID {
			t.Error("closed predictions are listed only with state=closed")
		}
	}
	fx.must(200, "GET", "/v1/summary", adminTok, nil, &summary)
	if summary.ForecastIssues14d != 0 {
		t.Errorf("a closed prediction is no issue: %+v", summary)
	}
}

// A short history is fitted hourly with little weight: a forecast, but not confident enough for a prediction.
func TestShortHistoryGivesNoPrediction(t *testing.T) {
	fx := newFixture(t)
	fx.src.set(func(f *fakeSources) { f.soh["XX_ST04"] = sohSeries(fx.clock, 1, 0.3) })
	fx.poll(0)
	_ = fx.svc.RunForecasts(context.Background())
	var fcs struct{ Forecasts []Forecast }
	fx.must(200, "GET", "/v1/forecasts?node=ST04", adminTok, nil, &fcs)
	if len(fcs.Forecasts) == 0 || !strings.Contains(fcs.Forecasts[0].Method, "hourly") || fcs.Forecasts[0].Confidence >= minConfidence {
		t.Fatalf("short history forecast %+v", fcs.Forecasts)
	}
	var preds struct{ Predictions []Prediction }
	fx.must(200, "GET", "/v1/predictions", adminTok, nil, &preds)
	if len(preds.Predictions) != 0 {
		t.Errorf("predictions from one day of data: %+v", preds.Predictions)
	}
}

// A caller who reads only ST01 and ST04 sees nothing of the other stations, the gateways or the platform-wide sources,
// in any read.
func TestRestrictedCallerSeesLess(t *testing.T) {
	fx := newFixture(t)
	fx.src.set(func(f *fakeSources) {
		f.soh["XX_ST04"] = sohSeries(fx.clock, 20, 0.05)
		f.soh["XX_ST03"] = sohSeries(fx.clock, 20, 0.05)
		f.regChanges = []wire.ObjectEvent{{ID: "e3", At: fx.clock.Add(-time.Hour), ObjectType: "site", ObjectID: "site-st03", Kind: "updated", Summary: "ST03 fence"},
			{ID: "e4", At: fx.clock.Add(-time.Hour), ObjectType: "site", ObjectID: "site-st04", Kind: "updated", Summary: "ST04 fence"}}
	})
	fx.poll(0)
	fx.src.set(func(f *fakeSources) { f.gateways[0].Status.Links[1].Up = false })
	fx.poll(2 * time.Hour)
	fx.src.set(func(f *fakeSources) { f.gateways[0].Status.Links[1].Up = true })
	fx.poll(2 * time.Hour)
	_ = fx.svc.RunForecasts(context.Background())

	hidden := []string{"ST02", "ST03", "ST05", "gw:gw-a", "gw:gw-b", "link-st03", "site-pos-charlie", "host:ast-pc"}
	var g Graph
	fx.must(200, "GET", "/v1/graph", restrictedTok, nil, &g)
	var ids []string
	for _, n := range g.Nodes {
		ids = append(ids, n.ID)
	}
	for _, want := range []string{"ST01", "ST04", "link-st01", "power:site-st01"} {
		if !slices.Contains(ids, want) {
			t.Errorf("graph lacks %s: %v", want, ids)
		}
	}
	for _, h := range hidden {
		if slices.Contains(ids, h) {
			t.Errorf("graph shows %s", h)
		}
	}
	for _, e := range g.Edges {
		if !slices.Contains(ids, e.From) || !slices.Contains(ids, e.To) {
			t.Errorf("edge to a hidden node %+v", e)
		}
	}
	var full Graph
	fx.must(200, "GET", "/v1/graph", viewerTok, nil, &full)
	if len(full.Nodes) <= len(g.Nodes) {
		t.Errorf("the platform viewer sees %d nodes, the restricted caller %d", len(full.Nodes), len(g.Nodes))
	}

	var snap Snapshot
	fx.must(200, "GET", "/v1/snapshot?at="+url.QueryEscape(iso(fx.clock.Add(-3*time.Hour))), restrictedTok, nil, &snap)
	for _, n := range snap.Nodes {
		if slices.Contains(hidden, n.ID) {
			t.Errorf("past snapshot shows %s", n.ID)
		}
		if n.Metrics != nil && n.Metrics.LossPct != nil {
			t.Errorf("the gateway's link probe is platform-wide: %s %+v", n.ID, n.Metrics)
		}
	}
	fx.must(200, "GET", "/v1/snapshot", restrictedTok, nil, &snap)
	if len(snap.Nodes) != len(g.Nodes) {
		t.Errorf("live snapshot %d nodes, graph %d", len(snap.Nodes), len(g.Nodes))
	}
	var tl Timeline
	fx.must(200, "GET", "/v1/timeline", restrictedTok, nil, &tl)
	for _, h := range hidden {
		if _, ok := tl.Nodes[h]; ok {
			t.Errorf("timeline shows %s", h)
		}
	}
	var ch struct{ Changes []Change }
	fx.must(200, "GET", "/v1/changes", restrictedTok, nil, &ch)
	sawOwn := false
	for _, c := range ch.Changes {
		if slices.Contains(hidden, c.NodeID) || c.NodeID == "" || strings.Contains(c.Summary, "ST03") {
			t.Errorf("changes show %+v", c)
		}
		sawOwn = sawOwn || c.ID == "rg-e4"
	}
	if !sawOwn {
		t.Error("the caller's own station's registry change is missing")
	}
	fx.refused(404, "no such node", "GET", "/v1/changes?node=ST03", restrictedTok, nil)
	var imp Impact
	fx.refused(422, "unknown node", "POST", "/v1/impact", restrictedTok, map[string]any{"failed": []string{"site-pos-charlie"}})
	fx.must(200, "POST", "/v1/impact", restrictedTok, map[string]any{"failed": []string{"link-st01"}}, &imp)
	if imp.Summary.StationsTotal != 2 || !slices.Equal(imp.StationsLost, []string{"ST01"}) {
		t.Errorf("impact %+v", imp.Summary)
	}
	for _, a := range imp.Affected {
		if slices.Contains(hidden, a.ID) {
			t.Errorf("impact shows %s", a.ID)
		}
	}
	var fcs struct{ Forecasts []Forecast }
	fx.must(200, "GET", "/v1/forecasts", restrictedTok, nil, &fcs)
	for _, f := range fcs.Forecasts {
		if slices.Contains(hidden, f.NodeID) {
			t.Errorf("forecast for %s", f.NodeID)
		}
	}
	var preds struct{ Predictions []Prediction }
	fx.must(200, "GET", "/v1/predictions", restrictedTok, nil, &preds)
	if len(preds.Predictions) != 1 || preds.Predictions[0].Station != "ST04" {
		t.Errorf("predictions %+v", preds.Predictions)
	}
	fx.must(200, "GET", "/v1/predictions", adminTok, nil, &preds)
	var st03 string
	for _, p := range preds.Predictions {
		if p.Station == "ST03" {
			st03 = p.ID
		}
	}
	if st03 == "" {
		t.Fatal("the admin sees ST03's prediction")
	}
	fx.refused(404, "no such prediction", "GET", "/v1/predictions/"+st03, restrictedTok, nil)
	var sum Summary
	fx.must(200, "GET", "/v1/summary", restrictedTok, nil, &sum)
	if sum.Stations.Total != 2 || sum.Gateways.Total != 0 {
		t.Errorf("summary %+v", sum)
	}
	// Scenarios and decisions are the platform's.
	fx.refused(403, "forbidden", "GET", "/v1/scenarios", restrictedTok, nil)
	fx.refused(403, "forbidden", "GET", "/v1/graph", outsiderTok, nil)
	fx.refused(401, "unauthorized", "GET", "/v1/graph", "", nil)
}

// A restricted place's coordinates go only to precise-location readers, as the registry gives them.
func TestRestrictedCoordinates(t *testing.T) {
	fx := newFixture(t)
	fx.poll(0)
	located := func(tok string) map[string]bool {
		var g Graph
		fx.must(200, "GET", "/v1/graph", tok, nil, &g)
		out := map[string]bool{}
		for _, n := range g.Nodes {
			out[n.ID] = n.Lon != nil
		}
		return out
	}
	if a := located(adminTok); !a["ST01"] || !a["ST04"] {
		t.Errorf("admin %v", a)
	}
	if v := located(viewerTok); v["ST01"] || !v["ST04"] {
		t.Errorf("a viewer must not get ST01's coordinates: %v", v)
	}
	if r := located(restrictedTok); !r["ST01"] {
		t.Errorf("a precise reader of ST01 gets them: %v", r)
	}
	var imp Impact
	fx.must(200, "POST", "/v1/impact", viewerTok, map[string]any{"failed": []string{"ST04"}}, &imp)
	all := 0
	for _, c := range imp.Coverage.Before {
		all += c
	}
	if all == 0 {
		t.Error("coverage from the stations the viewer may locate")
	}
}

func TestSourceOutageKeepsLastReading(t *testing.T) {
	fx := newFixture(t)
	fx.poll(0)
	fx.src.set(func(f *fakeSources) { f.down["registry"] = true; f.down["device"] = true })
	fx.poll(time.Minute)
	var g Graph
	fx.must(200, "GET", "/v1/graph", adminTok, nil, &g)
	if len(g.Nodes) < 10 {
		t.Errorf("the graph went away with the registry: %d nodes", len(g.Nodes))
	}
	if err := fx.svc.Ready(context.Background()); err != nil {
		t.Error(err)
	}
}

func TestNotReadyBeforeFirstRegistryRead(t *testing.T) {
	fx := newFixture(t)
	fx.src.set(func(f *fakeSources) { f.down["registry"] = true })
	fx.poll(0)
	if fx.svc.Ready(context.Background()) == nil {
		t.Error("ready without the registry")
	}
}

func TestCoverageScreening(t *testing.T) {
	if q := quality(4, 170); q != 3 {
		t.Errorf("four stations around: %d", q)
	}
	if q := quality(3, 250); q != 2 {
		t.Errorf("three with a gap of 250: %d", q)
	}
	if q := quality(5, 300); q != 1 {
		t.Errorf("five on one side: %d", q)
	}
	if gap := azimuthalGap([]float64{10, 100, 190, 280}); gap != 90 {
		t.Errorf("gap %v", gap)
	}
	if d := distanceKm(LonLat{110, -7}, LonLat{110, -7.1}); math.Abs(d-11.12) > 0.05 {
		t.Errorf("distance %v", d)
	}
}
