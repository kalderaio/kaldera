package assistant

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"flag"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

var update = flag.Bool("update", false, "rewrite the tool layer's golden files")

const delegated = "delegated-for-the-turn"

// downstream is a fake platform: one server per contract, answering each path from a handler or a recorded body.
type downstream struct {
	t    *testing.T
	urls map[string]string

	mu   sync.Mutex
	seen []*http.Request
}

func newDownstream(t *testing.T, routes map[string]http.HandlerFunc) *downstream {
	d := &downstream{t: t, urls: map[string]string{}}
	cat := mustCatalogue(t)
	byContract := map[string]*http.ServeMux{}
	for key, h := range routes {
		tool, ok := cat.tool(key)
		if !ok {
			t.Fatalf("no tool %s", key)
		}
		mux := byContract[tool.Contract]
		if mux == nil {
			mux = http.NewServeMux()
			byContract[tool.Contract] = mux
		}
		mux.HandleFunc(tool.Method+" "+tool.Path, func(w http.ResponseWriter, r *http.Request) {
			d.mu.Lock()
			d.seen = append(d.seen, r.Clone(context.Background()))
			d.mu.Unlock()
			if r.Header.Get("Authorization") != "Bearer "+delegated {
				http.Error(w, `{"error":"unauthorized"}`, http.StatusUnauthorized)
				return
			}
			h(w, r)
		})
	}
	for name, mux := range byContract {
		srv := httptest.NewServer(mux)
		t.Cleanup(srv.Close)
		d.urls[name] = srv.URL
	}
	return d
}

func (d *downstream) requests() []*http.Request {
	d.mu.Lock()
	defer d.mu.Unlock()
	return append([]*http.Request(nil), d.seen...)
}

// recorded answers with testdata/tools/responses/<tool>.json (or .ndjson).
func recorded(t *testing.T, tool string) http.HandlerFunc {
	t.Helper()
	media := "application/json"
	b, err := os.ReadFile(filepath.Join("testdata/tools/responses", tool+".json"))
	if os.IsNotExist(err) {
		b, err = os.ReadFile(filepath.Join("testdata/tools/responses", tool+".ndjson"))
		media = "application/x-ndjson"
	}
	if err != nil {
		t.Fatal(err)
	}
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", media)
		_, _ = w.Write(b)
	}
}

func mustCatalogue(t *testing.T) *Catalogue {
	t.Helper()
	c, err := LoadCatalogue()
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func strictPolicy() egressPolicy {
	return egressPolicy{External: true, Decimals: 2, TextChars: 1000}
}

// session is a turn's tool layer over the downstream, offered every read tool.
func session(t *testing.T, d *downstream, p egressPolicy) *turnTools {
	cat := mustCatalogue(t)
	tools := &Tools{Catalogue: cat, Services: d.urls}
	return tools.turn(p, "conversation-key", cat.Offered(func(string) bool { return true }))
}

func run(t *testing.T, tt *turnTools, tool string, input string) Result {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	return tt.Execute(ctx, delegated, Call{ID: "call-1", Tool: ToolDef{Name: tool}, Input: json.RawMessage(input)})
}

func decoded(t *testing.T, s string) map[string]any {
	t.Helper()
	var v map[string]any
	if err := json.Unmarshal([]byte(s), &v); err != nil {
		t.Fatalf("%v: %s", err, s)
	}
	return v
}

func golden(t *testing.T, name string, content string) {
	t.Helper()
	var pretty bytes.Buffer
	if err := json.Indent(&pretty, []byte(content), "", " "); err != nil {
		t.Fatal(err)
	}
	pretty.WriteByte('\n')
	path := filepath.Join("testdata/tools/golden", name+".json")
	if *update {
		if err := os.WriteFile(path, pretty.Bytes(), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	want, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("%v (run go test -run %s -update)", err, t.Name())
	}
	if !bytes.Equal(want, pretty.Bytes()) {
		t.Errorf("%s differs from %s:\n%s", name, path, pretty.String())
	}
}

func envelopeBody(start time.Time, bucketMS uint32, lo, hi []float32) []byte {
	var b bytes.Buffer
	b.WriteString("KALE")
	b.Write([]byte{1, 0, 0, 0})
	_ = binary.Write(&b, binary.LittleEndian, float64(start.UnixMilli()))
	_ = binary.Write(&b, binary.LittleEndian, bucketMS)
	_ = binary.Write(&b, binary.LittleEndian, uint32(len(lo)))
	_ = binary.Write(&b, binary.LittleEndian, lo)
	_ = binary.Write(&b, binary.LittleEndian, hi)
	return b.Bytes()
}

func envelopeHandler(w http.ResponseWriter, r *http.Request) {
	start, _ := time.Parse(time.RFC3339, r.URL.Query().Get("start"))
	n := 600
	lo, hi := make([]float32, n), make([]float32, n)
	for i := range n {
		a := float32(10 + i%5)
		if i >= 300 && i < 330 {
			a = 400
		}
		lo[i], hi[i] = -a, a
	}
	lo[5], hi[5] = float32(math.Inf(1)), float32(math.Inf(-1))
	w.Header().Set("Content-Type", envelopeMedia)
	_, _ = w.Write(envelopeBody(start, 1000, lo, hi))
}

// Each profile's output for a recorded answer, as the model reads it.
func TestProfilesGolden(t *testing.T) {
	cases := []struct{ name, tool, input string }{
		{"list", "events_list_events", `{"volcano":"v1","type":"VTA"}`},
		{"record", "alarms_get_summary", `{}`},
		{"event", "events_get_event", `{"id":"ev00"}`},
		{"series_points", "fdsnws_get_series", `{"sid":"FDSN:XX_ST01__R_S_M","start":"2026-12-18T00:00:00Z","end":"2026-12-19T16:00:00Z"}`},
		{"series_arrays", "deformation_get_tilt_series", `{"station":"XX_ST02"}`},
		{"series_step", "lahar_get_rain_series", `{}`},
		{"series_ndjson", "qc_list_qcsoh", `{"station":"XX_ST01"}`},
		{"envelope", "fdsnws_get_envelope_chart", `{"sid":"FDSN:XX_ST01__H_H_Z","start":"2026-12-18T00:00:00Z","end":"2026-12-18T00:10:00Z","bucket_ms":1000}`},
		{"text", "obslog_get_report", `{"id":"r1"}`},
	}
	routes := map[string]http.HandlerFunc{"fdsnws_get_envelope_chart": envelopeHandler}
	for _, c := range cases {
		if c.tool != "fdsnws_get_envelope_chart" {
			routes[c.tool] = recorded(t, c.tool)
		}
	}
	d := newDownstream(t, routes)
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			res := run(t, session(t, d, strictPolicy()), c.tool, c.input)
			if !res.OK || res.Status != 200 || len(res.Data) == 0 {
				t.Fatalf("%+v", res)
			}
			if len(res.Content) > contentBudget+2000 {
				t.Errorf("%d characters for the model", len(res.Content))
			}
			golden(t, c.name, res.Content)
		})
	}
}

func TestListShowsTheProfilesItemsAndHowToGetMore(t *testing.T) {
	d := newDownstream(t, map[string]http.HandlerFunc{"events_list_events": recorded(t, "events_list_events")})
	res := run(t, session(t, d, strictPolicy()), "events_list_events", `{"volcano":"v1"}`)
	r := decoded(t, res.Content)["result"].(map[string]any)
	items := r["items"].([]any)
	if len(items) != 25 || r["total"] != 143.0 || r["returned"] != 30.0 || r["next"] != "cursor-ev29" || r["more"] == nil {
		t.Errorf("%v %v %v %v", len(items), r["total"], r["returned"], r["more"])
	}
	first := items[0].(map[string]any)
	if first["cite"] != "c2" || first["picks"].(map[string]any)["count"] != 4.0 {
		t.Errorf("item %v", first)
	}
	var data map[string]any
	_ = json.Unmarshal(res.Data, &data)
	if n := len(data["events"].([]any)); n != 30 {
		t.Errorf("the stored result holds %d events, want all 30", n)
	}
}

// A flat series has no trend and no step, and of equal steps the first is the largest, whatever the rounding.
func TestSeriesStatsIgnoreRounding(t *testing.T) {
	t0 := time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)
	stats := func(at func(i int) float64) map[string]any {
		s := series{}
		for i := range 30 {
			v := at(i)
			s.Times, s.Values = append(s.Times, t0.Add(time.Duration(i)*time.Hour)), append(s.Values, &v)
		}
		return s.stats()
	}
	for _, v := range []float64{-0.2, 0, 0.1, 12.6, 1e6 / 3} {
		if st := stats(func(int) float64 { return v }); st["slope_per_day"] != json.Number("0") || st["largest_step"] != nil {
			t.Errorf("flat at %v: slope %v, step %v", v, st["slope_per_day"], st["largest_step"])
		}
	}
	st := stats(func(i int) float64 { return 12.6 - float64(i)/100 })
	if step := st["largest_step"].(map[string]any); step["at"] != "2026-12-18T01:00:00Z" || step["change"] != json.Number("-0.01") ||
		st["slope_per_day"] != json.Number("-0.24") {
		t.Errorf("falling evenly: %v", st)
	}
	small := stats(func(i int) float64 { return 1000 + float64(i)*1e-4 })
	if small["slope_per_day"] != json.Number("0.0024") {
		t.Errorf("a small real trend was dropped: %v", small["slope_per_day"])
	}
}

func TestSeriesStats(t *testing.T) {
	d := newDownstream(t, map[string]http.HandlerFunc{"fdsnws_get_series": recorded(t, "fdsnws_get_series")})
	res := run(t, session(t, d, strictPolicy()), "fdsnws_get_series", `{"sid":"FDSN:XX_ST01__R_S_M","start":"2026-12-18T00:00:00Z","end":"2026-12-19T16:00:00Z"}`)
	r := decoded(t, res.Content)["result"].(map[string]any)
	var max map[string]any
	for _, s := range r["series"].([]any) {
		if s.(map[string]any)["name"] == "points.max" {
			max = s.(map[string]any)
		}
	}
	if max == nil {
		t.Fatalf("no points.max in %v", r)
	}
	st := max["stats"].(map[string]any)
	if st["n"] != 240.0 || st["max"].(map[string]any)["value"] != 577.0 || st["max"].(map[string]any)["at"] != "2026-12-19T01:40:00Z" {
		t.Errorf("stats %v", st)
	}
	if step := st["largest_step"].(map[string]any); step["change"] != 400.5 || step["at"] != "2026-12-19T01:00:00Z" {
		t.Errorf("largest step %v", step)
	}
	if slope := st["slope_per_day"].(float64); slope < 60 || slope > 90 {
		t.Errorf("slope %v per day, about 72 expected", slope)
	}
	if n := len(max["points"].([]any)); n > 50 {
		t.Errorf("%d points", n)
	}
	if _, ok := r["about"].(map[string]any)["gaps"]; !ok {
		t.Errorf("gaps are not reported: %v", r["about"])
	}
}
