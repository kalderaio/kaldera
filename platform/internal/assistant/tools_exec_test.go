package assistant

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestRouteURLClampAndHeaders(t *testing.T) {
	var got []*http.Request
	keep := func(w http.ResponseWriter, r *http.Request) {
		got = append(got, r)
		writeJSON(w, 200, map[string]any{})
	}
	d := newDownstream(t, map[string]http.HandlerFunc{
		"fdsnws_get_series":                keep,
		"platform_get_channel_gaps":        keep,
		"events_get_seismicity_statistics": keep,
		"fdsnws_get_envelope_chart":        keep,
	})
	tt := session(t, d, strictPolicy())
	run(t, tt, "fdsnws_get_series", `{"sid":"FDSN:XX_ST01__R_S_M","start":"2026-12-18T00:00:00Z","end":"2026-12-19T00:00:00Z","max_points":5000}`)
	run(t, tt, "fdsnws_get_series", `{"sid":"FDSN:XX_ST01__R_S_M","start":"2026-12-18T00:00:00Z","end":"2026-12-19T00:00:00Z"}`)
	run(t, tt, "fdsnws_get_series", `{"sid":"FDSN:XX_ST01__R_S_M","start":"2026-12-18T00:00:00Z","end":"2026-12-19T00:00:00Z","max_points":100}`)
	run(t, tt, "platform_get_channel_gaps", `{"station":"XX ST/01","channel":"HHZ"}`)
	run(t, tt, "events_get_seismicity_statistics", `{"volcano":"v1","type":["VTA","LF"]}`)
	run(t, tt, "fdsnws_get_envelope_chart", `{"sid":"FDSN:XX_ST01__H_H_Z","start":"2026-12-18T00:00:01.5Z","end":"2026-12-20T00:00:00Z","bucket_ms":10}`)
	if len(got) != 6 {
		t.Fatalf("%d requests", len(got))
	}
	for i, want := range []string{"500", "500", "100"} {
		if mp := got[i].URL.Query().Get("max_points"); mp != want {
			t.Errorf("call %d: max_points %s, want %s", i, mp, want)
		}
	}
	if got[0].Header.Get("Accept") != "application/json" || got[0].Header.Get("Authorization") != "Bearer "+delegated {
		t.Errorf("headers %v", got[0].Header)
	}
	if p := got[3].URL.EscapedPath(); p != "/v1/channels/XX%20ST%2F01/HHZ/gaps" {
		t.Errorf("path %s", p)
	}
	if q := got[4].URL.Query()["type"]; len(q) != 2 || q[0] != "VTA" || q[1] != "LF" {
		t.Errorf("array parameter %v", q)
	}
	env := got[5].URL.Query()
	if env.Get("bucket_ms") != "500000" || env.Get("start") != "2026-12-18T00:00:00.000Z" || got[5].Header.Get("Accept") != envelopeMedia {
		t.Errorf("envelope asked %v", env)
	}
}

// Services' refusals become plain tool errors; internals, bodies and the token never reach the model.
func TestExecutorErrors(t *testing.T) {
	const internal = "pq: connection to 10.0.3.7:5432 refused; trace id 9f"
	status := func(code int, body string) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(code)
			_, _ = w.Write([]byte(body))
		}
	}
	cases := []struct {
		name    string
		handler http.HandlerFunc
		want    string
	}{
		{"bad request", status(400, `{"error":"start must be before end"}`), "the service refused the parameters: start must be before end"},
		{"unauthorized", status(401, `{"error":"`+internal+`"}`), "session for the assistant has ended"},
		{"forbidden", status(403, `{"error":"`+internal+`"}`), "the person may not read this"},
		{"step-up", status(403, `{"error":"x","code":"mfa_required"}`), "cannot be done by the assistant"},
		{"not found", status(404, `{"error":"`+internal+`"}`), `"not found"`},
		{"too large", status(413, `{}`), "too large"},
		{"busy", status(429, `{}`), "busy"},
		{"internal", status(500, `{"error":"`+internal+`"}`), "unavailable right now"},
		{"unavailable", status(503, internal), "unavailable right now"},
		{"not json", status(200, "<html>"+internal), "unavailable right now"},
		{"oversized", func(w http.ResponseWriter, r *http.Request) {
			_, _ = w.Write([]byte(`{"x":"` + strings.Repeat("a", 2<<10) + `"}`))
		}, "too large"},
	}
	for _, c := range cases {
		d := newDownstream(t, map[string]http.HandlerFunc{"alarms_get_summary": c.handler})
		tt := session(t, d, strictPolicy())
		tt.tools.MaxBody = 1 << 10
		res := run(t, tt, "alarms_get_summary", `{}`)
		if res.OK || !strings.Contains(res.Content, c.want) || res.Route != "GET /v1/summary" {
			t.Errorf("%s: %+v", c.name, res)
		}
		for _, leak := range []string{"10.0.3.7", "pq:", "trace id", delegated, "<html>"} {
			if strings.Contains(res.Content, leak) {
				t.Errorf("%s: %q leaked: %s", c.name, leak, res.Content)
			}
		}
		if len(res.Data) != 0 {
			t.Errorf("%s: a failed call stored data", c.name)
		}
	}

	down := httptest.NewServer(http.NotFoundHandler())
	down.Close()
	tt := (&Tools{Catalogue: mustCatalogue(t), Services: map[string]string{"alarms": down.URL}}).turn(strictPolicy(), "k", nil)
	if res := run(t, tt, "alarms_get_summary", `{}`); res.OK || !strings.Contains(res.Content, "unavailable right now") || strings.Contains(res.Content, "127.0.0.1") {
		t.Errorf("network failure: %+v", res)
	}
	tt = (&Tools{Catalogue: mustCatalogue(t), Services: map[string]string{}}).turn(strictPolicy(), "k", nil)
	if res := run(t, tt, "alarms_get_summary", `{}`); res.OK || !strings.Contains(res.Content, "not available at this deployment") {
		t.Errorf("unconfigured: %+v", res)
	}
	if res := run(t, tt, "iam_list_users", `{}`); res.OK || !strings.Contains(res.Content, "no such tool") {
		t.Errorf("unknown tool: %+v", res)
	}

	slow := newDownstream(t, map[string]http.HandlerFunc{"alarms_get_summary": func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-r.Context().Done():
		case <-time.After(2 * time.Second):
		}
	}})
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	res := session(t, slow, strictPolicy()).Execute(ctx, delegated, Call{ID: "c", Tool: ToolDef{Name: "alarms_get_summary"}, Input: json.RawMessage(`{}`)})
	if res.OK || !strings.Contains(res.Content, "too long") {
		t.Errorf("timeout: %+v", res)
	}
}

func TestParseServices(t *testing.T) {
	got, err := ParseServices(" events=http://events/ , platform=https://dataapi:8443")
	if err != nil || got["events"] != "http://events" || got["platform"] != "https://dataapi:8443" {
		t.Errorf("%v %v", got, err)
	}
	for _, bad := range []string{"events", "events=ftp://x", "events=http://u:p@x", "events=http://x?a=1", "=http://x"} {
		if _, err := ParseServices(bad); err == nil {
			t.Errorf("%q was accepted", bad)
		}
	}
}

// Tools of services the deployment does not run are not offered; derived tools follow their service.
func TestServableAndDerivedOffer(t *testing.T) {
	cat := mustCatalogue(t)
	all := cat.Offered(func(string) bool { return true })
	names := func(ds []ToolDef) map[string]bool {
		m := map[string]bool{}
		for _, d := range ds {
			m[d.Name] = true
		}
		return m
	}
	if n := names(all); !n["series_stats"] || !n["period_digest"] || !n["show_table"] {
		t.Fatalf("offered %v", n)
	}
	svc := &Service{Catalogue: cat, Executor: &Tools{Catalogue: cat, Services: map[string]string{"events": "http://events"}}}
	got := names(svc.servable(all))
	if !got["events_list_events"] || got["fdsnws_get_series"] || got["series_stats"] || !got["period_digest"] || !got["show_chart"] {
		t.Errorf("servable %v", got)
	}
	noSeries := names(cat.Offered(func(p string) bool { return p != "fdsnws.streams.read" }))
	if noSeries["series_stats"] || !noSeries["period_digest"] {
		t.Errorf("derived tools without their read tool: %v", noSeries)
	}
	for _, d := range derivedDefs {
		if _, clash := cat.tool(d.name); clash {
			t.Errorf("%s is also a catalogue tool", d.name)
		}
		for _, p := range append([]string{d.needs}, d.parts...) {
			if _, ok := cat.tool(p); !ok {
				t.Errorf("%s reads %s, which is not in the allowlist", d.name, p)
			}
		}
		var schema map[string]any
		if err := json.Unmarshal([]byte(d.schema), &schema); err != nil || schema["additionalProperties"] != false {
			t.Errorf("%s: schema %v %v", d.name, schema, err)
		}
	}
}
