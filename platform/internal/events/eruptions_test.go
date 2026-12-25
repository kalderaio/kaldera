package events

import (
	"context"
	"encoding/json"
	"sync"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/authz"
)

type eruptionList struct {
	Current   *Eruption
	Eruptions []Eruption
	Proposals []Alert
}

func (e *env) eruptions() eruptionList {
	e.t.Helper()
	code, _, b := e.do("GET", "/v1/eruptions?volcano=volcano1", viewer, nil)
	var l eruptionList
	if err := json.Unmarshal(b, &l); code != 200 || err != nil {
		e.t.Fatalf("list: %d %s", code, b)
	}
	return l
}

func (e *env) eruption(want int, method, path, token string, body any, hdr ...string) Eruption {
	e.t.Helper()
	code, _, b := e.do(method, path, token, body, hdr...)
	if code != want {
		e.t.Fatalf("%s %s: %d, want %d: %s", method, path, code, want, b)
	}
	var er Eruption
	_ = json.Unmarshal(b, &er)
	return er
}

func TestEruptionRecord(t *testing.T) {
	e := setup(t)
	if l := e.eruptions(); l.Current != nil || l.Eruptions == nil || l.Proposals == nil {
		t.Fatalf("quiet: %+v", l)
	}
	began := time.Now().UTC().Add(-3 * time.Hour).Truncate(time.Second)
	at := func(d time.Duration) string { return began.Add(d).Format(time.RFC3339) }
	body := map[string]any{"volcano": "volcano1", "began_at": at(0), "note": " Column seen "}

	e.eruption(403, "POST", "/v1/eruptions", viewer, body)
	for _, bad := range []map[string]any{
		{"volcano": "volcano1"},
		{"volcano": "volcano1", "began_at": at(24 * time.Hour)},
		{"volcano": "volcano1", "began_at": at(0), "ended_at": at(-time.Hour)},
		{"volcano": "volcano1", "began_at": at(0), "alert_id": "00000000-0000-0000-0000-000000000001"},
		{"volcano": "nowhere", "began_at": at(0)},
	} {
		if code, _, b := e.do("POST", "/v1/eruptions", analyst, bad); code != 400 {
			t.Fatalf("%v: %d %s", bad, code, b)
		}
	}
	er := e.eruption(201, "POST", "/v1/eruptions", analyst, body)
	if er.BeganBy != "ana" || er.Note != "Column seen" || er.EndedAt != nil || er.Version != 1 || !er.BeganAt.Equal(began) {
		t.Fatalf("declared: %+v", er)
	}
	e.eruption(409, "POST", "/v1/eruptions", seismo, body)
	if l := e.eruptions(); l.Current == nil || l.Current.ID != er.ID {
		t.Fatalf("current: %+v", l)
	}

	path := "/v1/eruptions/" + er.ID
	e.eruption(400, "PUT", path, analyst, map[string]any{"began_at": at(0)})
	e.eruption(412, "PUT", path, analyst, map[string]any{"began_at": at(0)}, "If-Match", etag(9))
	er = e.eruption(200, "PUT", path, analyst, map[string]any{"began_at": at(-time.Minute), "note": "Earlier"}, "If-Match", etag(1))
	er = e.eruption(200, "PUT", path, seismo, map[string]any{"began_at": at(-time.Minute), "ended_at": at(time.Hour)}, "If-Match", etag(er.Version))
	if er.EndedBy != "sei" || er.EndedAt == nil {
		t.Fatalf("ended: %+v", er)
	}
	if l := e.eruptions(); l.Current != nil || len(l.Eruptions) != 1 {
		t.Fatalf("after the end: %+v", l)
	}
	e.eruption(409, "POST", "/v1/eruptions", analyst, map[string]any{"volcano": "volcano1", "began_at": at(30 * time.Minute)})
	second := e.eruption(201, "POST", "/v1/eruptions", analyst, map[string]any{"volcano": "volcano1", "began_at": at(2 * time.Hour)})
	e.eruption(409, "PUT", path, analyst, map[string]any{"began_at": at(0)}, "If-Match", etag(er.Version))
	e.eruption(400, "POST", "/v1/eruptions/"+second.ID+"/withdraw", analyst, map[string]any{"reason": " "}, "If-Match", etag(1))
	e.eruption(200, "POST", "/v1/eruptions/"+second.ID+"/withdraw", analyst, map[string]any{"reason": "Dust from a rockfall"}, "If-Match", etag(1))
	e.eruption(400, "PUT", "/v1/eruptions/"+second.ID, analyst, map[string]any{"began_at": at(2 * time.Hour)}, "If-Match", etag(2))
	er = e.eruption(200, "PUT", path, analyst, map[string]any{"began_at": at(0)}, "If-Match", etag(er.Version))
	if er.EndedBy != "" {
		t.Fatalf("resumed: %+v", er)
	}

	l := e.eruptions()
	var steps []string
	for _, x := range l.Eruptions[1].Transitions {
		steps = append(steps, x.Transition)
	}
	if got, _ := json.Marshal(steps); string(got) != `["declare","correct","end","resume"]` || l.Eruptions[0].Status != "withdrawn" {
		t.Fatalf("history: %s %+v", got, l)
	}
}

func TestEruptionDeclaredOnce(t *testing.T) {
	e := setup(t)
	body := map[string]any{"volcano": "volcano1", "began_at": time.Now().UTC().Add(-time.Minute).Format(time.RFC3339)}
	codes := make([]int, 8)
	var wg sync.WaitGroup
	for i := range codes {
		wg.Add(1)
		go func() { defer wg.Done(); codes[i], _, _ = e.do("POST", "/v1/eruptions", analyst, body) }()
	}
	wg.Wait()
	n := map[int]int{}
	for _, c := range codes {
		n[c]++
	}
	if n[201] != 1 || n[409] != 7 {
		t.Fatalf("one eruption, whoever is first: %v", codes)
	}
}

func TestServiceCannotDeclareEruption(t *testing.T) {
	e := setup(t)
	if err := e.store.Authz.Write(context.Background(), []authz.Tuple{{User: "service:locator", Relation: "analyst", Object: "catalogue:main"}}, nil); err != nil {
		t.Fatal(err)
	}
	e.eruption(403, "POST", "/v1/eruptions", "locator-0000000000", map[string]any{"volcano": "volcano1", "began_at": time.Now().UTC().Format(time.RFC3339)})
}

func TestEruptionProposals(t *testing.T) {
	e := setup(t)
	rule := func(id, severity string) Rule {
		return Rule{ID: id, DisplayName: id, Types: []string{"AWANPANAS"}, Measure: "count", WindowS: 600, Threshold: 1, Severity: severity}
	}
	fire := func(id, severity string, at time.Time) string {
		t.Helper()
		tr, err := e.store.EvaluateRule(context.Background(), "volcano1", rule(id, severity), at)
		if err != nil || tr == nil {
			t.Fatalf("%s did not fire: %v", id, err)
		}
		return tr.Alert.ID
	}
	now := time.Now().UTC()
	e.do("POST", "/v1/events", analyst, input(now.Add(-time.Minute).Format(time.RFC3339), "AWANPANAS"))
	fire("notice", "warning", now)
	first := fire("pdc", "critical", now)
	if l := e.eruptions(); l.Current != nil || len(l.Proposals) != 1 || l.Proposals[0].ID != first {
		t.Fatalf("a critical alert proposes and declares nothing: %+v", l)
	}
	if code, _, _ := e.do("POST", "/v1/eruption-proposals/"+first+"/dismiss", viewer, nil); code != 403 {
		t.Fatalf("viewer dismissed: %d", code)
	}
	if code, _, b := e.do("POST", "/v1/eruption-proposals/"+first+"/dismiss", analyst, nil); code != 204 {
		t.Fatalf("dismiss: %d %s", code, b)
	}
	if l := e.eruptions(); len(l.Proposals) != 0 {
		t.Fatalf("dismissed: %+v", l.Proposals)
	}
	second := fire("pdc-2", "critical", now)
	er := e.eruption(201, "POST", "/v1/eruptions", analyst, map[string]any{"volcano": "volcano1", "began_at": now.Add(-time.Minute).Format(time.RFC3339), "alert_id": second})
	if er.AlertID == nil || *er.AlertID != second {
		t.Fatalf("alert kept: %+v", er)
	}
	fire("pdc-3", "critical", now)
	if l := e.eruptions(); len(l.Proposals) != 0 {
		t.Fatalf("no proposals while one is declared: %+v", l.Proposals)
	}
	if ps, err := e.store.EruptionProposals(context.Background(), "volcano1", now); err != nil || len(ps) != 0 {
		t.Fatalf("%v %v", ps, err)
	}
}

func TestEruptionNotes(t *testing.T) {
	e := setup(t)
	path := "/v1/eruption-notes"
	if code, _, _ := e.do("POST", path, viewer, map[string]any{"volcano": "volcano1", "kind": "seen", "text": "x"}); code != 403 {
		t.Fatalf("viewer wrote: %d", code)
	}
	for _, bad := range []map[string]any{
		{"volcano": "volcano1", "kind": "guess", "text": "x"},
		{"volcano": "volcano1", "kind": "seen", "text": "  "},
		{"volcano": "volcano1", "kind": "seen", "text": "x", "at": time.Now().Add(time.Hour).UTC().Format(time.RFC3339)},
	} {
		if code, _, b := e.do("POST", path, analyst, bad); code != 400 {
			t.Fatalf("%v: %d %s", bad, code, b)
		}
	}
	for _, at := range []time.Duration{-48 * time.Hour, -time.Hour, -time.Minute} {
		if code, _, b := e.do("POST", path, analyst, map[string]any{"volcano": "volcano1", "kind": "decided", "text": " Field team called back ",
			"at": time.Now().Add(at).UTC().Format(time.RFC3339)}); code != 201 {
			t.Fatalf("add: %d %s", code, b)
		}
	}
	_, _, b := e.do("GET", path+"?volcano=volcano1", viewer, nil)
	var l struct{ Notes []EruptionNote }
	if err := json.Unmarshal(b, &l); err != nil || len(l.Notes) != 2 || l.Notes[0].Text != "Field team called back" || l.Notes[0].Author != "ana" || !l.Notes[0].At.After(l.Notes[1].At) {
		t.Fatalf("the last day, newest first: %s", b)
	}
}

func TestEruptionChangesAreStreamed(t *testing.T) {
	e := setup(t)
	er := e.eruption(201, "POST", "/v1/eruptions", analyst, map[string]any{"volcano": "volcano1", "began_at": time.Now().UTC().Add(-time.Minute).Format(time.RFC3339)})
	n, err := e.store.AddEruptionNote(context.Background(), EruptionNote{Volcano: "volcano1", Kind: "seen", Text: "Ash"}, time.Now().UTC())
	if err != nil {
		t.Fatal(err)
	}
	h := NewHub(e.store)
	for _, id := range []string{"eruption:" + er.ID, "eruption-note:" + n.ID} {
		if c, ok := h.change(context.Background(), id, "x"); !ok || c.volcano != "volcano1" || c.perm != permEruptionsRead {
			t.Fatalf("%s: %+v %v", id, c, ok)
		}
	}
}
