package events

// Picks of their own, origin history, magnitudes on origins, moment tensors.

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/migrate"
)

func TestEventModelSettings(t *testing.T) {
	doc, err := ValidateVolcanoSettings("volcano1", json.RawMessage(`{"timezone":"Asia/Jakarta","stations":["XX.STN01","XX.STN03"],
		"location":{"summit":{"lat":-7.54,"lon":100.44},"model":{"name":"volcano1","layers":[{"top_km":-3,"vp_km_s":2.5}]}},
		"picks":{"associator":{"enabled":true}},"moment_tensor":{"stations":["XX.STN01"],"model":"volcano1"}}`))
	if err != nil {
		t.Fatal(err)
	}
	var v Volcano
	_ = json.Unmarshal(doc, &v)
	if v.Picks.RetentionDays != 30 || v.Picks.Associator.MinP != 3 || v.Picks.Associator.PToleranceS != 0.5 || v.Picks.Associator.GridKm != 1 {
		t.Fatalf("pick defaults: %+v", v.Picks)
	}
	if v.Location.MaxAutomaticOrigins != 20 || v.maxAutomaticOrigins() != 20 {
		t.Fatalf("origin history default: %+v", v.Location)
	}
	m := v.MomentTensor
	if m.InversionType != "deviatoric" || m.BandHz != [2]float64{0.05, 0.5} || m.Channels != "HH?" || m.AutoMinMagnitude != 2.5 || m.WindowS != 60 {
		t.Fatalf("moment tensor defaults: %+v", m)
	}
	if (Volcano{}).pickRetentionDays() != 30 {
		t.Fatal("retention without settings")
	}
	for name, bad := range map[string]string{
		"retention":        `{"timezone":"UTC","picks":{"retention_days":-1}}`,
		"tolerance":        `{"timezone":"UTC","picks":{"associator":{"p_tolerance_s":9}}}`,
		"no location":      `{"timezone":"UTC","picks":{"associator":{"enabled":true}}}`,
		"history":          `{"timezone":"UTC","location":{"summit":{"lat":1,"lon":1},"max_automatic_origins":5000}}`,
		"inversion type":   `{"timezone":"UTC","moment_tensor":{"inversion_type":"isotropic"}}`,
		"band":             `{"timezone":"UTC","moment_tensor":{"band_hz":[1,0.5]}}`,
		"unknown station":  `{"timezone":"UTC","stations":["XX.STN01"],"moment_tensor":{"stations":["XX.OTHER"]}}`,
		"unknown model":    `{"timezone":"UTC","moment_tensor":{"model":"nowhere"}}`,
		"time shift":       `{"timezone":"UTC","moment_tensor":{"max_time_shift_s":30}}`,
		"channels pattern": `{"timezone":"UTC","moment_tensor":{"channels":"HHZZ"}}`,
	} {
		if _, err := ValidateVolcanoSettings("volcano1", json.RawMessage(bad)); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func goodTensor() MomentTensor {
	return testMomentTensor("", time.Time{})
}

func TestMomentTensorCheck(t *testing.T) {
	m := goodTensor()
	m.OriginID = "11111111-0000-4000-8000-000000000001"
	m.EvaluationMode, m.EvaluationStatus, m.Units = "", "", ""
	if err := m.check(); err != nil {
		t.Fatal(err)
	}
	if m.EvaluationMode != "automatic" || m.EvaluationStatus != "preliminary" || m.Units != "N·m" {
		t.Fatalf("defaults: %+v", m)
	}
	for name, f := range map[string]func(*MomentTensor){
		"decomposition":  func(m *MomentTensor) { m.DoubleCouple = 0.2 },
		"plane":          func(m *MomentTensor) { m.NodalPlane1.Dip = 95 },
		"axis":           func(m *MomentTensor) { m.PAxis.Plunge = -5 },
		"stations":       func(m *MomentTensor) { m.Stations = nil },
		"component":      func(m *MomentTensor) { m.Stations[0].Components = "ZX" },
		"band":           func(m *MomentTensor) { m.BandHz = [2]float64{0.5, 0.1} },
		"inversion type": func(m *MomentTensor) { m.InversionType = "general" },
		"stf":            func(m *MomentTensor) { m.SourceTimeFunction.Type = "gaussian" },
		"method":         func(m *MomentTensor) { m.Method = "" },
		"origin":         func(m *MomentTensor) { m.OriginID = "o1" },
		"mw":             func(m *MomentTensor) { m.Mw = 12 },
		"vr":             func(m *MomentTensor) { m.VarianceReduction = 120 },
		"uncertainty":    func(m *MomentTensor) { m.Uncertainty.Components = []float64{1} },
	} {
		c := goodTensor()
		c.Stations = append([]MTStation(nil), c.Stations...)
		pa := *c.PAxis
		c.PAxis = &pa
		u := *c.Uncertainty
		c.Uncertainty = &u
		f(&c)
		if err := c.check(); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestPicksInputCheck(t *testing.T) {
	vs := map[string]Volcano{"volcano1": {ID: "volcano1"}}
	at := time.Date(2026, 11, 28, 1, 0, 0, 0, time.UTC)
	in := PicksInput{Volcano: "volcano1", Picks: []Pick{{ID: "x", SID: "FDSN:XX_STN01_00_H_H_Z", Phase: "P", Time: at, Method: "stalta-v1", UsedBy: "e"}}}
	if err := in.check(vs, "service:detector"); err != nil {
		t.Fatal(err)
	}
	p := in.Picks[0]
	if p.ID != "" || p.UsedBy != "" || p.Mode != "automatic" || p.Author != "service:detector" {
		t.Fatalf("normalised: %+v", p)
	}
	for name, f := range map[string]func(*PicksInput){
		"volcano": func(in *PicksInput) { in.Volcano = "othervolcano" },
		"none":    func(in *PicksInput) { in.Picks = nil },
		"sid":     func(in *PicksInput) { in.Picks[0].SID = "STN01" },
		"phase":   func(in *PicksInput) { in.Picks[0].Phase = "Pn" },
		"time":    func(in *PicksInput) { in.Picks[0].Time = time.Time{} },
		"method":  func(in *PicksInput) { in.Picks[0].Method = strings.Repeat("m", 65) },
	} {
		c := PicksInput{Volcano: "volcano1", Picks: []Pick{{SID: "FDSN:XX_STN01_00_H_H_Z", Phase: "P", Time: at}}}
		f(&c)
		if err := c.check(vs, "a"); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	u := 0.1
	a := Pick{SID: "FDSN:X_Y__H_H_Z", Phase: "P", Time: at, UncertaintyS: &u, Polarity: "up"}
	b := a
	b.Probability, b.Author, b.Method = &u, "someone", "phasenet"
	if !samePick(a, b) {
		t.Fatal("probability, author and method do not make another pick")
	}
	b.Time = at.Add(time.Millisecond)
	if samePick(a, b) {
		t.Fatal("a moved pick is another pick")
	}
	b = a
	b.UncertaintyS = nil
	if samePick(a, b) {
		t.Fatal("a changed uncertainty is another pick")
	}
}

// The event model against the database: picks stored alone and linked by id, a moved pick, origin history with a
// reviewer's choice, a pick used by two events' preferred origins, magnitudes following the preferred origin, an
// analyst's magnitude left on its origin, moment tensors, and the upkeep.
func TestEventModel(t *testing.T) {
	e := setup(t)
	const (
		locApp = "locator-0000000000"
		mtApp  = "momenttensor-00000"
	)
	at := "2026-11-28T01:00:00Z"
	sids := []string{"FDSN:XX_ST01_00_H_H_Z", "FDSN:XX_ST02_00_H_H_Z", "FDSN:XX_ST03_00_H_H_Z"}

	// A picker stores picks of no event.
	var picks []map[string]any
	for i, sid := range sids {
		picks = append(picks, map[string]any{"sid": sid, "phase": "P", "time": "2026-11-28T01:00:0" + string(rune('1'+i)) + "Z",
			"probability": 0.9, "method": "phasenet-instance-v1"})
	}
	if code, _, _ := e.do("POST", "/v1/picks", viewer, map[string]any{"volcano": "volcano1", "picks": picks}); code != 403 {
		t.Fatalf("a viewer stores no picks: %d", code)
	}
	code, _, b := e.do("POST", "/v1/picks", analyst, map[string]any{"volcano": "volcano1", "picks": picks})
	var stored struct{ Picks []Pick }
	_ = json.Unmarshal(b, &stored)
	if code != 201 || len(stored.Picks) != 3 || stored.Picks[0].ID == "" || stored.Picks[0].Method != "phasenet-instance-v1" {
		t.Fatalf("stored: %d %s", code, b)
	}
	list := func(state string) []Pick {
		t.Helper()
		_, _, b := e.do("GET", "/v1/picks?volcano=volcano1&start=2026-11-28T00:00:00Z&end=2026-11-28T02:00:00Z&state="+state, viewer, nil)
		var out struct{ Picks []Pick }
		if err := json.Unmarshal(b, &out); err != nil {
			t.Fatalf("%v %s", err, b)
		}
		return out.Picks
	}
	if got := list("unassociated"); len(got) != 3 {
		t.Fatalf("unassociated: %+v", got)
	}
	if code, _, _ := e.do("GET", "/v1/picks?volcano=volcano1&start=2026-11-20T00:00:00Z&end=2026-11-28T00:00:00Z", viewer, nil); code != 400 {
		t.Fatalf("a window over 2 days: %d", code)
	}

	// An event links two of them by id; the third stays unassociated.
	in := input(at, "VTB")
	link := []map[string]any{}
	for _, p := range stored.Picks[:2] {
		link = append(link, map[string]any{"id": p.ID, "sid": p.SID, "phase": p.Phase, "time": p.Time})
	}
	in["picks"] = link
	code, _, b = e.do("POST", "/v1/events", analyst, in)
	ev := e.event(b)
	if code != 201 || len(ev.Picks) != 2 || ev.Picks[0].ID != stored.Picks[0].ID || ev.Picks[0].Method != "phasenet-instance-v1" {
		t.Fatalf("linked: %d %s", code, b)
	}
	if got := list("unassociated"); len(got) != 1 || got[0].ID != stored.Picks[2].ID {
		t.Fatalf("one left: %+v", got)
	}
	if got := list("associated"); len(got) != 2 || len(got[0].EventIDs) != 1 || got[0].EventIDs[0] != ev.ID {
		t.Fatalf("associated, with the event: %+v", got)
	}

	// The analyst pulls the third in and moves the first: the moved one is a new pick, the old one unassociated.
	upd := input(at, "VTB")
	moved := map[string]any{"id": stored.Picks[0].ID, "sid": sids[0], "phase": "P", "time": "2026-11-28T01:00:01.3Z"}
	pulled := map[string]any{"id": stored.Picks[2].ID, "sid": sids[2], "phase": "P", "time": stored.Picks[2].Time}
	upd["picks"] = []map[string]any{moved, link[1], pulled}
	code, _, b = e.do("PUT", "/v1/events/"+ev.ID, analyst, upd, "If-Match", `"1"`)
	ev = e.event(b)
	ids := map[string]bool{}
	for _, p := range ev.Picks {
		ids[p.ID] = true
	}
	if code != 200 || len(ev.Picks) != 3 || ids[stored.Picks[0].ID] || !ids[stored.Picks[1].ID] || !ids[stored.Picks[2].ID] {
		t.Fatalf("moved and pulled: %d %s", code, b)
	}
	if got := list("unassociated"); len(got) != 1 || got[0].ID != stored.Picks[0].ID {
		t.Fatalf("the moved pick's original is unassociated: %+v", got)
	}

	// Two automatic origins and a manual one: all kept, the manual preferred, arrivals by pick id.
	path := "/v1/events/" + ev.ID
	loc := func(method, mode string, depth float64) Location {
		var arr []Arrival
		for _, p := range ev.Picks {
			arr = append(arr, Arrival{PickID: p.ID, ResidualS: 0.01, DistanceKm: 2, AzimuthDeg: 90, Weight: 1})
		}
		return Location{BasedOnVersion: ev.Version, Origin: Origin{Method: method, EvaluationMode: mode,
			Time: time.Date(2026, 11, 28, 0, 59, 59, 0, time.UTC), Latitude: -7.54, Longitude: 100.44, DepthKm: depth}, Arrivals: arr}
	}
	e.do("PUT", path+"/origin", locApp, loc("nonlinloc-generic-v1", "", 2))
	code, _, b = e.do("PUT", path+"/origin", locApp, loc("nonlinloc-generic-v1", "", 2.5))
	got := e.event(b)
	if code != 200 || len(got.Origins) != 2 || got.Origin.DepthKm != 2.5 || got.Origin.Arrivals[0].PickID == "" || got.PreferredOriginBy != "" {
		t.Fatalf("two automatic origins, the newest preferred: %d %s", code, b)
	}
	older := got.Origins[1].ID
	if got := list("associated"); got[0].UsedBy != ev.ID {
		t.Fatalf("the preferred origin's picks are used by the event: %+v", got)
	}

	// The magnitude application measures on the preferred origin.
	meas := func(origin string, ml float64) {
		t.Helper()
		m := map[string]any{"based_on_version": ev.Version, "origin_id": origin, "magnitudes": []map[string]any{{"type": "ML", "value": ml,
			"method": "ML-amax-v1", "station_count": 3}}}
		if code, _, b := e.do("PUT", path+"/measurements", magApp, m); code != 200 {
			t.Fatalf("measure: %d %s", code, b)
		}
	}
	meas(got.Origin.ID, 1.5)
	meas(older, 1.2)
	_, _, b = e.do("GET", path, viewer, nil)
	got = e.event(b)
	if *got.Magnitude != 1.5 || got.MagnitudeOriginID != got.PreferredOriginID || len(got.Magnitudes) != 2 {
		t.Fatalf("the preferred magnitude is the preferred origin's: %s", b)
	}

	// A reviewer prefers the older origin: the magnitude follows. An analyst may not choose.
	if code, _, _ := e.do("PUT", path+"/preferred-origin", analyst, map[string]any{"origin_id": older}); code != 403 {
		t.Fatalf("an analyst chooses no origin: %d", code)
	}
	code, _, b = e.do("PUT", path+"/preferred-origin", seismo, map[string]any{"origin_id": older})
	got = e.event(b)
	if code != 200 || got.PreferredOriginID != older || got.PreferredOriginBy == "" || *got.Magnitude != 1.2 || got.Version != ev.Version {
		t.Fatalf("a reviewer's choice: %d %s", code, b)
	}
	// A new automatic origin does not override it; back to the rule picks the newest automatic one.
	_, _, b = e.do("PUT", path+"/origin", locApp, loc("nonlinloc-generic-v1", "", 3))
	if got := e.event(b); got.PreferredOriginID != older || len(got.Origins) != 3 {
		t.Fatalf("the choice stays: %s", b)
	}
	_, _, b = e.do("PUT", path+"/preferred-origin", seismo, map[string]any{"origin_id": ""})
	if got := e.event(b); got.PreferredOriginBy != "" || got.Origin.DepthKm != 3 {
		t.Fatalf("back to the rule: %s", b)
	}

	// The analyst's magnitude on this origin; a manual origin then takes over and the analyst's stays behind.
	_, _, b = e.do("GET", path, viewer, nil)
	got = e.event(b)
	review := map[string]any{"based_on_version": ev.Version, "origin_id": got.PreferredOriginID,
		"magnitudes": []map[string]any{{"type": "ML", "value": 2.0, "method": "ML-wa-manual-v1", "station_count": 2}}}
	code, _, b = e.do("PUT", path+"/magnitude", analyst, review)
	if got := e.event(b); code != 200 || *got.Magnitude != 2.0 {
		t.Fatalf("the analyst's magnitude: %d %s", code, b)
	}
	analystOrigin := got.PreferredOriginID
	code, _, b = e.do("PUT", path+"/origin", analyst, loc("manual-nonlinloc-generic-v1", "manual", 2.8))
	got = e.event(b)
	if code != 200 || got.Origin.EvaluationMode != "manual" || got.MagnitudeOriginID != analystOrigin || *got.Magnitude != 2.0 {
		t.Fatalf("a manual origin is preferred, the magnitude is the older origin's until measured again: %d %s", code, b)
	}

	// Another event whose analyst uses the same picks cannot prefer an origin with them.
	other := input("2026-11-28T01:00:00.5Z", "VTB")
	other["picks"] = []map[string]any{link[1]}
	_, _, b = e.do("POST", "/v1/events", analyst, other)
	ev2 := e.event(b)
	l2 := Location{BasedOnVersion: 1, Origin: Origin{Method: "manual-grid", EvaluationMode: "manual", Time: time.Date(2026, 11, 28, 1, 0, 0, 0, time.UTC),
		Latitude: -7.54, Longitude: 100.44, DepthKm: 1}, Arrivals: []Arrival{{PickID: ev2.Picks[0].ID, Weight: 1}}}
	if code, _, b := e.do("PUT", "/v1/events/"+ev2.ID+"/origin", analyst, l2); code != 409 {
		t.Fatalf("a pick another event's preferred origin uses: %d %s", code, b)
	}

	// Moment tensors: the application writes, the newest is preferred, a reviewer may choose, QuakeML carries it.
	mt := goodTensor()
	mt.OriginID, mt.ID, mt.Author = got.PreferredOriginID, "", ""
	if code, _, _ := e.do("POST", path+"/moment-tensors", analyst, mt); code != 403 {
		t.Fatalf("an analyst writes no moment tensor: %d", code)
	}
	e.do("POST", path+"/moment-tensors", mtApp, mt)
	mt.Mw = 2.8
	code, _, b = e.do("POST", path+"/moment-tensors", mtApp, mt)
	got = e.event(b)
	if code != 200 || len(got.MomentTensors) != 2 || got.MomentTensor == nil || got.MomentTensor.Mw != 2.8 || got.MomentTensor.Author != "momenttensor" {
		t.Fatalf("moment tensors: %d %s", code, b)
	}
	first := got.MomentTensors[1].ID
	_, _, b = e.do("PUT", path+"/preferred-moment-tensor", seismo, map[string]any{"moment_tensor_id": first})
	if got := e.event(b); got.PreferredMomentTensorID != first || got.MomentTensor.Mw != 2.69 {
		t.Fatalf("a reviewer's choice: %s", b)
	}
	_, _, b = e.do("GET", path+"/quakeml", viewer, nil)
	for _, want := range []string{"<momentTensor ", "<derivedOriginID>", "<pickID>smi:id.test/pick/", "<preferredFocalMechanismID>"} {
		if !strings.Contains(string(b), want) {
			t.Fatalf("QuakeML lacks %s:\n%s", want, b)
		}
	}

	// Upkeep: unassociated picks past their retention go; only the newest automatic origins stay.
	cfg := testConfig()
	cfg.Volcanoes[0].Picks = &PickSettings{RetentionDays: 1}
	cfg.Volcanoes[0].Location = &LocationSettings{MaxAutomaticOrigins: 1}
	p, o, err := e.store.Upkeep(context.Background(), cfg, time.Date(2026, 12, 5, 0, 0, 0, 0, time.UTC))
	if err != nil || p != 1 || o != 2 {
		t.Fatalf("upkeep: %d picks, %d origins, %v", p, o, err)
	}
	_, _, b = e.do("GET", path, viewer, nil)
	if got := e.event(b); len(got.Origins) != 2 || len(got.Magnitudes) != 1 {
		t.Fatalf("the manual origin and the newest automatic one (with the analyst's magnitude) stay: %s", b)
	}
}

func TestMigrationsLint(t *testing.T) {
	ms, err := Migrations()
	if err != nil {
		t.Fatal(err)
	}
	for _, m := range ms {
		if err := migrate.Lint(m, migrate.Postgres); err != nil {
			t.Error(err)
		}
	}
}
