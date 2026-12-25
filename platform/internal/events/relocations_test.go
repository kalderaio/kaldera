package events

// Relocation runs: queued by a reviewer, worked by the locator, accepted or discarded.

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func withModels(c *Config) {
	l := &LocationSettings{Model: json.RawMessage(`{"name":"generic","layers":[{"top_km":-3,"vp_km_s":2.5}]}`),
		Models: json.RawMessage(`[{"name":"faster","layers":[{"top_km":-3,"vp_km_s":3}]}]`)}
	l.Summit.Lat, l.Summit.Lon = -7.54, 100.44
	c.Volcanoes[0].Location = l
}

func TestRunRequestRules(t *testing.T) {
	cfg := testConfig()
	withModels(&cfg)
	if err := cfg.resolve(); err != nil {
		t.Fatal(err)
	}
	v := cfg.Volcanoes[0]
	if got := modelNames(v.Location); strings.Join(got, ",") != "generic,faster" {
		t.Fatalf("models: %v", got)
	}
	ok := func() RunRequest {
		return RunRequest{Events: []string{"0b6f3c1e-8a4d-4b8e-9b1a-2f6c1d9e7a10", "1b6f3c1e-8a4d-4b8e-9b1a-2f6c1d9e7a10"},
			Options: RelocationOptions{CC: true, Model: "faster"}, Selection: RelocationSelection{Kind: "range", Label: "last week"}}
	}
	if q := ok(); q.check(v) != nil {
		t.Fatal(q.check(v))
	}
	for name, bad := range map[string]func(*RunRequest){
		"one event":     func(q *RunRequest) { q.Events = q.Events[:1] },
		"duplicates":    func(q *RunRequest) { q.Events[1] = q.Events[0] },
		"not an id":     func(q *RunRequest) { q.Events[1] = "x" },
		"unknown model": func(q *RunRequest) { q.Options.Model = "other" },
		"pair distance": func(q *RunRequest) { q.Options.MaxPairKm = 50 },
		"selection":     func(q *RunRequest) { q.Selection.Kind = "magic" },
		"short lasso": func(q *RunRequest) {
			q.Selection = RelocationSelection{Kind: "lasso", Polygon: [][2]float64{{0, 0}, {1, 1}}}
		},
	} {
		q := ok()
		bad(&q)
		if q.check(v) == nil {
			t.Fatalf("%s: accepted", name)
		}
	}
	v.Location = nil
	if q := ok(); q.check(v) == nil {
		t.Fatal("a volcano without a layered model has nothing to relocate in")
	}
}

func TestRunResultRules(t *testing.T) {
	run := RelocationRun{EventIDs: []string{"e1", "e2"}}
	o := &Origin{Method: "growclust-generic-v1", Time: time.Now(), Latitude: -7.5, Longitude: 100.4, DepthKm: 2}
	good := RunResult{Status: "done", Summary: &RelocationSummary{Events: 2}, Results: []RelocatedEvent{{EventID: "e1", BasedOnVersion: 3, Origin: o}, {EventID: "e2", Skipped: "no_origin"}}}
	if err := good.check(run); err != nil || good.Results[0].Origin.EvaluationMode != "automatic" {
		t.Fatalf("a good result: %v", err)
	}
	for name, r := range map[string]RunResult{
		"status":         {Status: "running"},
		"no summary":     {Status: "done"},
		"another event":  {Status: "done", Summary: &RelocationSummary{}, Results: []RelocatedEvent{{EventID: "e9"}}},
		"not relocated":  {Status: "done", Summary: &RelocationSummary{}, Results: []RelocatedEvent{{EventID: "e1", Origin: &Origin{Method: "nonlinloc-x-v1", Time: time.Now()}}}},
		"invalid origin": {Status: "done", Summary: &RelocationSummary{}, Results: []RelocatedEvent{{EventID: "e1", Origin: &Origin{Method: "growclust-x-v1", Latitude: 95, Time: time.Now()}}}},
	} {
		if r.check(run) == nil {
			t.Fatalf("%s: accepted", name)
		}
	}
	failed := RunResult{Status: "failed", Error: "GrowClust exited 1", Results: []RelocatedEvent{{EventID: "x"}}}
	if failed.check(run) != nil || failed.Results != nil {
		t.Fatal("a failure carries no results")
	}
}

func TestRelocationRuns(t *testing.T) {
	e := setupWith(t, withModels)
	var ids []string
	for i, at := range []string{"2026-11-28T01:00:00Z", "2026-11-28T01:05:00Z", "2026-11-28T01:10:00Z"} {
		_, _, b := e.do("POST", "/v1/events", analyst, input(at, "VTA"))
		ev := e.event(b)
		ids = append(ids, ev.ID)
		loc := Location{BasedOnVersion: 1, Origin: Origin{Method: "nonlinloc-generic-v1", Time: ev.Time, Latitude: -7.54, Longitude: 100.44, DepthKm: 2 + float64(i)}}
		if code, _, b := e.do("PUT", "/v1/events/"+ev.ID+"/origin", "locator-0000000000", loc); code != 200 {
			t.Fatalf("origin: %d %s", code, b)
		}
	}
	req := map[string]any{"volcano": "volcano1", "events": ids, "options": map[string]any{"cc": true, "model": "faster"},
		"selection": map[string]any{"kind": "lasso", "label": "summit cluster", "polygon": [][2]float64{{0, 0}, {1, 0}, {1, 1}}}}
	if code, _, _ := e.do("POST", "/v1/relocations", analyst, req); code != 403 {
		t.Fatalf("an analyst may not start a relocation: %d", code)
	}
	code, _, b := e.do("POST", "/v1/relocations", seismo, req)
	var run RelocationRun
	json.Unmarshal(b, &run)
	if code != 201 || run.Status != "queued" || run.EventCount != 3 || run.Options.Model != "faster" || run.CreatedBy != "sei" ||
		!strings.HasSuffix(run.Name, "/catalogues/main/relocations/"+run.ID) {
		t.Fatalf("queued: %d %s", code, b)
	}
	if code, _, _ := e.do("GET", "/v1/relocations?volcano=volcano1", viewer, nil); code != 200 {
		t.Fatalf("a viewer lists runs: %d", code)
	}
	path := "/v1/relocations/" + run.ID
	if code, _, _ := e.do("POST", path+"/claim", seismo, nil); code != 403 {
		t.Fatalf("only the locator works runs: %d", code)
	}
	if code, _, _ := e.do("POST", path+"/accept", seismo, nil); code != 409 {
		t.Fatalf("a queued run cannot be accepted: %d", code)
	}
	code, _, b = e.do("POST", path+"/claim", "locator-0000000000", nil)
	json.Unmarshal(b, &run)
	if code != 200 || run.Status != "running" || len(run.EventIDs) != 3 {
		t.Fatalf("claimed: %d %s", code, b)
	}
	if code, _, _ := e.do("POST", path+"/claim", "locator-0000000000", nil); code != 409 {
		t.Fatalf("a running run is not claimed twice: %d", code)
	}
	if code, _, b := e.do("PUT", path+"/progress", "locator-0000000000", RunProgress{Stage: "waveforms", Done: 1, Total: 3}); code != 200 {
		t.Fatalf("progress: %d %s", code, b)
	}
	// The second event changes after the run read it: accepting skips it.
	moved := input("2026-11-28T01:05:00Z", "VTB")
	if code, _, b := e.do("PUT", "/v1/events/"+ids[1], analyst, moved, "If-Match", `"1"`); code != 200 {
		t.Fatalf("edit: %d %s", code, b)
	}
	f := 0.02
	rel := func(depth float64) *Origin {
		return &Origin{Method: "growclust-faster-v1", Time: time.Date(2026, 11, 28, 1, 0, 0, 0, time.UTC), Latitude: -7.541, Longitude: 100.441, DepthKm: depth, RMSS: &f}
	}
	res := RunResult{Status: "done", Summary: &RelocationSummary{Events: 3, Pairs: 3, Relocated: 2, Method: "growclust-faster-v1"},
		Results: []RelocatedEvent{{EventID: ids[0], BasedOnVersion: 1, Origin: rel(2.4), Before: &RelocationPoint{DepthKm: 2}},
			{EventID: ids[1], BasedOnVersion: 1, Origin: rel(3.1)}, {EventID: ids[2], BasedOnVersion: 1, Skipped: "not_clustered"}}}
	if code, _, b := e.do("PUT", path+"/result", "locator-0000000000", res); code != 200 {
		t.Fatalf("result: %d %s", code, b)
	}
	_, _, b = e.do("GET", path, viewer, nil)
	json.Unmarshal(b, &run)
	if run.Status != "done" || len(run.Results) != 3 || run.Results[0].Origin.DepthKm != 2.4 || run.Summary.Relocated != 2 {
		t.Fatalf("done: %s", b)
	}
	code, _, b = e.do("POST", path+"/accept", seismo, nil)
	json.Unmarshal(b, &run)
	if code != 200 || run.Status != "accepted" || run.Accepted == nil || run.Accepted.Written != 1 || len(run.Accepted.Skipped) != 1 ||
		run.Accepted.Skipped[0].Reason != "changed" || run.DecidedBy != "sei" {
		t.Fatalf("accepted: %d %s", code, b)
	}
	_, _, b = e.do("GET", "/v1/events/"+ids[0], viewer, nil)
	if got := e.event(b); got.Origin == nil || got.Origin.Method != "growclust-faster-v1" || got.Origin.EvaluationStatus != "reviewed" ||
		got.Origin.Author != "sei" {
		t.Fatalf("the relocated origin is written: %s", b)
	}
	if code, _, _ := e.do("POST", path+"/discard", seismo, nil); code != 409 {
		t.Fatalf("an accepted run stays accepted: %d", code)
	}

	// A discarded run refuses its worker.
	_, _, b = e.do("POST", "/v1/relocations", seismo, req)
	json.Unmarshal(b, &run)
	path = "/v1/relocations/" + run.ID
	e.do("POST", path+"/claim", "locator-0000000000", nil)
	if code, _, _ := e.do("POST", path+"/discard", seismo, nil); code != 200 {
		t.Fatalf("discard: %d", code)
	}
	if code, _, _ := e.do("PUT", path+"/progress", "locator-0000000000", RunProgress{Stage: "events", Total: 3}); code != 409 {
		t.Fatalf("the worker learns the run was discarded: %d", code)
	}

	// Refused selections.
	for name, q := range map[string]map[string]any{
		"an unknown model": {"volcano": "volcano1", "events": ids, "options": map[string]any{"model": "nope"}, "selection": map[string]any{"kind": "list"}},
		"another event":    {"volcano": "volcano1", "events": []string{ids[0], "0b6f3c1e-8a4d-4b8e-9b1a-2f6c1d9e7a10"}, "selection": map[string]any{"kind": "list"}},
	} {
		if code, _, _ := e.do("POST", "/v1/relocations", seismo, q); code != 400 {
			t.Fatalf("%s: %d", name, code)
		}
	}
	for i := 0; i < maxOpenRuns; i++ {
		e.do("POST", "/v1/relocations", seismo, req)
	}
	if code, _, _ := e.do("POST", "/v1/relocations", seismo, req); code != 409 {
		t.Fatalf("too many open runs: %d", code)
	}
}
