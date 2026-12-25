package obslog

import (
	"context"
	"errors"
	"testing"
	"time"
)

// refusedByStore tells whether storage itself refuses a change, whatever the handlers do.
func refusedByStore(s Store, fn func(t tx)) (refused bool) {
	defer func() {
		if v := recover(); v != nil {
			se, ok := v.(storeError)
			refused = ok && errors.Is(se, errFrozen)
		}
	}()
	err := s.Write(context.Background(), func(t tx) error { fn(t); return nil })
	return errors.Is(err, errFrozen)
}

func TestPeriods(t *testing.T) {
	loc, _ := time.LoadLocation("Asia/Jakarta")
	cases := []struct {
		kind, date string
		slot       int
		start, end string
		bins       int
	}{
		{"six_hourly", "2026-12-05", 2, "2026-12-05T05:00:00Z", "2026-12-05T11:00:00Z", 6},
		{"daily", "2026-12-05", 0, "2026-12-04T17:00:00Z", "2026-12-05T17:00:00Z", 24},
		{"weekly", "2026-12-01", 0, "2026-11-30T17:00:00Z", "2026-12-07T17:00:00Z", 7},
		{"monthly", "2026-02-14", 0, "2026-01-31T17:00:00Z", "2026-02-28T17:00:00Z", 28},
	}
	for _, c := range cases {
		p, err := reportPeriod(c.kind, c.date, c.slot, loc)
		if err != nil {
			t.Fatal(err)
		}
		if p.start.UTC().Format(time.RFC3339) != c.start || p.end.UTC().Format(time.RFC3339) != c.end || len(p.bins(loc)) != c.bins {
			t.Errorf("%s %s: %s–%s, %d bins", c.kind, c.date, p.start.UTC(), p.end.UTC(), len(p.bins(loc)))
		}
	}
	if _, err := reportPeriod("six_hourly", "2026-12-05", 4, loc); err == nil {
		t.Error("slot 4 accepted")
	}
	if _, err := reportPeriod("daily", "05/12/2026", 0, loc); err == nil {
		t.Error("a date in another form accepted")
	}
}

func TestShiftAt(t *testing.T) {
	loc, _ := time.LoadLocation("Asia/Jakarta")
	p := &Post{ID: "p1", Volcano: "v"}
	at := time.Date(2026, 12, 5, 9, 0, 0, 0, time.UTC) // 16:00 local
	sh := shiftAt(p, at, loc, &Settings{ShiftHours: 6})
	if sh.ID != "sh-p1-20261205-1200" || sh.Start.Format(time.RFC3339) != "2026-12-05T05:00:00Z" || sh.End.Sub(sh.Start) != 6*time.Hour {
		t.Errorf("6-hour shift: %+v", sh)
	}
	sh = shiftAt(p, time.Date(2026, 12, 4, 22, 0, 0, 0, time.UTC), loc, &Settings{ShiftHours: 8, ShiftStartHour: 7}) // 05:00 local
	if sh.ID != "sh-p1-20261204-2300" {
		t.Errorf("a shift that started the evening before: %s", sh.ID)
	}
}

func TestLogFlow(t *testing.T) {
	fx := newFixture(t)
	post := fx.post()
	at := fx.clock.Add(-30 * time.Minute)

	fx.must(403, "POST", "/v1/entries", viewerTok, entryBody(post, at, nil))
	fx.refused(422, "future", "POST", "/v1/entries", observerTok, entryBody(post, fx.clock.Add(time.Hour), nil))
	fx.refused(422, "plume.colour", "POST", "/v1/entries", observerTok, entryBody(post, at, func(b map[string]any) {
		b["plume"] = map[string]any{"observed": true}
	}))
	fx.refused(422, "direction", "POST", "/v1/entries", observerTok, entryBody(post, at, func(b map[string]any) {
		b["activity"] = []any{map[string]any{"kind": "avalanche", "direction": "up"}}
	}))
	e := fx.must(201, "POST", "/v1/entries", observerTok, entryBody(post, at, nil))
	shift := "sh-" + post + "-20261205-1200"
	if e["shift_id"] != shift || e["name"] != "//obslog.openkaldera.org/entries/"+e["id"].(string) {
		t.Fatalf("entry: %v", e)
	}
	id := e["id"].(string)
	clear := fx.must(201, "POST", "/v1/entries", analystTok, entryBody(post, at.Add(10*time.Minute), func(b map[string]any) {
		b["summit"], b["plume"], b["activity"] = "covered", map[string]any{"observed": false, "colour": "grey"}, []any{}
	}))
	if p := clear["plume"].(map[string]any); p["colour"] != "" {
		t.Errorf("a plume not observed keeps no colour: %v", p)
	}

	posts := fx.must(200, "GET", "/v1/posts", viewerTok, nil)["posts"].([]any)
	cur := posts[0].(map[string]any)["current_shift"].(map[string]any)
	if cur["id"] != shift || cur["entry_count"].(float64) != 2 || len(cur["observers"].([]any)) != 2 {
		t.Errorf("current shift: %v", cur)
	}
	fx.must(200, "PUT", "/v1/entries/"+id, observerTok, map[string]any{"notes": "Thin plume, drifting west."})

	earlier := fx.must(201, "POST", "/v1/entries", observerTok, entryBody(post, fx.clock.Add(-5*time.Hour), nil))
	if earlier["shift_id"] != "sh-"+post+"-20261205-0600" {
		t.Errorf("an entry five hours ago is in the morning shift: %v", earlier["shift_id"])
	}
	moved := fx.must(200, "PUT", "/v1/entries/"+earlier["id"].(string), observerTok, map[string]any{"observed_at": at.Add(-time.Minute).Format(time.RFC3339)})
	if moved["shift_id"] != shift {
		t.Errorf("a new time moves the entry: %v", moved["shift_id"])
	}
	fx.must(404, "GET", "/v1/shifts/sh-"+post+"-20261205-0600", viewerTok, nil)

	fx.must(403, "POST", "/v1/shifts/"+shift+"/sign", viewerTok, nil)
	signed := fx.must(200, "POST", "/v1/shifts/"+shift+"/sign", observerTok, map[string]any{"comment": "Handover to the next shift."})
	if signed["status"] != "signed" || signed["signed_by"] != observer || len(signed["entries"].([]any)) != 3 {
		t.Fatalf("signed shift: %v", signed)
	}
	if !signed["entries"].([]any)[0].(map[string]any)["signed"].(bool) {
		t.Error("the entries are frozen with the shift")
	}
	fx.refused(409, "signed", "PUT", "/v1/entries/"+id, observerTok, map[string]any{"notes": "late"})
	fx.refused(409, "signed", "DELETE", "/v1/entries/"+id, observerTok, nil)
	fx.refused(409, "signed", "POST", "/v1/entries", observerTok, entryBody(post, at.Add(5*time.Minute), nil))
	fx.refused(409, "signed", "POST", "/v1/shifts/"+shift+"/sign", observerTok, nil)
	if !refusedByStore(fx.svc.Store, func(t tx) { t.del(kEntries, id) }) {
		t.Error("storage lets an entry of a signed shift go")
	}

	list := fx.must(200, "GET", "/v1/entries?post="+post+"&from="+at.Add(-time.Hour).Format(time.RFC3339), viewerTok, nil)["entries"].([]any)
	if len(list) != 3 {
		t.Errorf("entries in the last hour: %d", len(list))
	}
	shifts := fx.must(200, "GET", "/v1/shifts?status=signed", viewerTok, nil)["shifts"].([]any)
	if len(shifts) != 1 {
		t.Errorf("signed shifts: %v", shifts)
	}

	fx.refused(409, "inactive", "DELETE", "/v1/posts/"+post, adminTok, nil)
	fx.must(200, "PUT", "/v1/posts/"+post, adminTok, map[string]any{"active": false})
	fx.refused(409, "inactive", "POST", "/v1/entries", observerTok, entryBody(post, fx.clock.Add(-7*time.Hour), nil))
	fx.must(403, "PUT", "/v1/posts/"+post, analystTok, map[string]any{"active": true})
	fx.refused(409, "volcano", "PUT", "/v1/posts/"+post, adminTok, map[string]any{"volcano": "elsewhere"})
}

func TestReportFlow(t *testing.T) {
	fx := newFixture(t)
	fx.src.levelAt = time.Date(2026, 12, 4, 5, 0, 0, 0, time.UTC)
	post := fx.post()
	fx.must(201, "POST", "/v1/entries", observerTok, entryBody(post, time.Date(2026, 12, 4, 3, 0, 0, 0, time.UTC), nil))

	body := map[string]any{"volcano": "testvolcano", "kind": "daily", "period_start": "2026-12-04"}
	fx.must(403, "POST", "/v1/reports", observerTok, body)
	fx.refused(422, "not started", "POST", "/v1/reports", analystTok, map[string]any{"volcano": "testvolcano", "kind": "daily", "period_start": "2026-12-06"})
	r := fx.must(201, "POST", "/v1/reports", analystTok, body)
	id := r["id"].(string)
	if r["period_start"] != "2026-12-03T17:00:00Z" || r["timezone"] != "Asia/Jakarta" || r["volcano_name"] != "Test Volcano" || r["version"].(float64) != 1 {
		t.Fatalf("report: %v", r)
	}
	d := r["data"].(map[string]any)
	section := func(k string) map[string]any { return d[k].(map[string]any) }
	if s := section("seismicity"); s["status"] != "ok" || s["events"].(float64) != 72 || s["totals"].(map[string]any)["MP"].(float64) != 48 {
		t.Errorf("seismicity: %v", s)
	}
	if s := section("rsam"); s["status"] != "ok" || s["stations"].([]any)[0].(map[string]any)["sid"] != "FDSN:XX_ST01_RS_U_X_Z" {
		t.Errorf("rsam: %v", s)
	}
	if s := section("deformation"); s["window_from"] != "2026-11-04T17:00:00Z" || s["baselines"].([]any)[0].(map[string]any)["id"] != "A-C" {
		t.Errorf("deformation over 30 days, largest change first: %v", s)
	}
	if s := section("lahar"); len(s["rain"].([]any)) != 1 || s["rain"].([]any)[0].(map[string]any)["total_mm"].(float64) != 7.5 {
		t.Errorf("lahar rain of the volcano's rivers: %v", s)
	}
	if s := section("aviation"); s["status"] != "forbidden" {
		t.Errorf("aviation: %v", s)
	}
	if s := section("level"); s["at_end"] != "siaga" || s["at_start"] != nil || len(s["changes"].([]any)) != 1 {
		t.Errorf("level: %v", s)
	}
	if s := section("observations"); s["entries"].(float64) != 1 || s["max_runout_m"].(float64) != 1200 {
		t.Errorf("observations: %v", s)
	}

	dup := fx.must(409, "POST", "/v1/reports", analystTok, body)
	if dup["existing_id"] != id {
		t.Errorf("duplicate: %v", dup)
	}
	fx.refused(422, "narrative", "POST", "/v1/reports/"+id+"/submit", analystTok, nil)
	fx.must(200, "PUT", "/v1/reports/"+id, analystTok, map[string]any{"narrative": "Quiet day.", "recommendations": "Keep the level."})
	fx.must(200, "POST", "/v1/reports/"+id+"/submit", analystTok, nil)
	fx.refused(409, "draft", "PUT", "/v1/reports/"+id, analystTok, map[string]any{"narrative": "changed"})
	fx.must(403, "POST", "/v1/reports/"+id+"/sign", analystTok, nil)
	fx.refused(422, "why", "POST", "/v1/reports/"+id+"/return", reviewerTok, nil)
	back := fx.must(200, "POST", "/v1/reports/"+id+"/return", reviewerTok, map[string]any{"comment": "Add the rain."})
	if back["status"] != "draft" || back["return_comment"] != "Add the rain." {
		t.Errorf("returned: %v", back)
	}
	fx.must(200, "POST", "/v1/reports/"+id+"/refresh", analystTok, nil)
	fx.must(200, "POST", "/v1/reports/"+id+"/submit", analystTok, nil)
	signed := fx.must(200, "POST", "/v1/reports/"+id+"/sign", reviewerTok, map[string]any{"comment": "Checked."})
	if signed["status"] != "signed" || signed["signed_by"] != reviewer {
		t.Fatalf("signed: %v", signed)
	}
	actions := []string{}
	for _, h := range signed["history"].([]any) {
		actions = append(actions, h.(map[string]any)["action"].(string))
	}
	if len(actions) != 6 || actions[0] != "created" || actions[5] != "signed" {
		t.Errorf("history: %v", actions)
	}
	fx.refused(409, "draft", "PUT", "/v1/reports/"+id, analystTok, map[string]any{"narrative": "changed"})
	fx.refused(409, "draft", "DELETE", "/v1/reports/"+id, analystTok, nil)
	fx.refused(409, "draft", "POST", "/v1/reports/"+id+"/refresh", analystTok, nil)
	if !refusedByStore(fx.svc.Store, func(t tx) {
		r, _ := getReport(t, id)
		r.Narrative = "rewritten"
		t.put(kReports, id, r)
	}) {
		t.Error("storage lets a signed report change")
	}
	if !refusedByStore(fx.svc.Store, func(t tx) { t.del(kReports, id) }) {
		t.Error("storage lets a signed report go")
	}

	fx.refused(422, "note", "POST", "/v1/reports/"+id+"/correct", analystTok, map[string]any{})
	c := fx.must(201, "POST", "/v1/reports/"+id+"/correct", analystTok, map[string]any{"note": "The rain total was missing."})
	cid := c["id"].(string)
	if c["version"].(float64) != 2 || c["corrects"] != id || c["narrative"] != "Quiet day." || c["status"] != "draft" {
		t.Errorf("correction: %v", c)
	}
	if again := fx.must(409, "POST", "/v1/reports/"+id+"/correct", analystTok, map[string]any{"note": "again"}); again["existing_id"] != cid {
		t.Errorf("second correction: %v", again)
	}
	if orig := fx.must(200, "GET", "/v1/reports/"+id, viewerTok, nil); orig["corrected_by"] != cid {
		t.Errorf("corrected_by: %v", orig["corrected_by"])
	}
	list := fx.must(200, "GET", "/v1/reports?volcano=testvolcano", viewerTok, nil)
	if list["total"].(float64) != 2 || list["reports"].([]any)[0].(map[string]any)["data"] != nil {
		t.Errorf("list: %v", list)
	}
	if signedOnly := fx.must(200, "GET", "/v1/reports?status=signed", viewerTok, nil); signedOnly["total"].(float64) != 1 {
		t.Errorf("signed list: %v", signedOnly)
	}
	fx.must(204, "DELETE", "/v1/reports/"+cid, analystTok, nil)
}

func TestTwoPersonRule(t *testing.T) {
	fx := newFixture(t)
	id := fx.must(201, "POST", "/v1/reports", reviewerTok, map[string]any{"volcano": "testvolcano", "kind": "six_hourly", "period_start": "2026-12-05", "slot": 1.0})["id"].(string)
	fx.must(200, "PUT", "/v1/reports/"+id, reviewerTok, map[string]any{"narrative": "Morning watch."})
	fx.must(200, "POST", "/v1/reports/"+id+"/submit", reviewerTok, nil)
	fx.refused(403, "two-person", "POST", "/v1/reports/"+id+"/sign", reviewerTok, nil)
	fx.must(200, "POST", "/v1/reports/"+id+"/sign", adminTok, nil)

	today := fx.must(201, "POST", "/v1/reports", analystTok, map[string]any{"volcano": "testvolcano", "kind": "daily", "period_start": "2026-12-05"})["id"].(string)
	fx.must(200, "PUT", "/v1/reports/"+today, analystTok, map[string]any{"narrative": "So far quiet."})
	fx.must(200, "POST", "/v1/reports/"+today+"/submit", analystTok, nil)
	fx.refused(409, "not ended", "POST", "/v1/reports/"+today+"/sign", reviewerTok, nil)
}

func TestPublish(t *testing.T) {
	fx := newFixture(t)
	id := fx.must(201, "POST", "/v1/reports", analystTok, map[string]any{"volcano": "testvolcano", "kind": "weekly", "period_start": "2026-11-27"})["id"].(string)
	fx.refused(409, "signed", "POST", "/v1/reports/"+id+"/publish", reviewerTok, nil)
	fx.must(200, "PUT", "/v1/reports/"+id, analystTok, map[string]any{"narrative": "A week of moderate activity."})
	fx.must(200, "POST", "/v1/reports/"+id+"/submit", analystTok, nil)
	fx.must(200, "POST", "/v1/reports/"+id+"/sign", reviewerTok, nil)
	fx.refused(409, "groups", "POST", "/v1/reports/"+id+"/publish", reviewerTok, nil)
	fx.must(403, "PUT", "/v1/settings", analystTok, map[string]any{"broadcast_groups": []any{"g1"}})
	fx.refused(422, "shift_hours", "PUT", "/v1/settings", adminTok, map[string]any{"shift_hours": 5})
	fx.must(200, "PUT", "/v1/settings", adminTok, map[string]any{"broadcast_groups": []any{"g1", "g1", "g2"}, "broadcast_priority": "advisory"})
	fx.must(403, "POST", "/v1/reports/"+id+"/publish", analystTok, nil)

	fx.bc.approval = true
	fx.bc.refuseAppr = true
	r := fx.must(200, "POST", "/v1/reports/"+id+"/publish", reviewerTok, nil)
	p := r["publication"].(map[string]any)
	if p["status"] != "awaiting_approval" || !p["retryable"].(bool) || len(p["groups"].([]any)) != 2 {
		t.Fatalf("publication awaiting approval: %v", p)
	}
	in := fx.bc.created[0]
	if in["priority"] != "advisory" || in["audience"].(map[string]any)["groups"].([]string)[1] != "g2" || len(in["content"].([]map[string]any)) != 2 {
		t.Errorf("broadcast input: %v", in)
	}
	fx.refused(409, "published", "POST", "/v1/reports/"+id+"/publish", reviewerTok, nil)
	fx.bc.refuseAppr = false
	r = fx.must(200, "POST", "/v1/reports/"+id+"/deliveries/retry", reviewerTok, nil)
	if p := r["publication"].(map[string]any); p["status"] != "sent" || p["retryable"].(bool) || fx.bc.approvedBy["bc-1"] != reviewerTok {
		t.Fatalf("published with the publisher's approval: %v %v", p, fx.bc.approvedBy)
	}
	fx.refused(409, "nothing to retry", "POST", "/v1/reports/"+id+"/deliveries/retry", reviewerTok, nil)
	dl := fx.must(200, "GET", "/v1/reports/"+id+"/deliveries", viewerTok, nil)
	if tot := dl["publication"].(map[string]any)["totals"].(map[string]any); tot["delivered"].(float64) != 1 || tot["pending"].(float64) != 1 {
		t.Errorf("totals: %v", tot)
	}
}

func TestSourcesDown(t *testing.T) {
	fx := newFixture(t)
	fx.src.down = true
	r := fx.must(201, "POST", "/v1/reports", analystTok, map[string]any{"volcano": "testvolcano", "kind": "monthly", "period_start": "2026-11-10"})
	d := r["data"].(map[string]any)
	if len(d["bins"].([]any)) != 30 {
		t.Errorf("November has 30 day bins: %d", len(d["bins"].([]any)))
	}
	for _, k := range []string{"seismicity", "rsam", "deformation", "lahar", "level"} {
		if s := d[k].(map[string]any); s["status"] != "unavailable" {
			t.Errorf("%s: %v", k, s)
		}
	}
	if s := d["observations"].(map[string]any); s["status"] != "ok" {
		t.Errorf("observations come from the log: %v", s)
	}
	fx.svc.Sources = nil
	r = fx.must(201, "POST", "/v1/reports", analystTok, map[string]any{"volcano": "testvolcano", "kind": "daily", "period_start": "2026-12-01"})
	if s := r["data"].(map[string]any)["seismicity"].(map[string]any); s["status"] != "not_configured" {
		t.Errorf("no sources: %v", s)
	}
}
