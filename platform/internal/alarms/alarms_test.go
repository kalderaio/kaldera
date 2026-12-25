package alarms

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"
)

func signal(key, sev string) map[string]any {
	return map[string]any{"source": "health", "key": key, "state": "raise", "severity": sev, "title": "station ST02: silent",
		"detail": "every stream stopped", "subject": map[string]any{"kind": "station", "id": "ST02"}}
}

func clearSignal(key string) map[string]any {
	return map[string]any{"source": "health", "key": key, "state": "clear"}
}

func alarmOf(out map[string]any) map[string]any { return out["alarm"].(map[string]any) }

func kinds(a map[string]any) []string {
	var out []string
	for _, e := range objs(a["timeline"]) {
		out = append(out, e["kind"].(string))
	}
	return out
}

func TestPermissions(t *testing.T) {
	fx := newFixture(t)
	fx.must(401, "GET", "/v1/alarms", "", nil)
	fx.must(200, "GET", "/v1/alarms", viewerTok, nil)
	fx.must(403, "POST", "/v1/alarms", viewerTok, map[string]any{"title": "x", "severity": "low"})
	fx.must(403, "POST", "/v1/signals", adminTok, signal("x", "low"))
	fx.must(200, "POST", "/v1/signals", detectorTok, signal("swarm", "low"))
	fx.must(403, "POST", "/v1/alarms", detectorTok, map[string]any{"title": "x", "severity": "low"})
	fx.must(403, "POST", "/v1/teams", analystTok, map[string]any{})
	fx.must(403, "POST", "/v1/rules", operatorTok, map[string]any{})
	fx.must(403, "POST", "/v1/overrides", viewerTok, map[string]any{})
	fx.must(403, "PUT", "/v1/handovers/tm-duty/0", viewerTok, map[string]any{"note": "x"})
}

func TestSignalLifecycleDedupAndFlaps(t *testing.T) {
	fx := newFixture(t)
	a := alarmOf(fx.must(200, "POST", "/v1/signals", feederTok, signal("ST02", "medium")))
	id := a["id"].(string)
	if a["state"] != "raised" || a["team_id"] != "tm-platform" || a["assignee"] != admin || a["name"] != "//alarms.openkaldera.org/alarms/"+id || a["dedup_key"] != "health:ST02" {
		t.Fatalf("raised and routed to the platform team's primary: %v", a)
	}
	fx.advance(time.Minute)
	b := alarmOf(fx.must(200, "POST", "/v1/signals", feederTok, signal("ST02", "high")))
	if b["id"] != id || b["severity"] != "high" || b["count"] != float64(1) {
		t.Fatalf("the same key refreshes the open alarm: %v", b)
	}
	fx.advance(time.Minute)
	c := alarmOf(fx.must(200, "POST", "/v1/signals", feederTok, clearSignal("ST02")))
	if c["state"] != "cleared" || c["active"] != false {
		t.Fatalf("cleared: %v", c)
	}
	fx.advance(3 * time.Minute)
	d := alarmOf(fx.must(200, "POST", "/v1/signals", feederTok, signal("ST02", "high")))
	if d["id"] != id || d["state"] != "raised" || d["flaps"] != float64(1) || d["count"] != float64(2) {
		t.Fatalf("back within the flap window: reopened: %v", d)
	}
	fx.must(200, "POST", "/v1/signals", feederTok, clearSignal("ST02"))
	fx.advance(11 * time.Minute)
	e := alarmOf(fx.must(200, "POST", "/v1/signals", feederTok, signal("ST02", "high")))
	if e["id"] == id {
		t.Fatal("after the flap window a new alarm is raised")
	}
	if got := kinds(d); strings.Join(got, ",") != "raised,routed,severity,cleared,reraised" {
		t.Fatalf("timeline: %v", got)
	}
	fx.refused(400, "source manual is for alarms people raise", "POST", "/v1/signals", feederTok, map[string]any{"source": "manual", "key": "x", "state": "raise"})
	if out := fx.must(200, "POST", "/v1/signals", feederTok, clearSignal("never-raised")); out["alarm"] != nil {
		t.Fatalf("clearing an unknown key changes nothing: %v", out)
	}
}

func TestRespondingToAnAlarm(t *testing.T) {
	fx := newFixture(t)
	fx.refused(400, "title is required", "POST", "/v1/alarms", analystTok, map[string]any{"severity": "high"})
	fx.refused(400, "subject.id is required", "POST", "/v1/alarms", analystTok, map[string]any{"title": "Smell of sulphur", "severity": "high", "subject": map[string]any{"kind": "station"}})
	a := fx.must(201, "POST", "/v1/alarms", analystTok, map[string]any{"title": "Smell of sulphur at the post", "severity": "high"})
	id := a["id"].(string)
	if a["source"] != "manual" || a["team_id"] != "tm-duty" || a["notify"] != true {
		t.Fatalf("manual alarm: %v", a)
	}
	path := "/v1/alarms/" + id
	fx.refused(403, "forbidden", "POST", path+"/acknowledge", viewerTok, nil)
	fx.refused(400, "minutes must be between 5", "POST", path+"/shelve", analystTok, map[string]any{"minutes": 1, "reason": "x"})
	fx.refused(400, "reason is required", "POST", path+"/shelve", analystTok, map[string]any{"minutes": 30})
	s := fx.must(200, "POST", path+"/shelve", analystTok, map[string]any{"minutes": 30, "reason": "maintenance at the post"})
	if s["shelved"] != true || s["shelf"].(map[string]any)["by"] != analyst {
		t.Fatalf("shelved: %v", s)
	}
	if n := len(objs(fx.must(200, "GET", "/v1/alarms", viewerTok, nil)["alarms"])); n != 0 {
		t.Fatalf("a shelved alarm leaves the active list: %d", n)
	}
	if n := len(objs(fx.must(200, "GET", "/v1/alarms?state=shelved", viewerTok, nil)["alarms"])); n != 1 {
		t.Fatalf("shelved list: %d", n)
	}
	fx.advance(31 * time.Minute)
	fx.tick()
	if a = fx.must(200, "GET", path, viewerTok, nil); a["shelved"] != false || a["shelf"] != nil {
		t.Fatalf("the shelving expires: %v", a)
	}
	fx.refused(409, "the alarm is not shelved", "POST", path+"/unshelve", analystTok, nil)
	ack := fx.must(200, "POST", path+"/acknowledge", operatorTok, map[string]any{"note": "on my way"})
	if ack["state"] != "acknowledged" || ack["acknowledged_by"] != operator {
		t.Fatalf("acknowledged: %v", ack)
	}
	fx.refused(409, "only a raised alarm can be acknowledged", "POST", path+"/acknowledge", operatorTok, nil)
	fx.must(200, "POST", path+"/notes", analystTok, map[string]any{"note": "it was the fumarole"})
	fx.refused(400, "note is required", "POST", path+"/resolve", analystTok, map[string]any{})
	r := fx.must(200, "POST", path+"/resolve", analystTok, map[string]any{"note": "fumarole, no hazard"})
	if r["state"] != "resolved" || r["closed_by"] != analyst {
		t.Fatalf("resolved: %v", r)
	}
	fx.refused(409, "already resolved", "POST", path+"/resolve", analystTok, map[string]any{"note": "again"})
	fx.refused(404, "alarm al-x not found", "GET", "/v1/alarms/al-x", viewerTok, nil)
}

func TestResolvedWhileActiveStaysResolvedUntilTheConditionClears(t *testing.T) {
	fx := newFixture(t)
	id := alarmOf(fx.must(200, "POST", "/v1/signals", feederTok, signal("ST06", "medium")))["id"].(string)
	fx.must(200, "POST", "/v1/alarms/"+id+"/resolve", analystTok, map[string]any{"note": "known outage"})
	again := alarmOf(fx.must(200, "POST", "/v1/signals", feederTok, signal("ST06", "medium")))
	if again["id"] != id || again["state"] != "resolved" {
		t.Fatalf("still the resolved alarm: %v", again)
	}
	fx.must(200, "POST", "/v1/signals", feederTok, clearSignal("ST06"))
	fx.advance(time.Hour)
	if fresh := alarmOf(fx.must(200, "POST", "/v1/signals", feederTok, signal("ST06", "medium"))); fresh["id"] == id {
		t.Fatal("after the condition cleared, a return is a new alarm")
	}
}

func TestEscalationLadder(t *testing.T) {
	fx := newFixture(t)
	a := fx.must(201, "POST", "/v1/alarms", analystTok, map[string]any{"title": "Tremor burst", "severity": "critical", "detail": "Felt at the post"})
	id := a["id"].(string)
	ladder := objs(a["ladder"])
	if len(ladder) != 3 || ladder[0]["state"] != "next" || ladder[1]["state"] != "waiting" || ladder[0]["email"] != admin || ladder[1]["email"] != analyst {
		t.Fatalf("ladder: %v", ladder)
	}
	fx.tick()
	pages := fx.pager.sent()
	if len(pages) != 1 || pages[0].Emails[0] != admin || pages[0].Title != "[CRITICAL] Tremor burst" || !strings.Contains(pages[0].Text, "https://console.example.org/alarms/a/"+id) ||
		pages[0].Ref != "//alarms.openkaldera.org/alarms/"+id || strings.Join(pages[0].Channels, ",") != "email,sms" {
		t.Fatalf("level 1 pages the primary at once: %+v", pages)
	}
	fx.advance(time.Minute)
	fx.tick()
	if len(fx.pager.sent()) != 1 {
		t.Fatal("level 2 waits two minutes")
	}
	fx.advance(time.Minute + time.Second)
	fx.tick()
	if p := fx.pager.sent(); len(p) != 2 || p[1].Emails[0] != analyst || !strings.Contains(p[1].Text, "escalated to level 2 (secondary)") {
		t.Fatalf("level 2 pages the secondary: %+v", p)
	}
	a = fx.must(200, "GET", "/v1/alarms/"+id, viewerTok, nil)
	if a["assignee"] != analyst || objs(a["steps"])[1]["status"] != "sent" || objs(a["steps"])[1]["broadcast_id"] != "pg-2" {
		t.Fatalf("after escalation: %v", a)
	}
	if mine := objs(fx.must(200, "GET", "/v1/alarms?mine=true", analystTok, nil)["alarms"]); len(mine) != 1 {
		t.Fatalf("mine: %v", mine)
	}
	fx.must(200, "POST", "/v1/alarms/"+id+"/acknowledge", analystTok, nil)
	fx.advance(10 * time.Minute)
	fx.tick()
	if len(fx.pager.sent()) != 2 {
		t.Fatal("an acknowledged alarm escalates no further")
	}
	a = fx.must(200, "GET", "/v1/alarms/"+id, viewerTok, nil)
	if objs(a["ladder"])[2]["state"] != "stopped" {
		t.Fatalf("ladder after acknowledgement: %v", a["ladder"])
	}
	if k := strings.Join(kinds(a), ","); k != "raised,routed,paging,paged,escalated,paged,acknowledged" {
		t.Fatalf("timeline: %s", k)
	}

	// A failed page is recorded; the ladder still climbs.
	fx.pager.fail = errNoContact
	b := fx.must(201, "POST", "/v1/alarms", analystTok, map[string]any{"title": "Second", "severity": "high"})["id"].(string)
	fx.tick()
	if st := objs(fx.must(200, "GET", "/v1/alarms/"+b, viewerTok, nil)["steps"])[0]; st["status"] != "no_contact" {
		t.Fatalf("no contact: %v", st)
	}
	fx.pager.fail = errors.New("broadcast: 503")
	fx.advance(2*time.Minute + time.Second)
	fx.tick()
	if st := objs(fx.must(200, "GET", "/v1/alarms/"+b, viewerTok, nil)["steps"])[1]; st["status"] != "failed" {
		t.Fatalf("failed: %v", st)
	}
}

func TestRulesThatDoNotNotifyRouteWithoutPaging(t *testing.T) {
	fx := newFixture(t)
	a := alarmOf(fx.must(200, "POST", "/v1/signals", feederTok, map[string]any{"source": "twin", "key": "pr-1", "state": "raise", "severity": "low",
		"title": "Forecast battery: ST04", "subject": map[string]any{"kind": "station", "id": "ST04"}}))
	if a["rule_id"] != "ru-forecasts" || a["notify"] != false {
		t.Fatalf("routed by the forecasts rule: %v", a)
	}
	fx.tick()
	if len(fx.pager.sent()) != 0 {
		t.Fatal("no page")
	}
}

func TestRota(t *testing.T) {
	fx := newFixture(t)
	tm := fx.must(200, "GET", "/v1/teams/tm-duty", viewerTok, nil)
	d := tm["on_duty"].(map[string]any)
	if d["primary"] != admin || d["secondary"] != analyst || d["head"] != admin || d["shift_end"] != "2026-11-20T12:00:00Z" {
		t.Fatalf("on duty: %v", d)
	}
	if n := tm["next_handover"].(map[string]any); n["at"] != "2026-11-20T12:00:00Z" || n["to"] != analyst {
		t.Fatalf("next handover: %v", n)
	}
	fx.refused(400, "is not a member", "POST", "/v1/overrides", analystTok, map[string]any{"team_id": "tm-duty", "email": viewer, "start": "2026-11-20T09:00:00Z", "end": "2026-11-20T11:00:00Z"})
	fx.refused(400, "is already on duty", "POST", "/v1/overrides", analystTok, map[string]any{"team_id": "tm-duty", "email": admin, "start": "2026-11-20T09:00:00Z", "end": "2026-11-20T11:00:00Z"})
	fx.refused(400, "must end in the future", "POST", "/v1/overrides", analystTok, map[string]any{"team_id": "tm-duty", "email": intern, "start": "2026-11-19T09:00:00Z", "end": "2026-11-19T11:00:00Z"})
	ov := fx.must(201, "POST", "/v1/overrides", analystTok, map[string]any{"team_id": "tm-duty", "email": intern, "start": "2026-11-20T09:00:00Z", "end": "2026-11-20T11:00:00Z", "reason": "doctor"})
	if ov["replaces"] != admin || ov["kind"] != "override" {
		t.Fatalf("override: %v", ov)
	}
	fx.advance(time.Hour)
	if d := fx.must(200, "GET", "/v1/teams/tm-duty", viewerTok, nil)["on_duty"].(map[string]any); d["primary"] != intern || d["until"] != "2026-11-20T11:00:00Z" {
		t.Fatalf("the override is on duty: %v", d)
	}
	r := fx.must(200, "GET", "/v1/rota?team=tm-duty&from=2026-11-20T00:00:00Z&to=2026-11-21T00:00:00Z", viewerTok, nil)
	segs := objs(objs(r["teams"])[0]["segments"])
	var got []string
	for _, s := range segs {
		got = append(got, s["start"].(string)[11:16]+" "+s["email"].(string)+" "+s["kind"].(string))
	}
	want := "00:00 " + admin + " rotation|09:00 " + intern + " override|11:00 " + admin + " rotation|12:00 " + analyst + " rotation"
	if strings.Join(got, "|") != want {
		t.Fatalf("segments:\n%s\nwant\n%s", strings.Join(got, "|"), want)
	}

	// Swapping shift 1 (the analyst's) with shift 2 (the intern's).
	fx.refused(400, "both shifts are", "POST", "/v1/swaps", analystTok, map[string]any{"team_id": "tm-duty", "shift_a": 1, "shift_b": 5})
	fx.refused(400, "over cannot be swapped", "POST", "/v1/swaps", analystTok, map[string]any{"team_id": "tm-duty", "shift_a": -1, "shift_b": 2})
	sw := objs(fx.must(201, "POST", "/v1/swaps", analystTok, map[string]any{"team_id": "tm-duty", "shift_a": 1, "shift_b": 2, "reason": "exam"})["overrides"])
	if sw[0]["email"] != intern || sw[1]["email"] != analyst || sw[0]["swap_id"] != sw[1]["swap_id"] {
		t.Fatalf("swap: %v", sw)
	}
	if n := fx.must(200, "GET", "/v1/teams/tm-duty", viewerTok, nil)["next_handover"].(map[string]any); n["to"] != admin || n["at"] != "2026-11-20T11:00:00Z" {
		t.Fatalf("handover back to the rotation: %v", n)
	}
	fx.must(204, "DELETE", "/v1/overrides/"+sw[0]["id"].(string), analystTok, nil)
	if n := len(objs(fx.must(200, "GET", "/v1/overrides?team=tm-duty", viewerTok, nil)["overrides"])); n != 1 {
		t.Fatalf("deleting one side of a swap deletes both: %d left", n)
	}

	fx.refused(400, "during or after its shift", "PUT", "/v1/handovers/tm-duty/3", analystTok, map[string]any{"note": "x"})
	h := fx.must(200, "PUT", "/v1/handovers/tm-duty/0", analystTok, map[string]any{"note": "ST02 still silent; field team booked for tomorrow."})
	if h["email"] != admin || h["by"] != analyst || h["end"] != "2026-11-20T12:00:00Z" {
		t.Fatalf("handover: %v", h)
	}
	if hs := objs(fx.must(200, "GET", "/v1/handovers?team=tm-duty", viewerTok, nil)["handovers"]); len(hs) != 1 {
		t.Fatalf("handovers: %v", hs)
	}
}

func TestTeamsAndRules(t *testing.T) {
	fx := newFixture(t)
	team := map[string]any{"display_name": "Field technicians", "members": []any{map[string]any{"email": "a@example.org", "display_name": "A"}, map[string]any{"email": "b@example.org", "display_name": "B"}},
		"head": "a@example.org", "rotation": map[string]any{"anchor": "2026-11-01T00:00:00Z", "shift_hours": 24, "order": []string{"a@example.org", "b@example.org"}},
		"escalation": []any{map[string]any{"after_minutes": 0, "target": "primary"}, map[string]any{"after_minutes": 10, "target": "head"}}}
	bad := func(field string, v any, msg string) {
		b := map[string]any{}
		for k, x := range team {
			b[k] = x
		}
		b[field] = v
		fx.refused(400, msg, "POST", "/v1/teams", reviewerTok, b)
	}
	bad("head", "z@example.org", "the duty head must be a member")
	bad("rotation", map[string]any{"anchor": "2026-11-01T00:00:00Z", "shift_hours": 5, "order": []string{"a@example.org"}}, "shift_hours must be one of")
	bad("rotation", map[string]any{"anchor": "2026-11-01T00:00:00Z", "shift_hours": 24, "order": []string{"z@example.org"}}, "z@example.org is not a member")
	bad("escalation", []any{map[string]any{"after_minutes": 5, "target": "primary"}, map[string]any{"after_minutes": 5, "target": "head"}}, "later than the one before")
	bad("escalation", []any{map[string]any{"after_minutes": 0, "target": "boss"}}, "target must be one of")
	bad("channels", []string{"whatsapp"}, "channels must be among")
	tm := fx.must(201, "POST", "/v1/teams", reviewerTok, team)
	id := tm["id"].(string)
	fx.refused(409, "already exists", "POST", "/v1/teams", reviewerTok, team)
	rule := map[string]any{"display_name": "Gateways", "order": 5, "sources": []string{"health"}, "subject_kinds": []string{"gateway"}, "min_severity": "high", "team_id": id}
	fx.refused(400, "team tm-x does not exist", "POST", "/v1/rules", reviewerTok, map[string]any{"display_name": "x", "order": 1, "min_severity": "low", "team_id": "tm-x"})
	fx.refused(400, "unknown source", "POST", "/v1/rules", reviewerTok, map[string]any{"display_name": "x", "order": 1, "min_severity": "low", "team_id": id, "sources": []string{"rss"}})
	r := fx.must(201, "POST", "/v1/rules", reviewerTok, rule)
	gw := alarmOf(fx.must(200, "POST", "/v1/signals", feederTok, map[string]any{"source": "health", "key": "gw", "state": "raise", "severity": "high", "title": "gateway gw-1",
		"subject": map[string]any{"kind": "gateway", "id": "gw-1"}}))
	if gw["team_id"] != id || gw["assignee"] != "b@example.org" {
		t.Fatalf("routed by the new rule (order 5, before the platform rule): %v", gw)
	}
	fx.refused(409, "routes alarms to this team", "DELETE", "/v1/teams/"+id, reviewerTok, nil)
	rule["enabled"] = false
	if u := fx.must(200, "PUT", "/v1/rules/"+r["id"].(string), reviewerTok, rule); u["enabled"] != false {
		t.Fatalf("disabled: %v", u)
	}
	fx.must(204, "DELETE", "/v1/rules/"+r["id"].(string), reviewerTok, nil)
	fx.must(204, "DELETE", "/v1/teams/"+id, reviewerTok, nil)
	if n := len(objs(fx.must(200, "GET", "/v1/rules", viewerTok, nil)["rules"])); n != 5 {
		t.Fatalf("rules: %d", n)
	}
}

func TestSummaryAndAnalytics(t *testing.T) {
	fx := newFixture(t)
	for i := 0; i < 4; i++ {
		fx.must(200, "POST", "/v1/signals", feederTok, signal("chatty", "medium"))
		fx.advance(time.Minute)
		fx.must(200, "POST", "/v1/signals", feederTok, clearSignal("chatty"))
		fx.advance(time.Minute)
	}
	fx.must(200, "POST", "/v1/signals", feederTok, signal("standing", "high"))
	fx.must(201, "POST", "/v1/alarms", analystTok, map[string]any{"title": "x", "severity": "low"})
	fx.advance(25 * time.Hour)
	fx.must(200, "POST", "/v1/signals", feederTok, signal("standing", "high"))
	s := fx.must(200, "GET", "/v1/summary", adminTok, nil)
	if s["active"].(map[string]any)["high"] != float64(1) || s["standing"] != float64(2) || s["unacknowledged"] != float64(2) || len(objs(s["duty"])) != 2 {
		t.Fatalf("summary: %v", s)
	}
	an := fx.must(200, "GET", "/v1/analytics?days=2", viewerTok, nil)
	ch := objs(an["chattering"])
	if an["total"] != float64(6) || len(ch) != 1 || ch[0]["raises"] != float64(4) || ch[0]["flaps"] != float64(3) || len(objs(an["standing"])) != 2 || len(an["hours"].([]any)) != 48 {
		t.Fatalf("analytics: total %v chattering %v standing %v", an["total"], ch, an["standing"])
	}
	fx.refused(400, "days must be from 1 to 30", "GET", "/v1/analytics?days=90", viewerTok, nil)
}

func TestCollectorsRaiseAndClear(t *testing.T) {
	fx := newFixture(t)
	open := []Signal{{Source: "lahar", Key: "lahar:gamma", Severity: "critical", Title: "Lahar flow: gamma", Subject: Subject{Kind: "river", ID: "gamma"}}}
	col := Collector{Source: "lahar", Fetch: func(context.Context) ([]Signal, error) { return open, nil }}
	if err := fx.svc.Collect(context.Background(), col); err != nil {
		t.Fatal(err)
	}
	list := objs(fx.must(200, "GET", "/v1/alarms?source=lahar", viewerTok, nil)["alarms"])
	if len(list) != 1 || list[0]["team_id"] != "tm-duty" || list[0]["severity"] != "critical" {
		t.Fatalf("lahar alarm: %v", list)
	}
	failing := Collector{Source: "lahar", Fetch: func(context.Context) ([]Signal, error) { return nil, errors.New("lahar: 503") }}
	if err := fx.svc.Collect(context.Background(), failing); err == nil {
		t.Fatal("the failure is reported")
	}
	if n := len(objs(fx.must(200, "GET", "/v1/alarms?source=lahar", viewerTok, nil)["alarms"])); n != 1 {
		t.Fatal("a failed poll clears nothing")
	}
	src := objs(fx.must(200, "GET", "/v1/sources", viewerTok, nil)["sources"])
	if len(src) != 1 || src[0]["last_error"] != "lahar: 503" || src[0]["last_ok"] == nil {
		t.Fatalf("source status: %v", src)
	}
	open = nil
	if err := fx.svc.Collect(context.Background(), col); err != nil {
		t.Fatal(err)
	}
	if n := len(objs(fx.must(200, "GET", "/v1/alarms?source=lahar", viewerTok, nil)["alarms"])); n != 0 {
		t.Fatal("the river back to normal clears the alarm")
	}
	if err := fx.svc.EventTransition(context.Background(), "firing", EventAlert{ID: "a1", Volcano: "volcano1", DisplayName: "VT swarm", Severity: "warning", Measure: "count", WindowS: 3600, Threshold: 20, Value: 31}); err != nil {
		t.Fatal(err)
	}
	ev := objs(fx.must(200, "GET", "/v1/alarms?source=events", viewerTok, nil)["alarms"])
	if len(ev) != 1 || ev[0]["severity"] != "high" || ev[0]["detail"] != "count is 31 against a threshold of 20 over 60 min" {
		t.Fatalf("events alarm: %v", ev)
	}
	_ = fx.svc.EventTransition(context.Background(), "resolved", EventAlert{ID: "a1"})
	if n := len(objs(fx.must(200, "GET", "/v1/alarms?source=events", viewerTok, nil)["alarms"])); n != 0 {
		t.Fatal("resolved in the events service: cleared")
	}
}
