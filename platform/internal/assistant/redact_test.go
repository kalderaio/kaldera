package assistant

import (
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"testing"
)

func TestPolicyFollowsSettingsAndProvider(t *testing.T) {
	strict := DefaultSettings()
	strict.Egress = Egress{CoordinateDecimals: 3, OperatorText: "strip", Images: "never", Stations: "pseudonymise"}
	cases := []struct {
		name    string
		kind    string
		egress  Egress
		precise bool
		want    egressPolicy
	}{
		{"claude, defaults", "claude", DefaultSettings().Egress, false, egressPolicy{External: true, Decimals: 2, TextChars: 1000}},
		{"claude, precise reader: still rounded", "claude", DefaultSettings().Egress, true, egressPolicy{External: true, Decimals: 2, TextChars: 1000}},
		{"claude, strict site", "claude", strict.Egress, false, egressPolicy{External: true, Decimals: 3, StripText: true, Pseudonymise: true, TextChars: 1000}},
		{"on-site, strict site: text and stations stay", "local", strict.Egress, false, egressPolicy{Decimals: 3, TextChars: 1000}},
		{"on-site, precise reader", "local", strict.Egress, true, egressPolicy{Decimals: -1, TextChars: 1000}},
		{"unknown provider is external", "off", DefaultSettings().Egress, true, egressPolicy{External: true, Decimals: 2, TextChars: 1000}},
	}
	for _, c := range cases {
		set := DefaultSettings()
		set.Provider.Kind, set.Egress = c.kind, c.egress
		if got := policyFor(set, c.precise, 1000); got != c.want {
			t.Errorf("%s: %+v, want %+v", c.name, got, c.want)
		}
	}
}

// Deny-listed keys, drop pointers and coordinates are redacted in what the model reads and in the stored result.
func TestRedactionInContentAndData(t *testing.T) {
	d := newDownstream(t, map[string]http.HandlerFunc{"registry_get_network": recorded(t, "registry_get_network")})
	for _, c := range []struct {
		decimals int
		lat      string
	}{{2, "-7.54"}, {0, "-8"}, {4, "-7.5399"}, {-1, "-7.5398765"}} {
		p := strictPolicy()
		p.Decimals = c.decimals
		res := run(t, session(t, d, p), "registry_get_network", `{}`)
		for name, s := range map[string]string{"content": res.Content, "data": string(res.Data)} {
			for _, secret := range []string{"tok-123", "x@example.org", "host_key", "api_token", "contacts"} {
				if strings.Contains(s, secret) {
					t.Errorf("decimals %d: %s holds %q", c.decimals, name, secret)
				}
			}
		}
		var data struct {
			Sites []struct {
				Placement struct{ Lat json.Number } `json:"placement"`
			} `json:"sites"`
		}
		_ = json.Unmarshal(res.Data, &data)
		if got := string(data.Sites[0].Placement.Lat); got != c.lat {
			t.Errorf("decimals %d: stored lat %s, want %s", c.decimals, got, c.lat)
		}
		if !strings.Contains(res.Content, `"lat":`+c.lat) {
			t.Errorf("decimals %d: the model does not read lat %s: %s", c.decimals, c.lat, res.Content)
		}
	}

	revs := func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, map[string]any{"revisions": []any{map[string]any{"version": 1, "document": map[string]any{"secret": "full document"}, "by": "user:a"}}})
	}
	d = newDownstream(t, map[string]http.HandlerFunc{"events_list_event_revisions": revs})
	res := run(t, session(t, d, strictPolicy()), "events_list_event_revisions", `{"id":"ev1"}`)
	if strings.Contains(res.Content, "full document") || strings.Contains(string(res.Data), "full document") || !strings.Contains(string(res.Data), `"version":1`) {
		t.Errorf("drop pointers: %s / %s", res.Content, res.Data)
	}
}

func TestDenied(t *testing.T) {
	deny := mustCatalogue(t).Deny
	for _, k := range []string{"token", "access_token", "api_key", "Password", "contact_phone", "email", "msisdn", "webhook", "recipients"} {
		if !denied(k, deny) {
			t.Errorf("%s is not denied", k)
		}
	}
	for _, k := range []string{"email_body", "tokens_in", "keyword", "phone_count", "station"} {
		if denied(k, deny) {
			t.Errorf("%s is denied", k)
		}
	}
}

func TestOperatorTextPolicy(t *testing.T) {
	d := newDownstream(t, map[string]http.HandlerFunc{"obslog_list_entries": recorded(t, "obslog_list_entries")})
	allow := run(t, session(t, d, strictPolicy()), "obslog_list_entries", `{}`)
	if !strings.Contains(allow.Content, "Fog all day.") {
		t.Errorf("allowed operator text is missing: %s", allow.Content)
	}
	p := strictPolicy()
	p.StripText = true
	strip := run(t, session(t, d, p), "obslog_list_entries", `{}`)
	if strings.Contains(strip.Content, "Fog all day.") || strings.Contains(strip.Content, "admin mode") || !strings.Contains(strip.Content, "withheld") {
		t.Errorf("stripped operator text reached the model: %s", strip.Content)
	}
	if !strings.Contains(string(strip.Data), "Fog all day.") {
		t.Error("the stored result lost the operator text the person may read")
	}
}

func TestStationsPseudonymised(t *testing.T) {
	var asked []string
	series := recorded(t, "fdsnws_get_series")
	d := newDownstream(t, map[string]http.HandlerFunc{
		"registry_get_network": recorded(t, "registry_get_network"),
		"fdsnws_get_series": func(w http.ResponseWriter, r *http.Request) {
			asked = append(asked, r.URL.Query().Get("sid"))
			series(w, r)
		},
	})
	p := strictPolicy()
	p.Pseudonymise = true
	tt := session(t, d, p)
	net := run(t, tt, "registry_get_network", `{}`)
	for _, real := range []string{"ST01", "ST02", "Pos Satu", "Pos Dua"} {
		if strings.Contains(net.Content, real) {
			t.Errorf("%q reached the model: %s", real, net.Content)
		}
	}
	if !strings.Contains(string(net.Data), "ST01") || !strings.Contains(string(net.Data), "Pos Satu") {
		t.Error("the stored result must keep the real codes for blocks")
	}
	ph := tt.names.placeholder("ST01")
	if ph == "ST01" || !strings.HasPrefix(ph, "S") || !strings.Contains(net.Content, ph) {
		t.Fatalf("placeholder %q in %s", ph, net.Content)
	}
	if again := newPseudonyms("conversation-key").placeholder("ST01"); again != ph {
		t.Errorf("placeholders change within a conversation: %s, %s", ph, again)
	}
	if other := newPseudonyms("another").placeholder("ST01"); other == ph {
		t.Error("placeholders are the same in another conversation")
	}

	res := run(t, tt, "fdsnws_get_series", `{"sid":"FDSN:XX_`+ph+`__R_S_M","start":"2026-12-18T00:00:00Z","end":"2026-12-19T00:00:00Z"}`)
	if !res.OK || len(asked) != 1 || asked[0] != "FDSN:XX_ST01__R_S_M" {
		t.Fatalf("the service was asked for %v: %+v", asked, res)
	}
	if strings.Contains(res.Content, "ST01") || !strings.Contains(res.Content, "FDSN:XX_"+ph+"__R_S_M") {
		t.Errorf("content %s", res.Content)
	}
	text, cites := tt.finish("RSAM at " + ph + " rose [c2]. Pos " + ph + "x stays.")
	if text != "RSAM at ST01 rose [c2]. Pos "+ph+"x stays." {
		t.Errorf("answer %q", text)
	}
	if len(cites) != 1 || !strings.Contains(cites[0].Href, "sid=FDSN%3AXX_ST01__R_S_M") {
		t.Errorf("citations %+v", cites)
	}

	req := tt.outbound(Request{Messages: []Message{
		{Role: "user", Content: []Content{{Type: "text", Text: `{"page_context":{"app":"rsam","route":"/rsam","stations":["XX_ST09"]}}`}, {Type: "text", Text: "Why is ST01 and ST09 high?"}}},
	}})
	q := req.Messages[0].Content
	if strings.Contains(q[0].Text, "ST09") || strings.Contains(q[1].Text, "ST01") || strings.Contains(q[1].Text, "ST09") {
		t.Errorf("outbound %+v", q)
	}

	var got []string
	emit, flush := tt.emitter(func(event string, data any) {
		if event == "text.delta" {
			got = append(got, data.(map[string]string)["text"])
		}
	})
	half := len(ph) / 2
	emit("text.delta", map[string]string{"text": "At " + ph[:half]})
	emit("text.delta", map[string]string{"text": ph[half:] + " the "})
	emit("text.delta", map[string]string{"text": "level"})
	flush()
	if strings.Join(got, "") != "At ST01 the level" || slices.Contains(got, ph) {
		t.Errorf("streamed %q", got)
	}
}

func TestStationOf(t *testing.T) {
	for in, want := range map[string]string{
		"FDSN:XX_ST01__H_H_Z": "ST01", "XX.ST01..HHZ": "ST01", "XX_ST01": "ST01", "ST01": "ST01", "12": "", "X": "", "FDSN:XX_ST01_00_H_H_Z": "ST01",
	} {
		if got := stationOf(in); got != want {
			t.Errorf("%s: %q, want %q", in, got, want)
		}
	}
	m := map[string]string{"ST01": "SABCD"}
	if got := replaceTokens("FDSN:XX_ST01__H_H_Z, ST010, xST01, ST01.", m); got != "FDSN:XX_SABCD__H_H_Z, ST010, xST01, SABCD." {
		t.Errorf("%q", got)
	}
}
