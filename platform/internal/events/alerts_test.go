package events

// Activity alerts against PostgreSQL.

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestAlerts(t *testing.T) {
	e := setup(t)
	ctx := context.Background()
	rule := e.cfg.Volcanoes[0].Alerts.Rules[0]
	at := time.Date(2026, 11, 28, 3, 0, 0, 0, time.UTC)
	eval := func(now time.Time) *Transition {
		tr, err := e.store.EvaluateRule(ctx, "volcano1", rule, now)
		if err != nil {
			t.Fatal(err)
		}
		return tr
	}
	for i := range 2 {
		e.do("POST", "/v1/events", analyst, input(at.Add(time.Duration(i)*time.Minute).Format(time.RFC3339), "VTA"))
	}
	e.do("POST", "/v1/events", analyst, input(at.Add(3*time.Minute).Format(time.RFC3339), "LF")) // not in the rule
	if tr := eval(at.Add(5 * time.Minute)); tr != nil {
		t.Fatalf("2 of 3 must not fire: %+v", tr)
	}
	_, _, b := e.do("POST", "/v1/events", analyst, input(at.Add(4*time.Minute).Format(time.RFC3339), "VTB"))
	third := e.event(b)
	tr := eval(at.Add(5 * time.Minute))
	if tr == nil || tr.Transition != "firing" || tr.Alert.Value != 3 || tr.Alert.State != "firing" || len(tr.Alert.EventIDs) != 3 ||
		tr.Alert.EventIDs[0] != third.ID {
		t.Fatalf("firing: %+v", tr)
	}
	if tr := eval(at.Add(6 * time.Minute)); tr != nil {
		t.Fatalf("no change, no transition: %+v", tr)
	}
	e.do("POST", "/v1/events", analyst, input(at.Add(7*time.Minute).Format(time.RFC3339), "VTA"))
	if tr := eval(at.Add(8 * time.Minute)); tr == nil || tr.Transition != "updated" || tr.Alert.Peak != 4 {
		t.Fatalf("a higher peak: %+v", tr)
	}

	// Gauges, list, acknowledge.
	_, _, b = e.do("GET", "/v1/alerts?state=firing", viewer, nil)
	var list struct{ Alerts []Alert }
	json.Unmarshal(b, &list)
	if len(list.Alerts) != 1 {
		t.Fatalf("firing list: %s", b)
	}
	id := list.Alerts[0].ID
	if code, _, _ := e.do("POST", "/v1/alerts/"+id+"/acknowledge", viewer, nil); code != 403 {
		t.Fatal("a viewer cannot acknowledge")
	}
	code, _, b := e.do("POST", "/v1/alerts/"+id+"/acknowledge", analyst, nil)
	var acked Alert
	json.Unmarshal(b, &acked)
	if code != 200 || acked.AcknowledgedBy != "ana" || acked.AcknowledgedAt == nil {
		t.Fatalf("acknowledge %d %s", code, b)
	}
	if code, _, _ := e.do("POST", "/v1/alerts/not-a-uuid/acknowledge", analyst, nil); code != 404 {
		t.Fatalf("unknown alert: %d", code)
	}

	// Resolves only after staying below for clear_s (600 s): the events leave the 1 h window at 04:07.
	if tr := eval(at.Add(70 * time.Minute)); tr != nil {
		t.Fatalf("below for the first time: %+v", tr)
	}
	if tr := eval(at.Add(75 * time.Minute)); tr != nil {
		t.Fatalf("below for 5 min: %+v", tr)
	}
	tr = eval(at.Add(81 * time.Minute))
	if tr == nil || tr.Transition != "resolved" || tr.Alert.ResolvedAt == nil || tr.Alert.Peak != 4 {
		t.Fatalf("resolved: %+v", tr)
	}
	// The transitions are recorded in order.
	rows, _ := e.store.db.Query(ctx, `SELECT transition FROM alert_transitions ORDER BY seq`)
	var got []string
	for rows.Next() {
		var s string
		rows.Scan(&s)
		got = append(got, s)
	}
	rows.Close()
	if strings.Join(got, ",") != "firing,updated,acknowledged,resolved" {
		t.Fatalf("transitions: %v", got)
	}
	_, _, b = e.do("GET", "/v1/alert-rules", viewer, nil)
	if !strings.Contains(string(b), `"id":"vt-swarm"`) || !strings.Contains(string(b), `"state":"ok"`) {
		t.Fatalf("rules: %s", b)
	}
}
