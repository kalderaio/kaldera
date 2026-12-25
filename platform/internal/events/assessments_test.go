package events

// Assessments against PostgreSQL: periods, evidence, the workflow and its rights, and the alert level.

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"testing"
	"time"
)

func (e *env) assessment(b []byte) Assessment {
	e.t.Helper()
	var a Assessment
	if err := json.Unmarshal(b, &a); err != nil {
		e.t.Fatalf("%v: %s", err, b)
	}
	return a
}

// move posts a workflow action with the version and returns the status code and the report.
func (e *env) move(a Assessment, action, token, comment string) (int, Assessment, []byte) {
	e.t.Helper()
	code, _, b := e.do("POST", "/v1/assessments/"+a.ID+"/"+action, token, map[string]string{"comment": comment}, "If-Match", etag(a.Version))
	if code == 200 {
		return code, e.assessment(b), b
	}
	return code, a, b
}

func (e *env) write(a Assessment, token string, text map[string]any) (int, Assessment, []byte) {
	e.t.Helper()
	code, _, b := e.do("PUT", "/v1/assessments/"+a.ID, token, text, "If-Match", etag(a.Version))
	if code == 200 {
		return code, e.assessment(b), b
	}
	return code, a, b
}

func TestAssessmentWorkflow(t *testing.T) {
	e := setup(t)
	// 20 Nov in WIB is 19 Nov 17:00 to 20 Nov 17:00 UTC. Two events on the 20th, one on the 19th (the previous day).
	for _, at := range []string{"2026-11-20T03:00:00Z", "2026-11-20T04:00:00Z", "2026-11-19T03:00:00Z"} {
		if code, _, b := e.do("POST", "/v1/events", analyst, input(at, "VTA")); code != 201 {
			t.Fatalf("%d %s", code, b)
		}
	}
	day := map[string]any{"volcano": "volcano1", "kind": "daily", "period_start": "2026-11-20"}

	// Who may start one, and which periods.
	if code, _, _ := e.do("POST", "/v1/assessments", viewer, day); code != 403 {
		t.Fatalf("a viewer cannot start a report: %d", code)
	}
	for _, bad := range []map[string]any{
		{"volcano": "volcano1", "kind": "daily", "period_start": "2099-01-01"},
		{"volcano": "volcano1", "kind": "special", "period_start": "2026-10-01", "period_end": "2026-11-20"},
		{"volcano": "volcano1", "kind": "special", "period_start": "2026-11-20", "period_end": "2026-11-19"},
		{"volcano": "volcano1", "kind": "monthly", "period_start": "2026-11-20"},
		{"volcano": "volcano1", "kind": "daily", "period_start": "20 Nov"},
	} {
		if code, _, b := e.do("POST", "/v1/assessments", analyst, bad); code != 400 {
			t.Fatalf("%v: %d %s", bad, code, b)
		}
	}

	// A draft with its evidence.
	code, _, b := e.do("POST", "/v1/assessments", analyst, day)
	if code != 201 {
		t.Fatalf("create: %d %s", code, b)
	}
	a := e.assessment(b)
	var snap Snapshot
	json.Unmarshal(a.Snapshot, &snap)
	if a.Status != "draft" || a.TimeZone != "Asia/Jakarta" || a.Author != "ana" || a.Version != 1 || a.PeriodStart.Format("2006-01-02T15:04Z") != "2026-11-19T17:00Z" ||
		snap.Bin != "hour" || len(snap.Seismicity.Bins) != 24 || snap.Totals.Events != 2 || snap.Totals.ByType["VTA"] != 2 ||
		snap.Previous.Events != 1 || a.LevelBefore != nil || len(a.Transitions) != 1 {
		t.Fatalf("draft: %s", b)
	}
	if code, _, b := e.do("POST", "/v1/assessments", seismo, day); code != 409 || !strings.Contains(string(b), a.ID) {
		t.Fatalf("one daily report per day: %d %s", code, b)
	}

	// Editing, with the version.
	text := map[string]any{"summary_id": "Dua gempa VTA.", "summary_en": "Two VTA events.", "level": "siaga"}
	code, a2, b := e.write(a, analyst, text)
	if code != 200 || a2.Version != 2 || a2.SummaryEN != "Two VTA events." || a2.Level == nil || *a2.Level != "siaga" {
		t.Fatalf("update: %d %s", code, b)
	}
	if code, _, _ := e.write(a, analyst, text); code != 412 {
		t.Fatalf("a stale version is refused: %d", code)
	}
	if code, _, _ := e.write(a2, analyst, map[string]any{"level": "erupting"}); code != 400 {
		t.Fatalf("an unknown level is refused: %d", code)
	}
	if code, _, _ := e.write(a2, viewer, text); code != 403 {
		t.Fatalf("a viewer cannot edit: %d", code)
	}

	// Submit; then the text is fixed until it is returned.
	code, a3, b := e.move(a2, "submit", analyst, "")
	if code != 200 || a3.Status != "in_review" {
		t.Fatalf("submit: %d %s", code, b)
	}
	if code, _, _ := e.write(a3, analyst, text); code != 400 {
		t.Fatalf("a report in review cannot be edited: %d", code)
	}
	if code, _, _ := e.move(a3, "publish", analyst, ""); code != 403 {
		t.Fatalf("an analyst cannot publish: %d", code)
	}
	// A level change needs its interpretation and recommendations.
	if code, _, b := e.move(a3, "publish", seismo, ""); code != 400 || !strings.Contains(string(b), "level change") {
		t.Fatalf("a level change without its reasons: %d %s", code, b)
	}
	if code, _, _ := e.move(a3, "return", seismo, ""); code != 400 {
		t.Fatalf("returning needs a comment: %d", code)
	}
	code, a4, _ := e.move(a3, "return", seismo, "Add the interpretation and the recommendations.")
	if code != 200 || a4.Status != "draft" {
		t.Fatalf("return: %d", code)
	}
	text["interpretation_id"] = "Aktivitas meningkat."
	text["recommendations_id"] = "Tidak ada kegiatan dalam radius 5 km."
	_, a5, _ := e.write(a4, analyst, text)
	_, a6, _ := e.move(a5, "submit", analyst, "")
	// Setting the official level needs a second factor from the last ten minutes on a person's sign-in.
	if code, _, b := e.move(a6, "publish", userToken(t, "sei"), ""); code != 403 || !strings.Contains(string(b), `"mfa_required"`) {
		t.Fatalf("publish without a recent second factor: %d %s", code, b)
	}
	code, pub, b := e.move(a6, "publish", seismo, "")
	if code != 200 || pub.Status != "published" || pub.Reviewer != "sei" || pub.PublishedAt == nil || pub.LevelBefore != nil || pub.SelfPublished {
		t.Fatalf("publish: %d %s", code, b)
	}
	code, _, b = e.do("GET", "/v1/activity-levels?volcano=volcano1", viewer, nil)
	var levels struct {
		Current *struct {
			Level        string `json:"level"`
			AssessmentID string `json:"assessment_id"`
			By           string `json:"by"`
		} `json:"current"`
		History []LevelChange `json:"history"`
	}
	json.Unmarshal(b, &levels)
	if code != 200 || levels.Current == nil || levels.Current.Level != "siaga" || levels.Current.AssessmentID != a.ID ||
		levels.Current.By != "sei" || len(levels.History) != 1 || levels.History[0].Previous != nil {
		t.Fatalf("the level after publishing: %d %s", code, b)
	}

	// The history, in order, and the published report frozen.
	var transitions []string
	for _, tr := range pub.Transitions {
		transitions = append(transitions, tr.Transition)
	}
	if strings.Join(transitions, ",") != "create,update,submit,return,update,submit,publish" || pub.Transitions[3].Comment == "" {
		t.Fatalf("transitions: %v", transitions)
	}
	if code, _, _ := e.move(pub, "refresh", analyst, ""); code != 400 {
		t.Fatalf("a published report's evidence is frozen: %d", code)
	}

	// The author does not publish their own report, unless an administrator.
	spec := map[string]any{"volcano": "volcano1", "kind": "special", "period_start": "2026-11-18", "period_end": "2026-11-20"}
	_, _, b = e.do("POST", "/v1/assessments", seismo, spec)
	s1 := e.assessment(b)
	_, s1, _ = e.write(s1, seismo, map[string]any{"summary_en": "Three days.", "level": "siaga"})
	_, s1, _ = e.move(s1, "submit", seismo, "")
	if code, _, _ := e.move(s1, "publish", seismo, ""); code != 403 {
		t.Fatalf("a reviewer cannot publish their own report: %d", code)
	}
	_, _, b = e.do("POST", "/v1/assessments", adminT, map[string]any{"volcano": "volcano1", "kind": "weekly", "period_start": "2026-11-13"})
	w1 := e.assessment(b)
	var wsnap Snapshot
	json.Unmarshal(w1.Snapshot, &wsnap)
	if wsnap.Bin != "day" || len(wsnap.Seismicity.Bins) != 7 || wsnap.Totals.Events != 1 {
		t.Fatalf("weekly evidence: %s", w1.Snapshot)
	}
	_, w1, _ = e.write(w1, adminT, map[string]any{"summary_en": "A quiet week.", "level": "siaga"})
	_, w1, _ = e.move(w1, "submit", adminT, "")
	code, w1, b = e.move(w1, "publish", adminT, "")
	if code != 200 || !w1.SelfPublished || w1.LevelBefore == nil || *w1.LevelBefore != "siaga" {
		t.Fatalf("an administrator may publish their own: %d %s", code, b)
	}
	_, _, b = e.do("GET", "/v1/activity-levels?volcano=volcano1", viewer, nil)
	json.Unmarshal(b, &levels)
	if len(levels.History) != 1 {
		t.Fatalf("the same level again is not a change: %s", b)
	}

	// Withdrawing: a reviewer, with a reason; the level stays; the day is free for a corrected report.
	if code, _, _ := e.move(pub, "withdraw", analyst, "wrong"); code != 403 {
		t.Fatalf("an analyst cannot withdraw: %d", code)
	}
	if code, _, _ := e.move(pub, "withdraw", seismo, ""); code != 400 {
		t.Fatalf("withdrawing needs a reason: %d", code)
	}
	code, wd, _ := e.move(pub, "withdraw", seismo, "The VTA count was wrong.")
	if code != 200 || wd.Status != "withdrawn" || wd.WithdrawReason == "" || wd.WithdrawnAt == nil {
		t.Fatalf("withdraw: %d", code)
	}
	_, _, b = e.do("GET", "/v1/activity-levels?volcano=volcano1", viewer, nil)
	json.Unmarshal(b, &levels)
	if levels.Current == nil || levels.Current.Level != "siaga" {
		t.Fatalf("withdrawing does not change the level back: %s", b)
	}
	if code, _, b := e.do("POST", "/v1/assessments", analyst, day); code != 201 {
		t.Fatalf("a corrected report for a withdrawn day: %d %s", code, b)
	}

	// The list: newest period first, filtered, with the total.
	code, _, b = e.do("GET", "/v1/assessments?volcano=volcano1&limit=2", viewer, nil)
	var list struct {
		Assessments []Assessment `json:"assessments"`
		Total       int          `json:"total"`
	}
	json.Unmarshal(b, &list)
	if code != 200 || list.Total != 4 || len(list.Assessments) != 2 || list.Assessments[0].Snapshot != nil {
		t.Fatalf("list: %d %s", code, b)
	}
	_, _, b = e.do("GET", "/v1/assessments?volcano=volcano1&status=published,withdrawn", viewer, nil)
	json.Unmarshal(b, &list)
	if list.Total != 2 {
		t.Fatalf("by status: %s", b)
	}
	_, _, b = e.do("GET", "/v1/assessments?volcano=volcano1&kind=special", viewer, nil)
	json.Unmarshal(b, &list)
	if list.Total != 1 || list.Assessments[0].Status != "in_review" || list.Assessments[0].LevelBefore == nil {
		t.Fatalf("by kind, a draft showing the level in force: %s", b)
	}
}

// topicSink records what was published, per topic.
type topicSink struct {
	mu  sync.Mutex
	got map[string][]CloudEvent
}

func (s *topicSink) Publish(_ context.Context, topic string, evs []CloudEvent) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.got[topic] = append(s.got[topic], evs...)
	return nil
}

func TestAssessmentsArePublished(t *testing.T) {
	e := setup(t)
	old := OutboxDelay
	OutboxDelay = 0
	t.Cleanup(func() { OutboxDelay = old })
	_, _, b := e.do("POST", "/v1/assessments", analyst, map[string]any{"volcano": "volcano1", "kind": "daily", "period_start": "2026-11-20"})
	a := e.assessment(b)
	e.write(a, analyst, map[string]any{"summary_en": "Quiet."})
	sink := &topicSink{got: map[string][]CloudEvent{}}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go e.store.RunOutbox(ctx, sink, "id-obs1", nil)
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		sink.mu.Lock()
		n := len(sink.got[AssessmentTopic])
		sink.mu.Unlock()
		if n == 2 {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	sink.mu.Lock()
	defer sink.mu.Unlock()
	evs := sink.got[AssessmentTopic]
	if len(evs) != 2 || evs[0].Type != "id.kaldera.assessment.create" || evs[1].Type != "id.kaldera.assessment.update" ||
		evs[1].Subject != a.ID || evs[1].Actor != "ana" || !strings.Contains(string(evs[1].Data), "Quiet.") ||
		strings.Contains(string(evs[1].Data), "snapshot") {
		t.Fatalf("published: %+v", evs)
	}
}
