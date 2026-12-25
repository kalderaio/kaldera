package lahar

import (
	"context"
	"slices"
	"testing"
	"time"
)

func reasonKinds(a map[string]any) []string {
	var out []string
	for _, r := range objs(a["reasons"]) {
		out = append(out, r["kind"].(string)+":"+r["level"].(string))
	}
	return out
}

func TestOverviewEvaluatesTheSample(t *testing.T) {
	fx := newFixture(t)
	o := fx.must(200, "GET", "/v1/overview?volcano=volcano1", viewerTok, nil)
	if o["volcano_id"] != "volcano1" || len(objs(o["rivers"])) != 5 {
		t.Fatalf("overview: %v", o["volcano_id"])
	}
	alarms := objs(o["alarms"])
	gamma := byKey(alarms, "river_id", "gamma")
	if gamma["state"] != "flow" || gamma["flow_event_id"] != "fe-gamma-now" || gamma["name"] != "//lahar.openkaldera.org/alarms/gamma" {
		t.Fatalf("gamma: %v", gamma)
	}
	if k := reasonKinds(gamma); k[0] != "flow:flow" || !slices.Contains(k, "rain_1h:warning") {
		t.Fatalf("gamma reasons: %v", k)
	}
	if s := byKey(alarms, "river_id", "pi")["state"]; s != "normal" {
		t.Fatalf("pi: %v", s)
	}
	if s := byKey(alarms, "river_id", "beta")["state"]; s != "watch" {
		t.Fatalf("beta: %v", s)
	}
	gauges := objs(o["gauges"])
	if byKey(gauges, "gauge_id", "rg-delta")["state"] != "late" || byKey(gauges, "gauge_id", "rg-st03")["state"] != "reporting" {
		t.Fatalf("gauge states: %v", gauges)
	}
	dets := objs(o["detectors"])
	if byKey(dets, "detector_id", "fd-k1")["state"] != "offline" || byKey(dets, "detector_id", "fd-g3")["state"] != "flow" {
		t.Fatalf("detector states: %v", dets)
	}
	fx.advance(80 * time.Minute)
	o = fx.must(200, "GET", "/v1/overview", viewerTok, nil)
	if byKey(objs(o["gauges"]), "gauge_id", "rg-delta")["state"] != "stopped" {
		t.Fatal("Delta is stopped after an hour without data")
	}
}

func TestReadsNeedAViewerAndChangesTheirRole(t *testing.T) {
	fx := newFixture(t)
	fx.must(401, "GET", "/v1/rivers", "", nil)
	fx.must(403, "POST", "/v1/rivers", viewerTok, map[string]any{})
	fx.must(403, "PUT", "/v1/rivers/gamma/thresholds", operatorTok, map[string]any{})
	fx.must(403, "POST", "/v1/alarms/gamma/acknowledge", viewerTok, map[string]any{"note": "x"})
	fx.must(403, "POST", "/v1/alarms/gamma/warnings", analystTok, map[string]any{"broadcast_id": "b", "title": "t"})
	fx.must(403, "POST", "/v1/flow-events/fe-gamma-now/confirm", operatorTok, nil)
	fx.must(403, "POST", "/v1/lahars", viewerTok, map[string]any{})
	fx.must(403, "POST", "/v1/readings", adminTok, map[string]any{})
}

func TestRivers(t *testing.T) {
	fx := newFixture(t)
	if n := len(objs(fx.must(200, "GET", "/v1/rivers?volcano=volcano1", viewerTok, nil)["rivers"])); n != 5 {
		t.Fatalf("%d rivers", n)
	}
	line := [][]float64{{100.44, -7.55}, {100.44, -7.60}, {100.45, -7.65}}
	ring := [][]float64{{100.43, -7.55}, {100.46, -7.55}, {100.46, -7.60}, {100.43, -7.55}}
	fx.refused(400, "catchment is required", "POST", "/v1/rivers", reviewerTok, map[string]any{"display_name": "Zeta", "volcano_id": "volcano1", "channel": line})
	fx.refused(400, "end where it starts", "POST", "/v1/rivers", reviewerTok, map[string]any{"display_name": "Zeta", "volcano_id": "volcano1", "channel": line,
		"catchment": [][]float64{{100.43, -7.55}, {100.46, -7.55}, {100.46, -7.60}, {100.44, -7.6}}})
	fx.refused(409, "already exists", "POST", "/v1/rivers", reviewerTok, map[string]any{"display_name": "gamma", "volcano_id": "volcano1", "channel": line, "catchment": ring})
	r := fx.must(201, "POST", "/v1/rivers", reviewerTok, map[string]any{"display_name": "Zeta", "volcano_id": "volcano1", "channel": line, "catchment": ring})
	id := r["id"].(string)
	if r["sector"] != "S" || r["name"] != "//lahar.openkaldera.org/rivers/"+id {
		t.Fatalf("river: %v", r)
	}
	r = fx.must(200, "PATCH", "/v1/rivers/"+id, reviewerTok, map[string]any{"deposit": map[string]any{"volume_m3": 1000, "source": "survey", "note": "x"}})
	if r["deposit"].(map[string]any)["volume_m3"] != 1000.0 {
		t.Fatalf("deposit: %v", r["deposit"])
	}
	fx.refused(400, "source must be one of", "PATCH", "/v1/rivers/"+id, reviewerTok, map[string]any{"deposit": map[string]any{"source": "guess"}})
	p := fx.must(201, "POST", "/v1/points", reviewerTok, map[string]any{"river_id": id, "display_name": "Zeta bridge", "kind": "bridge", "distance_km": 5})
	if p["lat"].(float64) > -7.59 {
		t.Fatalf("a point without a position is put on the channel: %v", p)
	}
	fx.must(201, "POST", "/v1/detectors", reviewerTok, map[string]any{"river_id": id, "display_name": "Zeta AFM", "kind": "afm", "distance_km": 3})
	g := fx.must(200, "PATCH", "/v1/gauges/rg-echo", reviewerTok, map[string]any{"river_ids": []string{id}})
	if g["river_ids"].([]any)[0] != id {
		t.Fatalf("gauge: %v", g)
	}
	fx.must(204, "DELETE", "/v1/rivers/"+id, reviewerTok, nil)
	if n := len(objs(fx.must(200, "GET", "/v1/points?river="+id, viewerTok, nil)["points"])); n != 0 {
		t.Fatal("a river's points go with it")
	}
	if g := fx.must(200, "GET", "/v1/gauges", viewerTok, nil); len(byKey(objs(g["gauges"]), "id", "rg-echo")["river_ids"].([]any)) != 0 {
		t.Fatal("a deleted river is unassigned from gauges")
	}
	fx.refused(409, "cannot be deleted", "DELETE", "/v1/rivers/gamma", reviewerTok, nil)
	fx.refused(404, "river nope not found", "GET", "/v1/rivers/nope", viewerTok, nil)
}

func TestThresholds(t *testing.T) {
	fx := newFixture(t)
	th := map[string]any{
		"rain_1h_mm": map[string]any{"watch": 20, "warning": 40}, "rain_3h_mm": map[string]any{"watch": 40, "warning": 70},
		"rain_24h_mm": map[string]any{"watch": 80, "warning": 120}, "event_total_mm": map[string]any{"watch": 60, "warning": 100},
		"id_curve": map[string]any{"watch": map[string]any{"a": 30, "b": 0.6}, "warning": map[string]any{"a": 45, "b": 0.6}},
		"flow":     map[string]any{"watch": 300, "detection": 800, "min_duration_s": 120},
	}
	set := func(k string, v any) map[string]any {
		c := map[string]any{}
		for x, y := range th {
			c[x] = y
		}
		c[k] = v
		return c
	}
	fx.refused(400, "rain_1h_mm: watch must be below warning", "PUT", "/v1/rivers/pi/thresholds", reviewerTok, set("rain_1h_mm", map[string]any{"watch": 50, "warning": 40}))
	fx.refused(400, "watch curve must lie below", "PUT", "/v1/rivers/pi/thresholds", reviewerTok, set("id_curve", map[string]any{"watch": map[string]any{"a": 50, "b": 0.6}, "warning": map[string]any{"a": 45, "b": 0.6}}))
	fx.refused(400, "flow: watch must be below detection", "PUT", "/v1/rivers/pi/thresholds", reviewerTok, set("flow", map[string]any{"watch": 900, "detection": 800, "min_duration_s": 60}))
	fx.refused(400, "min_duration_s must be between 0 and 3600", "PUT", "/v1/rivers/pi/thresholds", reviewerTok, set("flow", map[string]any{"watch": 1, "detection": 800, "min_duration_s": 7200}))
	// Lowering Pi's hourly thresholds below its rain puts it on watch.
	a := fx.must(200, "GET", "/v1/alarms/pi", viewerTok, nil)
	if a["state"] != "normal" {
		t.Fatalf("pi: %v", a["state"])
	}
	fx.must(200, "PUT", "/v1/rivers/pi/thresholds", reviewerTok, set("rain_1h_mm", map[string]any{"watch": 0.5, "warning": 300}))
	if a := fx.must(200, "GET", "/v1/alarms/pi", viewerTok, nil); a["state"] != "watch" {
		t.Fatalf("pi after: %v", a["state"])
	}
	w := fx.must(200, "PUT", "/v1/rivers/pi/warning", reviewerTok, map[string]any{"template_id": "tpl-evac", "group_ids": []string{"g-a", "g-a"}, "area": "Village 5"})
	if ws := w["warning"].(map[string]any); ws["template_id"] != "tpl-evac" || len(ws["group_ids"].([]any)) != 1 {
		t.Fatalf("warning: %v", ws)
	}
}

func TestRainAndFlowSeries(t *testing.T) {
	fx := newFixture(t)
	fx.refused(400, "either gauge or river", "GET", "/v1/rain/series", viewerTok, nil)
	fx.refused(400, "step must be 600 or 3600", "GET", "/v1/rain/series?gauge=rg-st03&step=60", viewerTok, nil)
	fx.refused(400, "at most 31 days", "GET", "/v1/rain/series?gauge=rg-st03&from=2026-09-01T00:00:00Z", viewerTok, nil)
	s := fx.must(200, "GET", "/v1/rain/series?gauge=rg-bravo", viewerTok, nil)
	if len(s["values"].([]any)) != 144 || len(objs(s["gaps"])) != 1 || s["completeness"].(float64) >= 1 {
		t.Fatalf("bravo series: %d values, gaps %v, %v", len(s["values"].([]any)), s["gaps"], s["completeness"])
	}
	h := fx.must(200, "GET", "/v1/rain/series?river=gamma&step=3600", viewerTok, nil)
	if len(h["values"].([]any)) != 24 {
		t.Fatalf("hourly: %d", len(h["values"].([]any)))
	}
	fx.refused(400, "days must be", "GET", "/v1/rain/history?river=gamma&days=91", viewerTok, nil)
	hist := fx.must(200, "GET", "/v1/rain/history?river=gamma&days=14", viewerTok, nil)
	if len(objs(hist["days"])) < 14 || len(objs(hist["events"])) == 0 {
		t.Fatalf("history: %v", hist)
	}
	f := fx.must(200, "GET", "/v1/flow/series?detector=fd-g1", viewerTok, nil)
	if f["step_s"] != 60.0 || f["unit"] != "counts" {
		t.Fatalf("flow: %v %v", f["step_s"], f["unit"])
	}
	peak := 0.0
	for _, v := range f["values"].([]any) {
		if v != nil && v.(float64) > peak {
			peak = v.(float64)
		}
	}
	if peak < 2000 {
		t.Fatalf("fd-g1 peak %v", peak)
	}
	if f := fx.must(200, "GET", "/v1/flow/series?detector=fd-p2&from=2026-11-18T08:00:00Z", viewerTok, nil); f["step_s"] != 900.0 || f["unit"] != "cm" {
		t.Fatalf("water level: %v %v", f["step_s"], f["unit"])
	}
	fx.refused(400, "detector is required", "GET", "/v1/flow/series", viewerTok, nil)
}

func TestFlowDetectionsAndReview(t *testing.T) {
	fx := newFixture(t)
	fx.refused(400, "status must be", "GET", "/v1/flow-events?status=open", viewerTok, nil)
	pending := objs(fx.must(200, "GET", "/v1/flow-events?status=pending", viewerTok, nil)["events"])
	if len(pending) != 1 || pending[0]["id"] != "fe-gamma-now" {
		t.Fatalf("pending: %v", pending)
	}
	e := pending[0]
	if v := e["front_speed_ms"].(float64); v < 3 || v > 6 {
		t.Fatalf("front speed %v", v)
	}
	arr := objs(e["arrivals"])
	if len(arr) != 5 || arr[0]["point_id"] != "pt-g-sand3" || arr[0]["passed"] != true || arr[4]["passed"] != false {
		t.Fatalf("arrivals: %v", arr)
	}
	fx.refused(400, "note is required", "POST", "/v1/flow-events/fe-gamma-now/reject", analystTok, map[string]any{})
	c := fx.must(200, "POST", "/v1/flow-events/fe-gamma-now/confirm", analystTok, map[string]any{"note": "seen on camera"})
	if c["status"] != "confirmed" || c["review"].(map[string]any)["by"] != analyst {
		t.Fatalf("confirmed: %v", c)
	}
	fx.refused(409, "already confirmed", "POST", "/v1/flow-events/fe-gamma-now/reject", analystTok, map[string]any{"note": "x"})
	fx.refused(404, "flow event nope not found", "GET", "/v1/flow-events/nope", viewerTok, nil)
	fx.refused(409, "set it inactive", "DELETE", "/v1/detectors/fd-g1", reviewerTok, nil)
}

func TestDetectionJobOpensAndExtendsDetections(t *testing.T) {
	fx := newFixture(t)
	ctx := context.Background()
	at := fx.now().Truncate(time.Minute)
	post := func(det string, from time.Time, mins int, amp float64) {
		var rs []map[string]any
		for i := 0; i < mins; i++ {
			rs = append(rs, map[string]any{"detector_id": det, "at": from.Add(time.Duration(i) * time.Minute).Format(time.RFC3339), "value": amp})
		}
		fx.must(202, "POST", "/v1/readings", feederTok, map[string]any{"readings": rs})
	}
	fx.refused(400, "either gauge_id or detector_id", "POST", "/v1/readings", feederTok, map[string]any{"readings": []map[string]any{{"at": at.Format(time.RFC3339), "value": 1}}})
	fx.refused(400, "unknown detector:nope", "POST", "/v1/readings", feederTok, map[string]any{"readings": []map[string]any{{"detector_id": "nope", "at": at.Format(time.RFC3339), "value": 1}}})
	fx.refused(400, "value must be between 0 and 500", "POST", "/v1/readings", feederTok, map[string]any{"readings": []map[string]any{{"gauge_id": "rg-echo", "at": at.Format(time.RFC3339), "value": 900}}})

	// One minute above detection is not enough on Pi (two are needed).
	post("fd-p1", at.Add(-10*time.Minute), 1, 1500)
	if n, err := fx.svc.DetectOnce(ctx); err != nil || n != 0 {
		t.Fatalf("detect: %d %v", n, err)
	}
	post("fd-p1", at.Add(-9*time.Minute), 2, 1600)
	if n, _ := fx.svc.DetectOnce(ctx); n != 1 {
		t.Fatalf("opened %d", n)
	}
	if n, _ := fx.svc.DetectOnce(ctx); n != 0 {
		t.Fatal("a second pass opens nothing new")
	}
	evs := objs(fx.must(200, "GET", "/v1/flow-events?river=pi&status=pending", viewerTok, nil)["events"])
	if len(evs) != 1 || len(objs(evs[0]["stations"])) != 1 || objs(evs[0]["stations"])[0]["peak"] != 1600.0 {
		t.Fatalf("pi detections: %v", evs)
	}
	if a := fx.must(200, "GET", "/v1/alarms/pi", viewerTok, nil); a["state"] != "flow" || a["flow_event_id"] != evs[0]["id"] {
		t.Fatalf("pi alarm: %v", a["state"])
	}
	// The water-level gauge downstream never detects; a second AFM would. Add one and let it see the front.
	fx.must(201, "POST", "/v1/detectors", reviewerTok, map[string]any{"id": "x", "river_id": "pi", "display_name": "Pi AFM 3", "kind": "afm", "distance_km": 9})
	dets := objs(fx.must(200, "GET", "/v1/detectors?river=pi", viewerTok, nil)["detectors"])
	post(dets[1]["id"].(string), at.Add(-4*time.Minute), 3, 1200)
	fx.svc.DetectOnce(ctx)
	e := fx.must(200, "GET", "/v1/flow-events/"+evs[0]["id"].(string), viewerTok, nil)
	if len(objs(e["stations"])) != 2 || e["front_speed_ms"] == nil {
		t.Fatalf("extended: %v", e)
	}
}

func TestAcknowledgeAndWarnings(t *testing.T) {
	fx := newFixture(t)
	fx.refused(400, "note is required", "POST", "/v1/alarms/gamma/acknowledge", operatorTok, map[string]any{})
	fx.refused(409, "nothing to acknowledge", "POST", "/v1/alarms/pi/acknowledge", operatorTok, map[string]any{"note": "x"})
	a := fx.must(200, "POST", "/v1/alarms/gamma/acknowledge", operatorTok, map[string]any{"note": "Posts informed"})
	if ack := a["acknowledged"].(map[string]any); ack["by"] != operator || ack["note"] != "Posts informed" {
		t.Fatalf("ack: %v", a["acknowledged"])
	}
	fx.refused(409, "already acknowledged by "+operator, "POST", "/v1/alarms/gamma/acknowledge", analystTok, map[string]any{"note": "x"})
	fx.refused(400, "title is required", "POST", "/v1/alarms/gamma/warnings", operatorTok, map[string]any{"broadcast_id": "bc-1"})
	w := fx.must(201, "POST", "/v1/alarms/gamma/warnings", operatorTok, map[string]any{"broadcast_id": "bc-1", "title": "Lahar warning: Gamma"})
	ws := objs(w["warnings"])
	if len(ws) != 1 || ws[0]["state"] != "flow" || ws[0]["by"] != operator {
		t.Fatalf("warnings: %v", ws)
	}
	// Three hours on, the detection no longer holds Gamma at flow: the state changed, the acknowledgement lapses.
	fx.advance(3 * time.Hour)
	a = fx.must(200, "GET", "/v1/alarms/gamma", viewerTok, nil)
	if a["state"] == "flow" || a["acknowledged"] != nil {
		t.Fatalf("later: %v %v", a["state"], a["acknowledged"])
	}
}

func TestLahars(t *testing.T) {
	fx := newFixture(t)
	l := fx.must(200, "GET", "/v1/lahars", viewerTok, nil)
	if len(objs(l["lahars"])) != 6 || l["season_start_month"] != 11.0 || l["seasons"].([]any)[0] != "2026/27" {
		t.Fatalf("lahars: %v %v", l["seasons"], l["season_start_month"])
	}
	if n := len(objs(fx.must(200, "GET", "/v1/lahars?season=2025/26&river=gamma", viewerTok, nil)["lahars"])); n != 2 {
		t.Fatalf("last season on the Gamma: %d", n)
	}
	fx.refused(400, "started_at is required", "POST", "/v1/lahars", operatorTok, map[string]any{"river_id": "gamma"})
	fx.refused(400, "cannot be in the future", "POST", "/v1/lahars", operatorTok, map[string]any{"river_id": "gamma", "started_at": "2027-01-01T00:00:00Z"})
	fx.refused(400, "ended_at must be after", "POST", "/v1/lahars", operatorTok, map[string]any{"river_id": "gamma", "started_at": "2026-11-20T07:00:00Z", "ended_at": "2026-11-20T06:00:00Z"})
	fx.refused(400, "on another river", "POST", "/v1/lahars", operatorTok, map[string]any{"river_id": "omicron", "started_at": "2026-11-20T07:00:00Z", "flow_event_id": "fe-gamma-now"})
	fx.refused(400, "rejected as not a lahar", "POST", "/v1/lahars", operatorTok, map[string]any{"river_id": "omicron", "started_at": "2026-11-20T07:00:00Z", "flow_event_id": "fe-omicron-noise"})
	fx.refused(409, "already recorded", "POST", "/v1/lahars", operatorTok, map[string]any{"river_id": "beta", "started_at": "2026-11-20T07:00:00Z", "flow_event_id": "fe-beta-week"})
	fx.refused(400, "impact.kinds: unknown kind", "POST", "/v1/lahars", operatorTok, map[string]any{"river_id": "gamma", "started_at": "2026-11-20T07:00:00Z", "impact": map[string]any{"severity": "minor", "kinds": []string{"cars"}}})
	n := fx.must(201, "POST", "/v1/lahars", analystTok, map[string]any{"river_id": "gamma", "started_at": "2026-11-20T07:30:00Z", "flow_event_id": "fe-gamma-now",
		"rain": map[string]any{"event_mm": 61.5}, "impact": map[string]any{"severity": "minor", "kinds": []string{"sand_mining"}, "summary": "Trucks withdrew."},
		"warnings": []map[string]any{{"at": "2026-11-20T07:40:00Z", "summary": "Road closure", "broadcast_id": "bc-1"}}})
	id := n["id"].(string)
	if n["season"] != "2026/27" || n["created_by"] != analyst || n["name"] != "//lahar.openkaldera.org/lahars/"+id {
		t.Fatalf("lahar: %v", n)
	}
	if e := fx.must(200, "GET", "/v1/flow-events/fe-gamma-now", viewerTok, nil); e["lahar_id"] != id {
		t.Fatalf("the detection links to the lahar: %v", e["lahar_id"])
	}
	fx.must(200, "PATCH", "/v1/lahars/"+id, operatorTok, map[string]any{"flow_event_id": nil, "notes": "unlinked"})
	if e := fx.must(200, "GET", "/v1/flow-events/fe-gamma-now", viewerTok, nil); e["lahar_id"] != nil {
		t.Fatal("unlinked")
	}
	fx.must(204, "DELETE", "/v1/lahars/lh-beta-week", operatorTok, nil)
	if e := fx.must(200, "GET", "/v1/flow-events/fe-beta-week", viewerTok, nil); e["lahar_id"] != nil {
		t.Fatal("deleting a lahar unlinks its detection")
	}
	fx.refused(404, "lahar nope not found", "GET", "/v1/lahars/nope", viewerTok, nil)
}

func TestSeedKeepsWhatExists(t *testing.T) {
	fx := newFixture(t)
	n, err := fx.svc.Seed(context.Background())
	if err != nil || n != 0 {
		t.Fatalf("second seed: %d %v", n, err)
	}
	fx.advance(25 * time.Minute)
	if err := fx.svc.simulateOnce(context.Background()); err != nil {
		t.Fatal(err)
	}
	s := fx.must(200, "GET", "/v1/overview", viewerTok, nil)
	if g := byKey(objs(s["gauges"]), "gauge_id", "rg-st03"); g["state"] != "reporting" {
		t.Fatalf("simulation keeps the gauges reporting: %v", g)
	}
}
