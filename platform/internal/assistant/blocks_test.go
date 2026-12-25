package assistant

import (
	"context"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
)

func TestSelectRows(t *testing.T) {
	v, _ := decodeJSON([]byte(`{"sid":"S1","series":[{"sid":"A","points":[{"t":"1","v":1},{"t":"2","v":2}]},{"sid":"B","points":[{"t":"1","v":5}]}],
		"events":[{"id":"e1","origin":{"depth":3,"latitude":-7.5},"picks":[1]},{"id":"e2"}]}`))
	rows, keys, err := selectRows(v, []string{"/series/*/sid", "/series/*/points/*/v", "/sid"})
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 3 || rows[0]["/sid"] != "S1" || keys["/sid"] != "/sid" || keys["/series/*/sid"] != "/series/*/sid" {
		t.Fatalf("collision keys %v rows %v", keys, rows)
	}
	if rows[2]["/series/*/sid"] != "B" || rows[2]["v"] != json.Number("5") || rows[1]["/sid"] != "S1" {
		t.Errorf("broadcast %v", rows)
	}
	rows, _, err = selectRows(v, []string{"/events/*"})
	if err != nil || len(rows) != 2 || rows[0]["origin.depth"] != json.Number("3") || rows[0]["picks"] != nil {
		t.Errorf("whole objects %v %v", rows, err)
	}
	if _, _, err := selectRows(v, []string{"/nothing/*/x"}); err == nil {
		t.Error("a pointer that selects nothing was accepted")
	}
}

func TestNumberTracing(t *testing.T) {
	pool := []float64{412.37, 0.38, 23, 1.4, 1234.5}
	for _, ok := range []string{
		"ST01 max 412 at 03:10 on 2026-12-18, 23 events",
		"largest M1.4; 38% of the window; mean 412.4",
		"rata-rata 1.234,5 dan 0,38",
		"VTB2 rose after 01:30 in 2025",
	} {
		if bad := untraced(ok, pool); bad != "" {
			t.Errorf("%q: %s refused", ok, bad)
		}
	}
	for text, want := range map[string]string{
		"mean +38% after 01:30": "", "max 413": "413", "about 412.5": "412.5", "rose 40%": "40", "M2.1 largest": "2.1",
	} {
		if bad := untraced(text, pool); bad != want {
			t.Errorf("%q: untraced %q, want %q", text, bad, want)
		}
	}
}

func TestDecimateKeepsPeaks(t *testing.T) {
	rows := make([]map[string]any, 10_000)
	for i := range rows {
		rows[i] = map[string]any{"t": i, "a": float64(i % 97), "b": float64(i % 13)}
	}
	rows[7777]["a"] = 1e6
	rows[3333]["b"] = -5.0
	got := decimate(rows, []string{"a", "b"}, maxChartPoints, false)
	if len(got) > maxChartPoints || len(got) < maxChartPoints/4 {
		t.Fatalf("%d rows", len(got))
	}
	var peak, low bool
	for _, r := range got {
		peak = peak || r["a"] == 1e6
		low = low || r["b"] == -5.0
	}
	if !peak || !low {
		t.Error("decimation lost the extremes")
	}
	if n := len(decimate(rows, []string{"a"}, 500, true)); n > 500 {
		t.Errorf("stride kept %d", n)
	}
}

func TestBuildLimitsAndShapes(t *testing.T) {
	cat := mustCatalogue(t)
	var items []string
	for i := range 450 {
		items = append(items, fmt.Sprintf(`{"id":"e%d","time":"2026-12-18T00:%02d:00Z","type":"VTA","magnitude":%d.5,"latitude":-7.5%d,"longitude":100.4}`, i, i%60, i%3, i%10))
	}
	v, _ := decodeJSON([]byte(`{"events":[` + strings.Join(items, ",") + `]}`))
	data := map[string]any{"data": v, "layers/0": v}

	table := viewBlock{Kind: "table", Title: "t", Columns: []viewColumn{{Key: "type", Label: "Type"}, {Key: "/events/*/magnitude", Label: "M", Format: "number"}},
		Data: &blockSource{}}
	table.Data.From = &struct {
		ToolCall string   `json:"tool_call"`
		Select   []string `json:"select"`
	}{"c", []string{"/events/*/type", "/events/*/magnitude"}}
	r, err := table.build(cat, data, viewLimits)
	if err != nil || len(r.Data) != maxTableRows || r.Total != 450 || !r.Truncated || table.Columns[1].Key != "magnitude" {
		t.Fatalf("table %v %d %v %+v", err, len(r.Data), r.Truncated, table.Columns)
	}
	if _, ok := r.Data[0]["id"]; ok {
		t.Error("a table keeps only its columns")
	}
	if r, _ := table.build(cat, data, csvLimits); len(r.Data) != 450 {
		t.Errorf("csv rows %d", len(r.Data))
	}
	table.Columns[0].Key = "phone"
	if _, err := table.build(cat, data, viewLimits); err == nil || !strings.Contains(err.Error(), "phone") {
		t.Errorf("a column without values was accepted: %v", err)
	}

	m := viewBlock{Kind: "map", Title: "m", Layers: []viewLayer{{Layer: "events", Data: &blockSource{}}}}
	m.Layers[0].Data.Query = &struct {
		Op     string `json:"op"`
		Params []struct {
			Name  string `json:"name"`
			Value string `json:"value"`
		} `json:"params"`
		Select []string `json:"select,omitempty"`
	}{Op: "events.listEvents"}
	r, err = m.build(cat, data, viewLimits)
	if err != nil || len(r.Layers) != 1 || len(r.Layers[0]) != 450 || r.Layers[0][0]["lat"] == nil || r.Layers[0][0]["latitude"] != nil {
		t.Fatalf("map %v %v", err, r.Layers)
	}

	ev := viewBlock{Kind: "event_list", Title: "e", Data: m.Layers[0].Data}
	if r, err := ev.build(cat, data, viewLimits); err != nil || len(r.Data) != maxTableRows || r.Data[0]["id"] != "e0" {
		t.Errorf("event list %v", err)
	}

	env, _ := decodeJSON([]byte(`{"start":"2026-12-18T00:00:00Z","bucket_ms":1000,"min":[1,2,null],"max":[3,4,null],"sid":"X"}`))
	chart := viewBlock{Kind: "chart", Chart: "envelope", Title: "c", Series: []viewSeries{{Key: "min", Label: "min"}, {Key: "max", Label: "max"}}, Data: table.Data}
	chart.Data.From.Select = []string{"/min/*", "/max/*"}
	r, err = chart.build(cat, map[string]any{"data": env}, viewLimits)
	if err != nil || chart.X != "t" || len(r.Data) != 3 || r.Data[1]["t"] != "2026-12-18T00:00:01Z" || r.Data[1]["max"] != json.Number("4") {
		t.Errorf("envelope %v %v", err, r.Data)
	}
}

func TestCSVRedaction(t *testing.T) {
	b := viewBlock{Kind: "table", Title: "Contacts = list", Columns: []viewColumn{{Key: "name", Label: "Name"}, {Key: "contact_phone", Label: "Phone"},
		{Key: "level", Label: "Level", Unit: "m"}}}
	rows := blockRows{Data: []map[string]any{{"name": "=HYPERLINK(\"x\")", "contact_phone": "+62", "level": json.Number("-1.5")}}}
	out, n := blockCSV(b, rows, mustCatalogue(t).Deny)
	recs, err := csv.NewReader(strings.NewReader(string(out))).ReadAll()
	if err != nil || n != 1 {
		t.Fatal(err)
	}
	if strings.Join(recs[0], "|") != "Name|Level (m)" || recs[1][0] != `'=HYPERLINK("x")` || recs[1][1] != "-1.5" {
		t.Errorf("%q", recs)
	}
	if fileName(b.Title) != "Contacts-list" {
		t.Errorf("file name %q", fileName(b.Title))
	}
}

func TestViewInputIsChecked(t *testing.T) {
	d := newDownstream(t, map[string]http.HandlerFunc{"events_list_events": recorded(t, "events_list_events")})
	cat := mustCatalogue(t)
	tt := (&Tools{Catalogue: cat, Services: d.urls}).turn(strictPolicy(), "k", cat.Offered(func(p string) bool { return p == "events.catalogues.get" }))
	var events []string
	s := &Service{Catalogue: cat}
	v := s.views(tt, tt, TurnRow{ID: "t1"}, cat.Offered(func(p string) bool { return p == "events.catalogues.get" }), DefaultSettings(),
		func(e string, _ any) { events = append(events, e) })
	ctx := context.Background()
	call := func(id, tool, input string) Result {
		def := ToolDef{Name: tool, Stage: "read"}
		if strings.HasPrefix(tool, "show_") {
			def.Stage = "view"
		}
		return v.Execute(ctx, delegated, Call{ID: id, Tool: def, Input: json.RawMessage(input)})
	}
	if res := call("call-1", "events_list_events", `{"volcano":"v1"}`); !res.OK {
		t.Fatal(res.Content)
	}
	for input, want := range map[string]string{
		`{"title":"x","columns":[{"key":"type","label":"T"}],"data":{"from":{"tool_call":"call-1","select":["/events/*/type"]}},"colour":"red"}`:                         "colour",
		`{"title":"x","columns":[{"key":"type","label":"T","format":"money"}],"data":{"from":{"tool_call":"call-1","select":["/events/*/type"]}}}`:                       "allowed values",
		`{"title":"x","columns":[],"data":{"from":{"tool_call":"call-1","select":["/events/*/type"]}}}`:                                                                  "1 to 12",
		`{"title":"x","columns":[{"key":"type","label":"T"}],"data":{"from":{"tool_call":"call-9","select":["/events/*/type"]}}}`:                                        "call-9",
		`{"title":"x","columns":[{"key":"type","label":"T"}],"data":{"query":{"op":"events.createEvent","params":[]}}}`:                                                  "not an allowlisted",
		`{"title":"x","columns":[{"key":"type","label":"T"}],"data":{"query":{"op":"alarms.listAlarms","params":[]}}}`:                                                   "not available",
		`{"title":"x","columns":[{"key":"type","label":"T"}],"data":{"query":{"op":"events.listEvents","params":[{"name":"colour","value":"1"}]}}}`:                      "not a parameter",
		`{"title":"x","columns":[{"key":"type","label":"T"}],"summary":"143 events, 99 of them VTA","data":{"from":{"tool_call":"call-1","select":["/events/*/type"]}}}`: "99",
	} {
		res := call("v", "show_table", input)
		if res.OK || !strings.Contains(res.Content, want) {
			t.Errorf("%s: %s", input, res.Content)
		}
	}
	res := call("v", "show_table", `{"title":"Events","columns":[{"key":"type","label":"Type"}],"summary":"143 events","data":{"query":{"op":"events.listEvents","params":[{"name":"volcano","value":"v1"},{"name":"limit","value":"50"}]}}}`)
	if !res.OK || len(events) != 1 {
		t.Fatalf("%s", res.Content)
	}
	var rec viewRecord
	_ = json.Unmarshal(res.Data, &rec)
	if len(rec.Slots) != 1 || rec.Slots[0].Tool != "events_list_events" || rec.Slots[0].Input["limit"] != 50.0 || len(rec.Slots[0].Result) == 0 {
		t.Errorf("stored %+v", rec)
	}
	for range maxViewBlocks - 1 {
		call("v", "show_event_list", `{"title":"E","data":{"from":{"tool_call":"call-1","select":["/events/*"]}}}`)
	}
	if res := call("v", "show_event_list", `{"title":"E","data":{"from":{"tool_call":"call-1","select":["/events/*"]}}}`); res.OK || v.count() != maxViewBlocks {
		t.Errorf("a seventh view was placed: %s", res.Content)
	}
}

// A turn with a table and a chart from its reads, and one chart refused for a number the model made up; reopening
// re-runs the reads under the person's token and tells when the data changed.
func TestViewBlocksInATurn(t *testing.T) {
	var bump atomic.Bool
	series := recorded(t, "fdsnws_get_series")
	d := newDownstream(t, map[string]http.HandlerFunc{
		"events_list_events": recorded(t, "events_list_events"),
		"fdsnws_get_series": func(w http.ResponseWriter, r *http.Request) {
			if !bump.Load() {
				series(w, r)
				return
			}
			rec := &captured{h: http.Header{}}
			series(rec, r)
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(strings.Replace(rec.body.String(), `"max": 100.0`, `"max": 900.0`, 1)))
		},
	})
	table := `{"title":"Events by type","columns":[{"key":"type","label":"Type"},{"key":"magnitude","label":"Largest","format":"number"}],` +
		`"data":{"from":{"tool_call":"call-1","select":["/events/*/type","/events/*/magnitude"]}}}`
	chart := `{"title":"RSAM ST01","chart":"time_series","x":"t","series":[{"key":"max","label":"ST01"}],"summary":"peak %s",` +
		`"data":{"from":{"tool_call":"call-2","select":["/points/*/t","/points/*/max"]}}}`
	fx := newFixture(t, []Response{
		useTools(small, ToolUse{ID: "call-1", Name: "events_list_events", Input: json.RawMessage(`{"volcano":"v1"}`)},
			ToolUse{ID: "call-2", Name: "fdsnws_get_series", Input: json.RawMessage(`{"sid":"FDSN:XX_ST01__R_S_M","start":"2026-12-18T00:00:00Z","end":"2026-12-19T16:00:00Z"}`)}),
		useTools(small, ToolUse{ID: "call-3", Name: "show_table", Input: json.RawMessage(table)},
			ToolUse{ID: "call-4", Name: "show_chart", Input: json.RawMessage(fmt.Sprintf(chart, "rose 38%"))},
			ToolUse{ID: "call-5", Name: "show_chart", Input: json.RawMessage(fmt.Sprintf(chart, "100.0 at the start"))}),
		say("RSAM rose [c1].", small),
	})
	fx.svc.Executor = &Tools{Catalogue: fx.svc.Catalogue, Services: d.urls}
	ana := fx.token(analyst)
	id := fx.conversation(ana)
	code, evs, body := fx.ask(ana, id, map[string]any{"text": "what happened overnight?"})
	if code != 200 {
		t.Fatal(code, string(body))
	}
	var blocks []event
	for _, e := range evs {
		if e.Name == "block" {
			blocks = append(blocks, e)
		}
	}
	if len(blocks) != 2 {
		t.Fatalf("blocks %v", names(evs))
	}
	tb := blocks[0].Data["block"].(map[string]any)
	rows := blocks[0].Data["rows"].(map[string]any)
	if tb["kind"] != "table" || tb["hash"] == "" || len(rows["data"].([]any)) == 0 || tb["open"] != "/picker/events?volcano=v1" {
		t.Errorf("table block %v rows %v", tb, rows["total"])
	}
	ch := blocks[1].Data["block"].(map[string]any)
	if ch["kind"] != "chart" || !strings.HasPrefix(ch["open"].(string), "/rsam?sid=FDSN") {
		t.Errorf("chart block %v", ch)
	}
	sent := fx.replay.Requests()[2].Messages
	results := sent[len(sent)-1].Content
	if !results[1].IsError || !strings.Contains(results[1].Text, "38") || results[0].IsError || results[2].IsError {
		t.Errorf("view results %+v", results)
	}

	var conv struct{ Turns []turnOut }
	fx.json("GET", "/v1/conversations/"+id, ana, nil, 200, &conv)
	var stored []map[string]any
	_ = json.Unmarshal(conv.Turns[0].Blocks, &stored)
	if len(stored) != 3 || stored[0]["kind"] != "text" || stored[2]["id"] != ch["id"] {
		t.Fatalf("stored blocks %v", stored)
	}
	var now blockDataOut
	path := "/v1/conversations/" + id + "/blocks/" + ch["id"].(string)
	fx.json("GET", path+"/data", ana, nil, 200, &now)
	if now.Hash != ch["hash"] || now.ChangedSince != nil || now.Stored != nil || len(now.Data) != 240 {
		t.Errorf("unchanged data: hash %s changed %v rows %d", now.Hash, now.ChangedSince, len(now.Data))
	}
	bump.Store(true)
	fx.json("GET", path+"/data", ana, nil, 200, &now)
	if now.Hash == ch["hash"] || now.ChangedSince == nil || now.Stored == nil || now.Stored.Data[0]["max"] == now.Data[0]["max"] {
		t.Errorf("changed data: %v stored %v", now.ChangedSince, now.Stored != nil)
	}
	fx.json("GET", "/v1/conversations/"+id+"/blocks/b1/data", ana, nil, 404, nil)
	fx.json("GET", path+"/data", fx.token(owner), nil, 404, nil)

	req, _ := http.NewRequest("GET", fx.srv.URL+"/v1/conversations/"+id+"/blocks/"+tb["id"].(string)+"/export.csv", nil)
	req.Header.Set("Authorization", "Bearer "+ana)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	lines := strings.Split(strings.TrimSpace(string(b)), "\n")
	if res.StatusCode != 200 || lines[0] != "Type,Largest" || !strings.HasPrefix(lines[1], "VTA,") ||
		!strings.Contains(res.Header.Get("Content-Disposition"), "Events-by-type.csv") {
		t.Errorf("%d %q %v", res.StatusCode, lines[:min(len(lines), 3)], res.Header)
	}
	for _, q := range d.requests() {
		if q.Header.Get("Authorization") != "Bearer "+delegated {
			t.Error("a re-run did not carry the delegated token")
		}
	}
}

type captured struct {
	h    http.Header
	body strings.Builder
}

func (c *captured) Header() http.Header         { return c.h }
func (c *captured) Write(b []byte) (int, error) { return c.body.Write(b) }
func (c *captured) WriteHeader(int)             {}
