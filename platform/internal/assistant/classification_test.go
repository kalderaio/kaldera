package assistant

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"testing"
)

const (
	evType   = `{"types":[{"code":"VTA","name_en":"Volcano-tectonic A","name_id":"Vulkanik dalam","active":true},{"code":"LF","name_en":"Low frequency","name_id":"Frekuensi rendah","active":true},{"code":"OLD","name_en":"Retired","active":false}]}`
	evVolcs  = `{"volcanoes":[{"id":"v1","display_name":"V1","classification":{"mapping":{"vt":"VTA","lp":"LF"},"thresholds":{"vt_min_fi":-0.4}}}]}`
	evEvent  = `{"id":"e1","volcano":"v1","time":"2026-12-18T01:00:00Z","duration_s":20,"type":"VTA","evaluation_status":"preliminary","first_station":"ST02","classification":{"suggested_type":"VTA","confidence":0.82,"probabilities":{"VTA":0.82,"LF":0.18},"signal_class":"vt","method":"rules","features":{"fi":-0.2,"peak_hz":6.1,"snr":14.5}},"picks":[{"sid":"FDSN:XX_ST01__H_H_Z","phase":"P","time":"2026-12-18T01:00:01Z","mode":"automatic","probability":0.9,"uncertainty_s":0.05},{"sid":"FDSN:XX_ST02__H_H_Z","phase":"P","time":"2026-12-18T01:00:01Z","mode":"automatic","probability":0.7},{"sid":"FDSN:XX_ST02__H_H_Z","phase":"S","time":"2026-12-18T01:00:02Z","mode":"manual"}]}`
	evSimilr = `{"id":"e1","volcano":"v1","family":"f3","similar":[{"event":"a0000000-0000-0000-0000-000000000001","cc":0.91},{"event":"a0000000-0000-0000-0000-000000000002","cc":0.88},{"event":"a0000000-0000-0000-0000-000000000003","cc":0.85},{"event":"a0000000-0000-0000-0000-000000000004","cc":0.8},{"event":"a0000000-0000-0000-0000-000000000005","cc":0.75},{"event":"a0000000-0000-0000-0000-000000000006","cc":0.7}]}`
	evNeigh  = `{"events":[{"id":"a0000000-0000-0000-0000-000000000001","type":"VTA","evaluation_status":"reviewed","time":"2026-12-10T00:00:00Z"},{"id":"a0000000-0000-0000-0000-000000000002","type":"VTA","evaluation_status":"final","time":"2026-12-11T00:00:00Z"},{"id":"a0000000-0000-0000-0000-000000000003","type":"VTA","evaluation_status":"reviewed","time":"2026-12-12T00:00:00Z"},{"id":"a0000000-0000-0000-0000-000000000004","type":"VTA","evaluation_status":"reviewed","time":"2026-12-13T00:00:00Z"},{"id":"a0000000-0000-0000-0000-000000000005","type":"LF","evaluation_status":"reviewed","time":"2026-12-14T00:00:00Z"}],"next":""}`
	evStream = `{"streams":[{"sid":"FDSN:XX_ST02_FI_U_X_Z"},{"sid":"FDSN:XX_ST02_SS_U_X_0"},{"sid":"FDSN:XX_ST02_SS_U_X_1"},{"sid":"FDSN:XX_ST01_FI_U_X_Z"}]}`
	evSeries = `{"sid":"x","points":[{"t":"2026-12-17T22:00:00Z","min":-0.5,"max":-0.3},{"t":"2026-12-17T23:00:00Z","min":-0.4,"max":-0.25},{"t":"2026-12-18T00:00:00Z","min":-0.45,"max":-0.2}]}`
	evSeism  = `{"volcano":"v1","bin":"day","types":["VTA","LF"],"counts":{"VTA":[3,4],"LF":[10,2]}}`
	evMeasur = `{"volcano":"v1","start":"2026-12-18T02:00:00Z","end":"2026-12-18T02:00:40Z","channels":["FDSN:XX_ST01__H_H_Z"],"missing":[],"features":{"fi":-1.3,"peak_hz":1.6,"snr":9.2,"duration_s":31.5},"bands":[{"low_hz":0.5,"high_hz":1,"share":0.21},{"low_hz":1,"high_hz":2,"share":0.52}],"stations":[{"sid":"FDSN:XX_ST01__H_H_Z","features":{"fi":-1.3},"bands":[],"envelope":{"bucket_s":0.5,"max":[1,2,3],"peak_s":31}}],"suggestion":{"suggested_type":"LF","confidence":0.66,"probabilities":{"LF":0.66,"VTA":0.34},"signal_class":"lp","method":"rules"}}`
)

func jsonHandler(body string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, body)
	}
}

type evidenceFake struct {
	d       *downstream
	mu      sync.Mutex
	measure []map[string]any
}

func newEvidenceFake(t *testing.T) *evidenceFake {
	f := &evidenceFake{}
	f.d = newDownstream(t, map[string]http.HandlerFunc{
		"events_list_event_types": jsonHandler(evType),
		"events_list_volcanoes":   jsonHandler(evVolcs),
		"events_get_event":        jsonHandler(evEvent),
		"similarity_get_event":    jsonHandler(evSimilr),
		"events_list_events":      jsonHandler(evNeigh),
		"fdsnws_list_streams":     jsonHandler(evStream),
		"fdsnws_get_series":       jsonHandler(evSeries),
		"events_get_seismicity":   jsonHandler(evSeism),
		"classifier_measure": func(w http.ResponseWriter, r *http.Request) {
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			f.mu.Lock()
			f.measure = append(f.measure, body)
			f.mu.Unlock()
			jsonHandler(evMeasur)(w, r)
		},
	})
	return f
}

func (f *evidenceFake) asked(path string) []url.Values {
	var out []url.Values
	for _, r := range f.d.requests() {
		if r.URL.Path == path {
			out = append(out, r.URL.Query())
		}
	}
	return out
}

func TestClassificationEvidenceForAnEvent(t *testing.T) {
	f := newEvidenceFake(t)
	tt := session(t, f.d, strictPolicy())
	res := run(t, tt, evidenceTool, `{"event":"e1"}`)
	if !res.OK {
		t.Fatalf("%s", res.Content)
	}
	r := decoded(t, res.Content)["result"].(map[string]any)
	types := r["types"].(map[string]any)["active"].([]any)
	if len(types) != 2 || strings.Contains(res.Content, `"OLD"`) {
		t.Errorf("types %v", types)
	}
	if r["classifier"].(map[string]any)["suggested_type"] != "VTA" || r["volcano"] != "v1" {
		t.Errorf("classifier %v", r["classifier"])
	}
	picks := r["picks"].(map[string]any)
	if picks["count"] != 3.0 || picks["ml_probability"].(map[string]any)["picks"] != 2.0 || strings.Contains(res.Content, "uncertainty") {
		t.Errorf("picks %v", picks)
	}
	nb := r["neighbours"].(map[string]any)
	vote := nb["vote"].([]any)[0].(map[string]any)
	if nb["reviewed"] != 5.0 || vote["code"] != "VTA" || vote["events"] != 4.0 {
		t.Errorf("neighbours %v", nb)
	}
	ag := r["agreement"].(map[string]any)
	if ag["most_confidence"] != "high" || ag["classifier"] != "VTA" || ag["neighbours"] != "VTA" {
		t.Errorf("agreement %v", ag)
	}
	if sp := r["spectral"].(map[string]any)["series"].([]any); len(sp) != 4 {
		t.Errorf("spectral %v", sp)
	}
	if _, ok := r["window_measures"]; ok || len(f.measure) != 0 {
		t.Error("an event without channels was measured again")
	}
	list := f.asked("/v1/events")
	if len(list) != 1 || len(strings.Split(list[0].Get("ids"), ",")) != 6 || list[0].Get("status") != "reviewed,final" || list[0].Get("volcano") != "v1" {
		t.Errorf("neighbour types asked %v", list)
	}
	if s := f.asked("/v1/seismicity"); len(s) != 1 || s[0].Get("end") != "2026-12-18T01:00:00Z" || s[0].Get("start") != "2026-12-11T01:00:00Z" {
		t.Errorf("seismicity asked %v", s)
	}
	for _, h := range []string{"c1", "c2", "c3"} {
		if !tt.cites.has(h) {
			t.Errorf("no citation %s", h)
		}
	}
	var d struct{ Summary evidenceSummary }
	_ = json.Unmarshal(res.Data, &d)
	if d.Summary.Ceiling != "high" || d.Summary.Event != "e1" || len(d.Summary.Types) != 2 {
		t.Errorf("summary %+v", d.Summary)
	}
}

func TestClassificationEvidenceForAWindow(t *testing.T) {
	f := newEvidenceFake(t)
	tt := session(t, f.d, strictPolicy())
	res := run(t, tt, evidenceTool, `{"volcano":"v1","start":"2026-12-18T02:00:00Z","end":"2026-12-18T02:00:40Z","channels":["FDSN:XX_ST01__H_H_Z"]}`)
	if !res.OK {
		t.Fatalf("%s", res.Content)
	}
	if len(f.measure) != 1 || f.measure[0]["volcano"] != "v1" || f.measure[0]["start"] != "2026-12-18T02:00:00Z" ||
		f.measure[0]["channels"].([]any)[0] != "FDSN:XX_ST01__H_H_Z" {
		t.Errorf("measured %v", f.measure)
	}
	for _, r := range f.d.requests() {
		if r.URL.Path == "/v1/measure" && (r.Method != http.MethodPost || r.URL.RawQuery != "" || r.Header.Get("Content-Type") != "application/json") {
			t.Errorf("measure asked %s %s %v", r.Method, r.URL, r.Header)
		}
	}
	r := decoded(t, res.Content)["result"].(map[string]any)
	wm := r["window_measures"].(map[string]any)
	if wm["suggestion"].(map[string]any)["suggested_type"] != "LF" || strings.Contains(res.Content, "envelope") {
		t.Errorf("window measures %v", wm)
	}
	if ag := r["agreement"].(map[string]any); ag["classifier"] != "LF" || ag["most_confidence"] != "low" {
		t.Errorf("agreement %v", ag)
	}
	if _, ok := r["neighbours"]; ok {
		t.Error("a window has no similar events")
	}
	for _, bad := range []string{`{"volcano":"v1"}`, `{"start":"2026-12-18T02:00:00Z"}`, `{"start":"2026-12-18T02:00:00Z","end":"2026-12-18T01:00:00Z"}`} {
		if res := run(t, tt, evidenceTool, bad); res.OK || !strings.Contains(res.Content, "error") {
			t.Errorf("%s: %s", bad, res.Content)
		}
	}
}

func TestCeiling(t *testing.T) {
	for _, c := range []struct {
		in   agreementIn
		want string
	}{
		{agreementIn{classifier: "A", classifierP: 0.8, vote: "A", voteShare: 0.8, reviewed: 6, snr: 20}, "high"},
		{agreementIn{classifier: "A", classifierP: 0.8, vote: "A", voteShare: 0.8, reviewed: 6, snr: 3}, "medium"},
		{agreementIn{classifier: "A", classifierP: 0.8, vote: "A", voteShare: 0.8, reviewed: 4}, "medium"},
		{agreementIn{classifier: "A", classifierP: 0.9, vote: "B", voteShare: 0.9, reviewed: 10}, "low"},
		{agreementIn{classifier: "A", classifierP: 0.75}, "medium"},
		{agreementIn{classifier: "A", classifierP: 0.5}, "low"},
		{agreementIn{vote: "B", voteShare: 0.7, reviewed: 4}, "medium"},
		{agreementIn{}, "low"},
	} {
		if got, why := ceiling(c.in); got != c.want {
			t.Errorf("%+v: %s (%v), want %s", c.in, got, why, c.want)
		}
	}
}

// show_classification rests on the turn's evidence: the site's codes, the confidence the evidence allows, real
// handles and traceable numbers. It never writes; "Use in picker" only preselects.
func TestShowClassification(t *testing.T) {
	f := newEvidenceFake(t)
	cat := mustCatalogue(t)
	offered := cat.Offered(func(string) bool { return true })
	tt := (&Tools{Catalogue: cat, Services: f.d.urls}).turn(strictPolicy(), "k", offered)
	var emitted []map[string]any
	s := &Service{Catalogue: cat}
	views := s.views(tt, tt, TurnRow{ID: "t1"}, offered, DefaultSettings(), func(string, any) {})
	classes := s.classifications(views, tt, func(e string, d any) {
		if e == "block" {
			emitted = append(emitted, d.(map[string]any))
		}
	})
	views.others = classes.count
	classes.others = views.count
	call := func(id, tool, input string) Result {
		def := ToolDef{Name: tool, Stage: "read"}
		if strings.HasPrefix(tool, "show_") {
			def.Stage = "view"
		}
		return classes.Execute(context.Background(), delegated, Call{ID: id, Tool: def, Input: json.RawMessage(input)})
	}
	fill := func(conf, text string) string {
		return fmt.Sprintf(`{"volcano":"v1","event":"e1","candidates":[{"code":"VTA","likelihood":"likely"},{"code":"LF","likelihood":"possible"}],`+
			`"confidence":%q,"evidence":[{"text":%q,"cite":["c1"]}],"method":"explanation"}`, conf, text)
	}

	if res := call("v0", classificationView, fill("high", "FI -0.2")); res.OK || !strings.Contains(res.Content, evidenceTool) {
		t.Errorf("a suggestion without evidence: %s", res.Content)
	}
	if res := call("call-1", evidenceTool, `{"event":"e1"}`); !res.OK {
		t.Fatal(res.Content)
	}
	ok := fill("high", "FI -0.2")
	for input, want := range map[string]string{
		strings.Replace(ok, `"VTA"`, `"OLD"`, 1):                               "not one of the site's active",
		strings.Replace(ok, `"code":"LF"`, `"code":"VTA"`, 1):                  "listed twice",
		fill("high", "peak at 7.4 Hz"):                                         "7.4",
		strings.Replace(ok, `["c1"]`, `["c99"]`, 1):                            "c99",
		strings.Replace(ok, `"event":"e1"`, `"event":"e2"`, 1):                 "evidence's",
		strings.Replace(ok, `"volcano":"v1"`, `"volcano":"v2"`, 1):             "evidence's",
		strings.Replace(ok, `"explanation"`, `"model"`, 1):                     "allowed values",
		strings.Replace(ok, `,"method"`, `,"caveats":["SNR 2.5"],"method"`, 1): "2.5",
	} {
		if res := call("v", classificationView, input); res.OK || !strings.Contains(res.Content, want) {
			t.Errorf("%s: %s", input, res.Content)
		}
	}
	res := call("v1", classificationView, fill("high", "FI -0.2 and peak 6.1 Hz; 4 of 5 reviewed similar events are VTA"))
	if !res.OK {
		t.Fatalf("%s", res.Content)
	}
	if len(emitted) != 1 {
		t.Fatalf("emitted %v", emitted)
	}
	var b map[string]any
	_ = json.Unmarshal(emitted[0]["block"].(json.RawMessage), &b)
	first := b["candidates"].([]any)[0].(map[string]any)
	if b["kind"] != "classification" || first["use"] != "/picker?volcano=v1&event=e1&type=VTA" ||
		first["name"].(map[string]any)["id"] != "Vulkanik dalam" || b["open"] != "/picker?volcano=v1&event=e1" {
		t.Errorf("block %v", b)
	}
	if got := tt.citing(nil, classes.cited()); len(got) != 1 || got[0].Handle != "c1" {
		t.Errorf("citations %v", got)
	}
	if stored := classes.blocks(json.RawMessage(`[{"kind":"text","id":"b1","text":"x"}]`)); !strings.Contains(string(stored), `"kind":"classification"`) {
		t.Errorf("stored %s", stored)
	}
	for range maxViewBlocks {
		call("v", classificationView, fill("medium", "FI -0.2"))
	}
	if classes.count() != maxViewBlocks {
		t.Errorf("%d blocks placed", classes.count())
	}
	for _, r := range f.d.requests() {
		if r.Method != http.MethodGet && r.URL.Path != "/v1/measure" {
			t.Errorf("wrote %s %s", r.Method, r.URL.Path)
		}
	}
}

func TestShowClassificationNeedsTheEvidenceTool(t *testing.T) {
	tools := []ToolDef{{Name: "events_list_events"}, {Name: classificationView}, {Name: "show_table"}}
	if got := withoutOrphanViews(tools); len(got) != 2 || got[1].Name != "show_table" {
		t.Errorf("%v", got)
	}
	tools = append(tools, ToolDef{Name: evidenceTool})
	if got := withoutOrphanViews(tools); len(got) != 4 {
		t.Errorf("%v", got)
	}
}

func TestReadOnlyPostSendsABody(t *testing.T) {
	tool := &Tool{PathParams: []string{"id"}}
	if b := bodyOf(tool, map[string]any{"id": "x", "start": "s"}); len(b) != 1 || b["start"] != "s" {
		t.Errorf("%v", b)
	}
}
