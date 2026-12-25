package alarms

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/settingsdoc"
)

func hourlySeries(start time.Time, vals ...float64) Series {
	s := Series{BinS: 3600}
	for i, v := range vals {
		s.T, s.V = append(s.T, start.Add(time.Duration(i)*time.Hour)), append(s.V, v)
	}
	return s
}

func TestMeasures(t *testing.T) {
	t0 := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	counts := prepare(hourlySeries(t0, 1, 2, 3, 4, 5, 6, 7, 8))
	at := t0.Add(8 * time.Hour) // the end of the last bin
	if v := counts.measure("count", at, 3*time.Hour, 0); v != 6+7+8 {
		t.Fatalf("count over the last three bins: %v", v)
	}
	if v := counts.measure("ratio", at, 2*time.Hour, 4*time.Hour); math.Abs(v-7.5/4.5) > 1e-9 {
		t.Fatalf("ratio: %v", v)
	}
	pts := Series{}
	for d := 0; d < 10; d++ {
		pts.T, pts.V = append(pts.T, t0.Add(time.Duration(d)*24*time.Hour)), append(pts.V, 3+0.5*float64(d))
	}
	w := prepare(pts)
	if v := w.measure("rate", t0.Add(9*24*time.Hour), 5*24*time.Hour, 0); math.Abs(v-0.5) > 1e-9 {
		t.Fatalf("rate is the slope per day: %v", v)
	}
	if v := w.measure("last", t0.Add(9*24*time.Hour+time.Hour), 48*time.Hour, 0); v != 7.5 {
		t.Fatalf("last: %v", v)
	}
	if v := w.measure("mean", t0.Add(30*24*time.Hour), 24*time.Hour, 0); !math.IsNaN(v) {
		t.Fatalf("an empty window has no value: %v", v)
	}
	if compare(">", math.NaN(), 0) {
		t.Fatal("no data never meets a condition")
	}
}

func TestReplayHoldAndMatch(t *testing.T) {
	t0 := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	a := hourlySeries(t0, 0, 0, 5, 5, 5, 5, 0, 0, 5, 0)
	b := hourlySeries(t0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1)
	r := Criterion{Match: "all", HoldH: 2, Conditions: []Condition{
		{Measure: "count", WindowH: 1, Op: ">=", Value: 5},
		{Measure: "count", WindowH: 1, Op: ">", Value: 0},
	}}
	rp := replay(r, []Series{a, b}, t0.Add(time.Hour), t0.Add(10*time.Hour), time.Hour)
	if len(rp.Episodes) != 1 {
		t.Fatalf("one episode after the two-hour hold, the single-hour burst is too short: %+v", rp.Episodes)
	}
	e := rp.Episodes[0]
	if !e.Start.Equal(t0.Add(5*time.Hour)) || e.End == nil || !e.End.Equal(t0.Add(7*time.Hour)) || e.Peak != 2 {
		t.Fatalf("episode: %+v", e)
	}
	r.Match, r.AtLeast, r.HoldH = "at_least", 1, 0
	r.Conditions[1].Value = 5
	if rp := replay(r, []Series{a, b}, t0.Add(time.Hour), t0.Add(10*time.Hour), time.Hour); len(rp.Episodes) != 2 {
		t.Fatalf("at_least 1 fires on each burst: %+v", rp.Episodes)
	}
}

func TestValidateCriteria(t *testing.T) {
	good := `{"rules":[{"id":"unrest","display_name":"Unrest","enabled":true,"conditions":[
		{"input":{"kind":"event_rate","types":["VTA"]},"measure":"count","window_h":6,"op":">","value":20},
		{"input":{"kind":"rsam","station":"XX.STN01"},"measure":"rate","window_h":24,"op":">","value":0},
		{"input":{"kind":"dr","station":"XX.STN01","wave":"body"},"measure":"max","window_h":6,"op":">","value":5}]}]}`
	out, err := ValidateCriteria("volcano1", json.RawMessage(good))
	if err != nil {
		t.Fatal(err)
	}
	var d CriteriaDoc
	_ = json.Unmarshal(out, &d)
	if d.Rules[0].Match != "all" || d.Rules[0].Severity != "high" {
		t.Fatalf("defaults: %+v", d.Rules[0])
	}
	for name, doc := range map[string]string{
		"count on a level":   `{"rules":[{"id":"x","display_name":"X","conditions":[{"input":{"kind":"so2_flux"},"measure":"count","window_h":24,"op":">","value":1}]}]}`,
		"wave on rsam":       `{"rules":[{"id":"x","display_name":"X","conditions":[{"input":{"kind":"rsam","station":"XX.STN01","wave":"body"},"measure":"mean","window_h":1,"op":">","value":1}]}]}`,
		"unknown wave":       `{"rules":[{"id":"x","display_name":"X","conditions":[{"input":{"kind":"dr","station":"XX.STN01","wave":"p"},"measure":"mean","window_h":1,"op":">","value":1}]}]}`,
		"rsam needs station": `{"rules":[{"id":"x","display_name":"X","conditions":[{"input":{"kind":"rsam"},"measure":"mean","window_h":1,"op":">","value":1}]}]}`,
		"unknown field":      `{"rules":[{"id":"x","display_name":"X","bogus":1,"conditions":[]}]}`,
		"at_least too high":  `{"rules":[{"id":"x","display_name":"X","match":"at_least","at_least":3,"conditions":[{"input":{"kind":"dvv"},"measure":"last","window_h":24,"op":"<","value":-0.1}]}]}`,
		"duplicate id":       `{"rules":[{"id":"x","display_name":"X","conditions":[{"input":{"kind":"dvv"},"measure":"last","window_h":24,"op":"<","value":0}]},{"id":"x","display_name":"Y","conditions":[{"input":{"kind":"dvv"},"measure":"last","window_h":24,"op":"<","value":0}]}]}`,
	} {
		if _, err := ValidateCriteria("volcano1", json.RawMessage(doc)); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	if _, err := ValidateCriteria("export", json.RawMessage(`{"rules":[]}`)); err == nil {
		t.Error("a reserved scope is refused")
	}
}

// recorded serves the products' API answers recorded in testdata/criteria: an unrest that starts on day 20.
func recorded(t *testing.T) *HTTPInputs {
	t.Helper()
	files := map[string]string{"/v1/seismicity": "seismicity.json", "/v1/series": "rsam.json", "/v1/flux/daily": "flux.json", "/v1/tilt/series": "tilt.json"}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer svc-token" {
			http.Error(w, `{"error":"unauthorized"}`, 401)
			return
		}
		if strings.HasPrefix(r.URL.Path, "/v1/tilt/") && r.URL.Query().Get("volcano") != "volcano1" {
			http.Error(w, `{"error":"no network for volcano"}`, 404)
			return
		}
		f, ok := files[r.URL.Path]
		if !ok {
			http.NotFound(w, r)
			return
		}
		b, err := os.ReadFile("testdata/criteria/" + f)
		if err != nil {
			t.Error(err)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(b)
	}))
	t.Cleanup(srv.Close)
	return &HTTPInputs{Client: &Client{Token: "svc-token"}, Events: srv.URL, FDSNWS: srv.URL, Gas: srv.URL, Deformation: srv.URL}
}

var unrest = Criterion{ID: "unrest", DisplayName: "Unrest", Enabled: true, Severity: "high", Match: "all", HoldH: 3, Conditions: []Condition{
	{Input: Input{Kind: "event_rate", Types: []string{"VTA", "VTB"}}, Measure: "count", WindowH: 24, Op: ">", Value: 60},
	{Input: Input{Kind: "rsam", Station: "XX.STN01"}, Measure: "ratio", WindowH: 24, BaselineH: 120, Op: ">", Value: 1.1},
	{Input: Input{Kind: "so2_flux"}, Measure: "last", WindowH: 48, Op: ">", Value: 350},
	{Input: Input{Kind: "tilt", Station: "STN02"}, Measure: "rate", WindowH: 96, Op: ">", Value: 0.8},
}}

func TestRuleOnRecordedSeries(t *testing.T) {
	in := recorded(t)
	ctx := context.Background()
	start, end := time.Date(2026, 10, 3, 0, 0, 0, 0, time.UTC), time.Date(2026, 10, 31, 0, 0, 0, 0, time.UTC)
	var series []Series
	for _, c := range unrest.Conditions {
		s, err := in.Fetch(ctx, "volcano1", c.Input, start.Add(-unrest.lookback()), end)
		if err != nil {
			t.Fatal(err)
		}
		if s.Len() == 0 {
			t.Fatalf("%s: no samples", c.Input.Kind)
		}
		series = append(series, s)
	}
	if series[0].BinS != 3600 || series[1].BinS != 0 {
		t.Fatalf("event counts are hourly bins, RSAM samples: %d %d", series[0].BinS, series[1].BinS)
	}
	if series[3].Len() != 29 {
		t.Fatalf("tilt keeps the days with a value: %d", series[3].Len())
	}
	rp := replay(unrest, series, start, end, time.Hour)
	if len(rp.Episodes) == 0 {
		t.Fatal("the unrest was not found")
	}
	first := rp.Episodes[0].Start
	onset := time.Date(2026, 10, 21, 0, 0, 0, 0, time.UTC)
	if first.Before(onset) || first.After(onset.Add(5*24*time.Hour)) {
		t.Fatalf("first fired at %s; the unrest starts on %s", first, onset)
	}
	for _, e := range rp.Episodes {
		if e.Start.Before(onset) {
			t.Fatalf("fired before the unrest: %+v", e)
		}
	}
	if !rp.Fired[len(rp.Fired)-1] {
		t.Fatal("still firing at the end of the recording")
	}
	quiet := unrest
	quiet.Conditions = append([]Condition(nil), unrest.Conditions...)
	quiet.Conditions[2].Value = 5000
	if rp := replay(quiet, series, start, end, time.Hour); len(rp.Episodes) != 0 {
		t.Fatalf("an unreachable SO2 threshold keeps the rule quiet: %+v", rp.Episodes)
	}
}

func TestDRWaveAndTiltVolcano(t *testing.T) {
	var got []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = append(got, r.URL.Path+"?"+r.URL.RawQuery)
		switch r.URL.Path {
		case "/v1/tilt/stations":
			_, _ = w.Write([]byte(`{"stations":[{"station":"STK2"},{"station":"STK1"}]}`))
		case "/v1/dvv/pairs":
			_, _ = w.Write([]byte(`{"volcano":"othervolcano","noise":{"pairs":["A-B"]},"pairs":[]}`))
		default:
			_, _ = w.Write([]byte(`{"points":[],"t":[],"radial":[]}`))
		}
	}))
	defer srv.Close()
	in := &HTTPInputs{Client: &Client{Token: "t"}, FDSNWS: srv.URL, Deformation: srv.URL, Forecast: srv.URL}
	ctx, end := context.Background(), time.Now()
	for _, wave := range []string{"", "body"} {
		if _, err := in.Fetch(ctx, "othervolcano", Input{Kind: "dr", Station: "XX.STK", Wave: wave}, end.Add(-time.Hour), end); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := in.Fetch(ctx, "othervolcano", Input{Kind: "tilt"}, end.Add(-time.Hour), end); err != nil {
		t.Fatal(err)
	}
	want := []string{"sid=FDSN%3AXX_STK_DR_U_X_S", "sid=FDSN%3AXX_STK_DR_U_X_B", "/v1/tilt/stations?volcano=othervolcano", "station=STK1", "volcano=othervolcano"}
	all := strings.Join(got, " ")
	for _, w := range want {
		if !strings.Contains(all, w) {
			t.Fatalf("%q not in %s", w, all)
		}
	}
	o := in.Options(ctx, "othervolcano")
	if strings.Join(o.Tilt, ",") != "STK1,STK2" || strings.Join(o.Pairs, ",") != "A-B" || o.Sources["deformation"] != "ok" {
		t.Fatalf("options: %+v", o)
	}
}

type fakeInputs struct {
	series map[string]Series
	fail   map[string]bool
}

func (f *fakeInputs) Fetch(_ context.Context, _ string, in Input, _, _ time.Time) (Series, error) {
	if f.fail[in.Kind] {
		return Series{}, errors.New("503 unavailable")
	}
	return f.series[in.Kind], nil
}

func (f *fakeInputs) Options(context.Context, string) InputOptions {
	return InputOptions{Kinds: inputKinds, Stations: []string{"XX.STN01"}}
}

func TestCriteriaAPIAndAlarms(t *testing.T) {
	fx := newFixture(t)
	now := fx.now()
	quiet := hourlySeries(now.Add(-48*time.Hour), make([]float64, 48)...)
	busy := hourlySeries(now.Add(-48*time.Hour), make([]float64, 48)...)
	for i := 40; i < 48; i++ {
		busy.V[i] = 10
	}
	fake := &fakeInputs{series: map[string]Series{"event_rate": quiet, "rsam": hourlySeries(now.Add(-48*time.Hour), make([]float64, 48)...)}, fail: map[string]bool{}}
	fx.svc.Criteria = NewCriteria(settingsdoc.New(&settingsdoc.File{}), fake)
	fx.svc.Criteria.CacheFor = -1

	doc := map[string]any{"rules": []any{map[string]any{"id": "vt-swarm", "display_name": "VT swarm", "enabled": true, "severity": "medium",
		"conditions": []any{map[string]any{"input": map[string]any{"kind": "event_rate"}, "measure": "count", "window_h": 6, "op": ">=", "value": 30}}}}}
	fx.refused(403, "forbidden", "PUT", "/v1/criteria/volcano1", viewerTok, map[string]any{"version": 0, "doc": doc})
	fx.refused(400, "measure", "PUT", "/v1/criteria/volcano1", reviewerTok, map[string]any{"version": 0, "doc": map[string]any{"rules": []any{map[string]any{
		"id": "x", "display_name": "X", "conditions": []any{map[string]any{"input": map[string]any{"kind": "event_rate"}, "measure": "median", "window_h": 6, "op": ">", "value": 1}}}}}})
	put := fx.must(200, "PUT", "/v1/criteria/volcano1", reviewerTok, map[string]any{"version": 0, "doc": doc, "note": "first rule"})
	if put["version"].(float64) != 1 {
		t.Fatalf("put: %v", put)
	}
	fx.must(200, "GET", "/v1/criteria/volcano1", viewerTok, nil)
	hist := fx.must(200, "GET", "/v1/criteria/volcano1/history", viewerTok, nil)
	if len(hist["versions"].([]any)) != 1 {
		t.Fatalf("history: %v", hist)
	}
	fx.refused(409, "changed", "PUT", "/v1/criteria/volcano1", reviewerTok, map[string]any{"version": 0, "doc": doc})

	st := fx.must(200, "GET", "/v1/criteria-state?volcano=volcano1", viewerTok, nil)
	rule := objs(st["rules"])[0]
	if rule["firing"] != false || rule["last_fired_at"] != nil {
		t.Fatalf("quiet: %v", rule)
	}
	col := fx.svc.CriteriaCollector()
	if err := fx.svc.Collect(context.Background(), col); err != nil {
		t.Fatal(err)
	}
	if n := len(objs(fx.must(200, "GET", "/v1/alarms?source=criteria", viewerTok, nil)["alarms"])); n != 0 {
		t.Fatalf("no alarm while quiet: %d", n)
	}

	fake.series["event_rate"] = busy
	if err := fx.svc.Collect(context.Background(), col); err != nil {
		t.Fatal(err)
	}
	list := objs(fx.must(200, "GET", "/v1/alarms?source=criteria", viewerTok, nil)["alarms"])
	if len(list) != 1 || list[0]["dedup_key"] != "criteria:volcano1.vt-swarm" || list[0]["severity"] != "medium" {
		t.Fatalf("one alarm while the swarm lasts: %v", list)
	}
	if d, _ := list[0]["detail"].(string); !strings.Contains(d, "event_rate count over 6h = 60") {
		t.Fatalf("detail names the values: %q", d)
	}

	fake.fail["event_rate"] = true
	if err := fx.svc.Collect(context.Background(), col); err != nil {
		t.Fatal(err)
	}
	if a := objs(fx.must(200, "GET", "/v1/alarms?source=criteria", viewerTok, nil)["alarms"])[0]; a["active"] != true {
		t.Fatalf("an input outage keeps the alarm: %v", a)
	}
	fake.fail["event_rate"] = false
	fake.series["event_rate"] = quiet
	if err := fx.svc.Collect(context.Background(), col); err != nil {
		t.Fatal(err)
	}
	a := objs(fx.must(200, "GET", "/v1/alarms?source=criteria&state=all", viewerTok, nil)["alarms"])[0]
	if a["active"] != false {
		t.Fatalf("cleared once quiet again: %v", a)
	}
	if r := objs(fx.must(200, "GET", "/v1/criteria-state?volcano=volcano1", viewerTok, nil)["rules"])[0]; r["last_fired_at"] != a["last_seen"] {
		t.Fatalf("last fired is the alarm's last sighting: %v vs %v", r["last_fired_at"], a["last_seen"])
	}

	fake.series["event_rate"] = busy
	bt := fx.must(200, "POST", "/v1/criteria-backtest", viewerTok, map[string]any{"volcano": "volcano1",
		"start": now.Add(-24 * time.Hour).Format(time.RFC3339), "end": now.Format(time.RFC3339), "rule": doc["rules"].([]any)[0]})
	if eps := objs(bt["episodes"]); len(eps) != 1 {
		t.Fatalf("backtest episodes: %v", bt["episodes"])
	}
	if s := bt["summary"].(map[string]any); s["hours_firing"].(float64) < 1 {
		t.Fatalf("summary: %v", s)
	}
	fx.refused(400, "366 days", "POST", "/v1/criteria-backtest", viewerTok, map[string]any{"volcano": "volcano1",
		"start": now.Add(-400 * 24 * time.Hour).Format(time.RFC3339), "rule": doc["rules"].([]any)[0]})
	in := fx.must(200, "GET", "/v1/criteria-inputs?volcano=volcano1", viewerTok, nil)
	if len(in["kinds"].([]any)) != len(inputKinds) {
		t.Fatalf("inputs: %v", in)
	}
	fx.must(200, "POST", "/v1/criteria/volcano1/rollback", reviewerTok, map[string]any{"to": 1, "version": 1})
}

func TestCriteriaNotConfigured(t *testing.T) {
	fx := newFixture(t)
	fx.refused(503, "not configured", "GET", "/v1/criteria", viewerTok, nil)
}

func TestDemoCriteriaSeedValidates(t *testing.T) {
	st := settingsdoc.New(&settingsdoc.File{})
	ok, err := st.SeedFile(context.Background(), "../../../deploy/local/config/alarms-criteria.json", CriteriaKind, ValidateCriteria)
	if err != nil || !ok {
		t.Fatalf("seed: %v %v", ok, err)
	}
}
