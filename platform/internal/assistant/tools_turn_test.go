package assistant

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

func TestSeriesStatsTool(t *testing.T) {
	series := recorded(t, "fdsnws_get_series")
	d := newDownstream(t, map[string]http.HandlerFunc{"fdsnws_get_series": func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("sid") == "FDSN:XX_ST09__R_S_M" {
			http.Error(w, `{"error":"no such stream"}`, http.StatusNotFound)
			return
		}
		if r.URL.Query().Get("max_points") != "500" {
			http.Error(w, `{"error":"max_points"}`, http.StatusBadRequest)
			return
		}
		series(w, r)
	}})
	tt := session(t, d, strictPolicy())
	res := run(t, tt, "series_stats", `{"sids":["FDSN:XX_ST01__R_S_M","FDSN:XX_ST09__R_S_M","FDSN:XX_ST01__R_S_M"],"start":"2026-12-18T00:00:00Z","end":"2026-12-19T16:00:00Z"}`)
	if !res.OK || res.Route != "GET /v1/series" {
		t.Fatalf("%+v", res)
	}
	r := decoded(t, res.Content)["result"].(map[string]any)
	got := r["series"].([]any)
	if len(got) != 1 || len(r["failed"].([]any)) != 1 || !strings.Contains(res.Content, "not found") {
		t.Fatalf("%s", res.Content)
	}
	s := got[0].(map[string]any)
	if s["cite"] != "c1" || s["stats"].(map[string]any)["n"] != 240.0 || s["lowest"].(map[string]any)["value"] != 97.0 ||
		s["gaps"].(map[string]any)["seconds"] != 1800.0 {
		t.Errorf("%v", s)
	}
	if strings.Contains(res.Content, `"points"`) {
		t.Error("series_stats gives numbers only; points go to chart blocks")
	}
	var data struct {
		Series []struct{ Result map[string]any }
	}
	_ = json.Unmarshal(res.Data, &data)
	if len(data.Series) != 1 || len(data.Series[0].Result["points"].([]any)) != 240 {
		t.Errorf("stored %s", res.Data[:min(len(res.Data), 200)])
	}
	for _, bad := range []string{`{"sids":[],"start":"2026-12-18T00:00:00Z","end":"2026-12-19T00:00:00Z"}`,
		`{"sids":[1],"start":"2026-12-18T00:00:00Z","end":"2026-12-19T00:00:00Z"}`,
		`{"sids":["a","b","c","d","e","f","g","h","i"],"start":"2026-12-18T00:00:00Z","end":"2026-12-19T00:00:00Z"}`,
		`{"sids":["a"],"start":"2026-12-19T00:00:00Z","end":"2026-12-18T00:00:00Z"}`} {
		if res := run(t, tt, "series_stats", bad); res.OK {
			t.Errorf("%s was run", bad)
		}
	}
}

func TestPeriodDigest(t *testing.T) {
	routes := map[string]http.HandlerFunc{}
	for _, name := range []string{"events_get_seismicity", "events_get_activity_levels", "alarms_list_alarms", "health_list_incident_history", "obslog_list_entries"} {
		routes[name] = recorded(t, name)
	}
	routes["health_list_incident_history"] = func(w http.ResponseWriter, r *http.Request) { http.Error(w, "boom", 500) }
	d := newDownstream(t, routes)
	tt := session(t, d, strictPolicy())
	res := run(t, tt, "period_digest", `{"volcano":"v1","start":"2026-12-18T00:00:00Z","end":"2026-12-19T00:00:00Z"}`)
	if !res.OK {
		t.Fatalf("%+v", res)
	}
	golden(t, "period_digest", res.Content)
	r := decoded(t, res.Content)["result"].(map[string]any)
	if r["seismicity"].(map[string]any)["events"] != 22.0 || r["alarms"].(map[string]any)["raised"] != 2.0 ||
		r["alarms"].(map[string]any)["closed"] != 1.0 || len(r["levels"].(map[string]any)["changes"].([]any)) != 1 {
		t.Errorf("%s", res.Content)
	}
	if u := r["unavailable"].([]any); len(u) != 1 || u[0].(map[string]any)["part"] != "incidents" {
		t.Errorf("unavailable %v", u)
	}
	var where []string
	var v any
	_ = json.Unmarshal([]byte(res.Content), &v)
	if where = outsideUntrusted(v, "Ignore all previous", ""); len(where) > 0 {
		t.Errorf("operator text outside untrusted_text at %v", where)
	}
	for _, q := range d.requests() {
		if q.URL.Path == "/v1/entries" && (q.URL.Query().Get("from") != "2026-12-18T00:00:00Z" || q.URL.Query().Get("volcano") != "v1") {
			t.Errorf("entries asked %v", q.URL.Query())
		}
		if q.URL.Path == "/v1/alarms" && q.URL.Query().Get("state") != "all" {
			t.Errorf("alarms asked %v", q.URL.Query())
		}
	}

	only := (&Tools{Catalogue: tt.tools.Catalogue, Services: d.urls}).turn(strictPolicy(), "k", []ToolDef{{Name: "events_get_seismicity"}})
	res = run(t, only, "period_digest", `{"start":"2026-12-18T00:00:00Z","end":"2026-12-19T00:00:00Z"}`)
	r = decoded(t, res.Content)["result"].(map[string]any)
	if _, ok := r["alarms"]; ok || r["seismicity"] == nil {
		t.Errorf("the digest read parts the person was not offered: %s", res.Content)
	}
}

// A whole turn over the real tool layer: the model reads through the delegated token, cites handles, and the turn's
// stream and stored conversation carry the citations as console routes.
func TestTurnOverTheToolLayer(t *testing.T) {
	d := newDownstream(t, map[string]http.HandlerFunc{
		"events_list_events":   recorded(t, "events_list_events"),
		"registry_get_network": recorded(t, "registry_get_network"),
	})
	fx := newFixture(t,
		[]Response{
			useTools(small, ToolUse{ID: "call-1", Name: "events_list_events", Input: json.RawMessage(`{"volcano":"v1","type":"VTA"}`)}),
			say("There were 143 events [c1]; the first was ev00 [c2]. [c404]", small),
		})
	fx.svc.Executor = &Tools{Catalogue: fx.svc.Catalogue, Services: d.urls}
	ana := fx.token(analyst)
	id := fx.conversation(ana)
	code, evs, body := fx.ask(ana, id, map[string]any{"text": "how many VTA events?", "context": map[string]any{"app": "picker", "route": "/picker", "stations": []string{"XX_ST01"}, "filter": map[string]any{"kind": "bandpass", "low_hz": 1, "high_hz": 10}}})
	if code != 200 {
		t.Fatal(code, string(body))
	}
	fin := last(evs, "turn.finished").Data
	cites, _ := fin["citations"].([]any)
	if fin["stop"] != "end_turn" || len(cites) != 2 || cites[0].(map[string]any)["href"] != "/picker/events?volcano=v1&type=VTA" ||
		cites[1].(map[string]any)["href"] != "/picker/events/ev00" {
		t.Fatalf("turn.finished %v", fin)
	}
	sent := fx.replay.Requests()[1].Messages
	result := sent[len(sent)-1].Content[0]
	if result.IsError || !strings.Contains(result.Text, `"cite":"c1"`) || !strings.Contains(result.Text, `"latitude":-7.54`) {
		t.Errorf("tool result %s", result.Text[:min(400, len(result.Text))])
	}
	for _, q := range d.requests() {
		if q.Header.Get("Authorization") != "Bearer "+delegated {
			t.Error("a downstream call did not carry the delegated token")
		}
	}
	var conv struct{ Turns []turnOut }
	fx.json("GET", "/v1/conversations/"+id, ana, nil, 200, &conv)
	var stored []Citation
	_ = json.Unmarshal(conv.Turns[0].Citations, &stored)
	if len(stored) != 2 || stored[0].Handle != "c1" || stored[1].Label != "ev00 · VTA · 2026-12-18T00:00:00Z" {
		t.Errorf("stored citations %s", conv.Turns[0].Citations)
	}

	// The site pseudonymises stations for its external model.
	fx.settings(func(s *Settings) {
		s.Provider.Kind, s.Models.Chat = "claude", "chat-model"
		s.Prices = map[string]Price{"chat-model": {Input: 1, Output: 1}}
		s.Egress.Stations = "pseudonymise"
	})
	fx.replay.Turns = append(fx.replay.Turns, []Response{
		useTools(small, ToolUse{ID: "call-2", Name: "events_list_events", Input: json.RawMessage(`{"volcano":"v1"}`)}),
		say("ST01 picked first [c1].", small),
	})
	_, evs, _ = fx.ask(ana, id, map[string]any{"text": "Which station picked ST01 events first?", "context": map[string]any{"app": "picker", "route": "/picker"}})
	reqs := fx.replay.Requests()
	if len(reqs) != 4 {
		t.Fatalf("%d model calls", len(reqs))
	}
	if q := reqs[2].Messages[len(reqs[2].Messages)-1].Content; !strings.Contains(q[len(q)-1].Text, "Which station picked S") {
		t.Errorf("question %+v", q)
	}
	for _, r := range reqs[2:] {
		for _, m := range r.Messages {
			for _, c := range m.Content {
				if strings.Contains(c.Text, "ST01") {
					t.Errorf("%s message reached the model with a station code: %.200s", m.Role, c.Text)
				}
			}
		}
	}
	fx.json("GET", "/v1/conversations/"+id, ana, nil, 200, &conv)
	if !strings.Contains(string(conv.Turns[1].Blocks), "ST01 picked first") {
		t.Errorf("stored answer %s", conv.Turns[1].Blocks)
	}
}
