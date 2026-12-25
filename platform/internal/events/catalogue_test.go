package events

// The catalogue against PostgreSQL: editing, review rules, revisions, paging, seismicity, the stream, the outbox.

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestCatalogue(t *testing.T) {
	e := setup(t)

	code, _, b := e.do("GET", "/v1/event-types", viewer, nil)
	if code != 200 || !strings.Contains(string(b), `"code":"VTA"`) {
		t.Fatalf("types %d %s", code, b)
	}
	if code, _, _ := e.do("POST", "/v1/events", viewer, input("2026-11-28T01:00:00Z", "VTA")); code != 403 {
		t.Fatalf("a viewer cannot pick: %d", code)
	}
	if code, _, b := e.do("POST", "/v1/events", analyst, input("2026-11-28T01:00:00Z", "BOGUS")); code != 400 {
		t.Fatalf("unknown type: %d %s", code, b)
	}

	// Create, read, conflicting and successful updates.
	code, h, b := e.do("POST", "/v1/events", analyst, input("2026-11-28T01:00:00Z", "VTA"))
	if code != 201 || h.Get("ETag") != `"1"` {
		t.Fatalf("create %d %s", code, b)
	}
	ev := e.event(b)
	if ev.Author != "ana" || ev.EvaluationStatus != "confirmed" || len(ev.Picks) != 1 || ev.Picks[0].Author != "ana" {
		t.Fatalf("%+v", ev)
	}
	path := "/v1/events/" + ev.ID
	upd := input("2026-11-28T01:00:00Z", "VTB")
	if code, _, _ := e.do("PUT", path, analyst, upd); code != 400 {
		t.Fatalf("an update without If-Match: %d", code)
	}
	code, _, b = e.do("PUT", path, analyst, upd, "If-Match", `"1"`)
	if code != 200 || e.event(b).Version != 2 || e.event(b).Type != "VTB" {
		t.Fatalf("update %d %s", code, b)
	}
	code, h, b = e.do("PUT", path, seismo, input("2026-11-28T01:00:00Z", "MP"), "If-Match", `"1"`)
	if code != 412 || h.Get("ETag") != `"2"` || !strings.Contains(string(b), `"type":"VTB"`) {
		t.Fatalf("a stale edit must be refused with the current event: %d %s", code, b)
	}

	// Review rules.
	rev := input("2026-11-28T01:00:00Z", "VTB")
	rev["evaluation_status"] = "reviewed"
	if code, _, _ := e.do("PUT", path, analyst, rev, "If-Match", `"2"`); code != 403 {
		t.Fatalf("an analyst cannot set reviewed: %d", code)
	}
	if code, _, b := e.do("PUT", path, seismo, rev, "If-Match", `"2"`); code != 200 {
		t.Fatalf("review %d %s", code, b)
	}
	if code, _, _ := e.do("PUT", path, analyst, input("2026-11-28T01:00:00Z", "MP"), "If-Match", `"3"`); code != 403 {
		t.Fatalf("an analyst cannot edit a reviewed event: %d", code)
	}
	if code, _, _ := e.do("DELETE", path, analyst, nil, "If-Match", `"3"`); code != 403 {
		t.Fatalf("an analyst cannot delete a reviewed event: %d", code)
	}

	// Measurements: only for the version measured, without changing the version.
	mag := 1.9
	energy := 1.2e8
	meas := map[string]any{"based_on_version": 2, "magnitudes": []MagnitudeEntry{{Type: "ML", Value: mag, Method: "ML-amax-v1"}},
		"energy_j": energy, "energy_method": "GR-1956", "amplitudes": []map[string]any{{"sid": "FDSN:XX_STN01_00_H_H_Z",
			"type": "Amax", "value": 3.1, "unit": "um", "begin": "2026-11-28T01:00:00Z", "end": "2026-11-28T01:00:20Z", "method": "disp-amax-v1"}}}
	if code, _, _ := e.do("PUT", path+"/measurements", analyst, meas); code != 403 {
		t.Fatalf("an analyst cannot write measurements: %d", code)
	}
	if code, _, _ := e.do("PUT", path+"/measurements", magApp, meas); code != 409 {
		t.Fatalf("measurements for an older version: %d", code)
	}
	meas["based_on_version"] = 3
	code, _, b = e.do("PUT", path+"/measurements", magApp, meas)
	if ev := e.event(b); code != 200 || ev.Version != 3 || *ev.Magnitude != mag || len(ev.Amplitudes) != 1 || ev.MeasuredAt == nil {
		t.Fatalf("measure %d %s", code, b)
	}
	// Moving the window clears them.
	moved := input("2026-11-28T01:00:05Z", "VTB")
	moved["evaluation_status"] = "reviewed"
	code, _, b = e.do("PUT", path, seismo, moved, "If-Match", `"3"`)
	if ev := e.event(b); code != 200 || ev.Magnitude != nil || len(ev.Amplitudes) != 0 {
		t.Fatalf("a moved window must clear measurements: %d %s", code, b)
	}

	// Automatic events: an analyst may reject one, not a manual one.
	auto := input("2026-11-28T02:00:00Z", "AUTO")
	auto["evaluation_mode"] = "automatic"
	_, _, b = e.do("POST", "/v1/events", analyst, auto)
	a := e.event(b)
	auto["evaluation_status"] = "rejected"
	if code, _, b := e.do("PUT", "/v1/events/"+a.ID, analyst, auto, "If-Match", `"1"`); code != 200 {
		t.Fatalf("rejecting an automatic event: %d %s", code, b)
	}
	_, _, b = e.do("POST", "/v1/events", analyst, input("2026-11-28T03:00:00Z", "LF"))
	m := e.event(b)
	rej := input("2026-11-28T03:00:00Z", "LF")
	rej["evaluation_status"] = "rejected"
	if code, _, _ := e.do("PUT", "/v1/events/"+m.ID, analyst, rej, "If-Match", `"1"`); code != 403 {
		t.Fatalf("rejecting a manual event needs review: %d", code)
	}

	// Delete, list, restore, revisions.
	if code, _, _ := e.do("DELETE", "/v1/events/"+m.ID, analyst, nil, "If-Match", `"1"`); code != 200 {
		t.Fatal("delete")
	}
	code, _, b = e.do("GET", "/v1/events?start=2026-11-28T00:00:00Z&end=2026-11-29T00:00:00Z", viewer, nil)
	var page struct {
		Events []Event `json:"events"`
		Next   string  `json:"next"`
	}
	json.Unmarshal(b, &page)
	if code != 200 || len(page.Events) != 2 || page.Events[0].ID != a.ID {
		t.Fatalf("list (newest first, deleted left out): %d %s", code, b)
	}
	if code, _, _ := e.do("POST", "/v1/events/"+m.ID+"/restore", analyst, nil); code != 403 {
		t.Fatal("restore needs review")
	}
	if code, _, _ := e.do("POST", "/v1/events/"+m.ID+"/restore", seismo, nil); code != 200 {
		t.Fatal("restore")
	}
	code, _, b = e.do("GET", path+"/revisions", viewer, nil)
	var revs struct{ Revisions []Revision }
	json.Unmarshal(b, &revs)
	actions := []string{}
	for _, r := range revs.Revisions {
		actions = append(actions, r.Action+fmt.Sprint(r.Version))
	}
	if strings.Join(actions, ",") != "create1,update2,update3,measure3,update4" {
		t.Fatalf("revisions: %v", actions)
	}

	// Paging.
	code, _, b = e.do("GET", "/v1/events?start=2026-11-28T00:00:00Z&end=2026-11-29T00:00:00Z&limit=2", viewer, nil)
	json.Unmarshal(b, &page)
	if len(page.Events) != 2 || page.Next == "" {
		t.Fatalf("page 1: %s", b)
	}
	_, _, b = e.do("GET", "/v1/events?start=2026-11-28T00:00:00Z&end=2026-11-29T00:00:00Z&limit=2&before="+page.Next, viewer, nil)
	json.Unmarshal(b, &page)
	if len(page.Events) != 1 || page.Events[0].ID != ev.ID || page.Next != "" {
		t.Fatalf("page 2: %s", b)
	}
	// Numbered pages: an offset, and the total the filters match.
	_, _, b = e.do("GET", "/v1/events?start=2026-11-28T00:00:00Z&end=2026-11-29T00:00:00Z&limit=2&offset=2&total=true", viewer, nil)
	var numbered struct {
		Events []Event `json:"events"`
		Total  *int    `json:"total"`
	}
	json.Unmarshal(b, &numbered)
	if len(numbered.Events) != 1 || numbered.Events[0].ID != ev.ID || numbered.Total == nil || *numbered.Total != 3 {
		t.Fatalf("offset page with total: %s", b)
	}
	if code, _, _ := e.do("GET", "/v1/events?offset=-1", viewer, nil); code != 400 {
		t.Fatalf("a negative offset: %d", code)
	}
}

func TestSeismicityAndStream(t *testing.T) {
	e := setup(t)
	stream := make(chan string, 16)
	go func() {
		req, _ := http.NewRequest("GET", e.srv.URL+"/v1/events/stream?volcano=volcano1", nil)
		req.Header.Set("Authorization", "Bearer "+viewer)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			return
		}
		defer resp.Body.Close()
		sc := bufio.NewScanner(resp.Body)
		sc.Buffer(make([]byte, 1<<20), 1<<20)
		for sc.Scan() {
			if l := sc.Text(); strings.HasPrefix(l, "event: ") {
				stream <- strings.TrimPrefix(l, "event: ")
			}
		}
	}()
	time.Sleep(300 * time.Millisecond) // the stream is open

	// 27 Nov 17:30 UTC is 28 Nov 00:30 WIB; 27 Nov 16:30 UTC is 27 Nov 23:30 WIB.
	for _, x := range []struct{ at, typ string }{{"2026-11-27T17:30:00Z", "VTA"}, {"2026-11-27T17:45:00Z", "VTA"},
		{"2026-11-27T16:30:00Z", "ROCKFALL"}, {"2026-11-28T05:00:00Z", "VTA"}} {
		if code, _, b := e.do("POST", "/v1/events", analyst, input(x.at, x.typ)); code != 201 {
			t.Fatalf("%d %s", code, b)
		}
	}
	select {
	case a := <-stream:
		if a != "create" {
			t.Fatalf("stream: %s", a)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("no change arrived on the stream")
	}

	code, _, b := e.do("GET", "/v1/seismicity?start=2026-11-26T17:00:00Z&end=2026-11-28T17:00:00Z&bin=day", viewer, nil)
	var s Seismicity
	json.Unmarshal(b, &s)
	if code != 200 || len(s.Bins) != 2 || s.Counts["VTA"][0] != 0 || s.Counts["VTA"][1] != 3 || s.Counts["ROCKFALL"][0] != 1 ||
		s.Total.Counts[1] != 3 || strings.Join(s.Types, ",") != "VTA,ROCKFALL" {
		t.Fatalf("day bins in WIB: %d %s", code, b)
	}
	if !strings.Contains(string(b), `"2026-11-28T00:00:00+07:00"`) {
		t.Fatalf("bins carry the zone's offset: %s", b)
	}
	code, _, b = e.do("GET", "/v1/seismicity?start=2026-11-27T17:00:00Z&end=2026-11-27T19:00:00Z&bin=hour&type=VTA", viewer, nil)
	s = Seismicity{}
	json.Unmarshal(b, &s)
	if code != 200 || len(s.Bins) != 2 || s.Counts["VTA"][0] != 2 || s.Counts["ROCKFALL"] != nil {
		t.Fatalf("hour bins: %s", b)
	}

	// The same filters as the list, and a summary: the largest event, and how many await review.
	if _, err := e.store.db.Exec(context.Background(), `UPDATE events SET magnitude = 1.8, magnitude_type = 'ML' WHERE type = 'ROCKFALL'`); err != nil {
		t.Fatal(err)
	}
	_, _, b = e.do("GET", "/v1/seismicity?start=2026-11-26T17:00:00Z&end=2026-11-28T17:00:00Z&bin=day&mode=manual", viewer, nil)
	s = Seismicity{}
	json.Unmarshal(b, &s)
	if s.Total.Counts[0]+s.Total.Counts[1] != 4 || s.Largest == nil || s.Largest.Type != "ROCKFALL" || s.Largest.Magnitude != 1.8 || s.AwaitingReview != 0 {
		t.Fatalf("manual events with their largest: %s", b)
	}
	_, _, b = e.do("GET", "/v1/seismicity?start=2026-11-26T17:00:00Z&end=2026-11-28T17:00:00Z&bin=day&mode=automatic", viewer, nil)
	s = Seismicity{}
	json.Unmarshal(b, &s)
	if s.Total.Counts[0]+s.Total.Counts[1] != 0 || s.Largest != nil {
		t.Fatalf("no automatic events: %s", b)
	}
	_, _, b = e.do("GET", "/v1/seismicity?start=2026-11-26T17:00:00Z&end=2026-11-28T17:00:00Z&bin=day&status=rejected", viewer, nil)
	s = Seismicity{}
	json.Unmarshal(b, &s)
	if s.Total.Counts[0]+s.Total.Counts[1] != 0 {
		t.Fatalf("only rejected events, of which there are none: %s", b)
	}
}

type memSink struct {
	mu  sync.Mutex
	evs []CloudEvent
}

func (m *memSink) Publish(_ context.Context, _ string, evs []CloudEvent) error {
	m.mu.Lock()
	m.evs = append(m.evs, evs...)
	m.mu.Unlock()
	return nil
}

func TestOutboxPublishesInOrder(t *testing.T) {
	e := setup(t)
	old := OutboxDelay
	OutboxDelay = 0
	t.Cleanup(func() { OutboxDelay = old })
	for i := range 3 {
		e.do("POST", "/v1/events", analyst, input(fmt.Sprintf("2026-11-28T0%d:00:00Z", i), "VTA"))
	}
	sink := &memSink{}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go e.store.RunOutbox(ctx, sink, "id-obs1", nil)
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		sink.mu.Lock()
		n := len(sink.evs)
		sink.mu.Unlock()
		if n == 3 {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	sink.mu.Lock()
	defer sink.mu.Unlock()
	if len(sink.evs) != 3 {
		t.Fatalf("published %d", len(sink.evs))
	}
	for i, ev := range sink.evs {
		if ev.Type != "id.kaldera.event.create" || ev.Region != "id-obs1" || (i > 0 && ev.Sequence <= sink.evs[i-1].Sequence) {
			t.Fatalf("%+v", ev)
		}
	}
}
