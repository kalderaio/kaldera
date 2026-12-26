package alarms

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

type trackedPager struct {
	*fakePager
	receipt Receipt
}

func (p *trackedPager) Receipt(context.Context, string) (Receipt, error) { return p.receipt, nil }

func (fx *fixture) drill() map[string]any {
	fx.t.Helper()
	return objs(fx.must(200, "GET", "/v1/drills", viewerTok, nil)["drills"])[0]
}

func stepOf(d map[string]any, name string) map[string]any {
	return byKey(objs(d["steps"]), "step", name)
}

func (fx *fixture) start(source string) map[string]any {
	fx.t.Helper()
	return fx.must(201, "POST", "/v1/drills", reviewerTok, map[string]any{"source": source, "severity": "critical", "limit_minutes": 10})
}

func (fx *fixture) alarmsNow(query string) []map[string]any {
	fx.t.Helper()
	return objs(fx.must(200, "GET", "/v1/alarms"+query, viewerTok, nil)["alarms"])
}

func TestDrillPassesWhenThePersonOnDutyAcknowledges(t *testing.T) {
	fx := newFixture(t)
	fx.svc.Pager = &trackedPager{fx.pager, Receipt{Status: "delivered", Detail: "email"}}
	fx.svc.recordSource(context.Background(), "events", "kafka", fx.clock.Add(-time.Minute), nil)
	before := fx.must(200, "GET", "/v1/analytics", viewerTok, nil)["total"]

	d := fx.start("events")
	fx.refused(409, "already running", "POST", "/v1/drills", reviewerTok, map[string]any{"source": "events", "severity": "low"})
	fx.tick()
	pages := fx.pager.sent()
	if len(pages) != 1 || pages[0].Title != "[DRILL] CRITICAL test alarm" || !strings.Contains(pages[0].Text, "This is a drill") {
		t.Fatalf("%+v", pages)
	}
	if d := fx.drill(); d["result"] != "running" || stepOf(d, "message")["detail"] != "delivered: email" || stepOf(d, "acknowledge")["status"] != "waiting" {
		t.Fatalf("%+v", d)
	}
	if n := len(fx.alarmsNow("")); n != 0 {
		t.Errorf("a drill is among the real alarms: %d", n)
	}
	if n := len(fx.alarmsNow("?drills=true")); n != 1 {
		t.Errorf("listed with drills: %d", n)
	}
	sum := fx.must(200, "GET", "/v1/summary", viewerTok, nil)
	if sum["unacknowledged"] != 0.0 || sum["raised_24h"] != 0.0 {
		t.Errorf("the board counts a drill: %v", sum)
	}

	fx.advance(90 * time.Second)
	path := "/v1/alarms/" + d["id"].(string)
	fx.refused(409, "cannot be shelved", "POST", path+"/shelve", operatorTok, map[string]any{"minutes": 30, "reason": "x"})
	fx.must(200, "POST", path+"/acknowledge", operatorTok, nil)
	got := fx.drill()
	ack := stepOf(got, "acknowledge")
	if got["result"] != "passed" || ack["seconds"] != 90.0 || ack["who"] != operator || stepOf(got, "source")["status"] != "ok" || stepOf(got, "rule")["detail"] != "Hazards to the duty seismologist" {
		t.Fatalf("%+v", got)
	}
	fx.advance(time.Hour)
	fx.tick()
	if n := len(fx.pager.sent()); n != 1 {
		t.Errorf("paged again after the drill: %d", n)
	}
	if after := fx.must(200, "GET", "/v1/analytics", viewerTok, nil)["total"]; after != before {
		t.Errorf("the reports count a drill: %v, before %v", after, before)
	}
	if n := len(fx.alarmsNow("?state=all")); n != 0 {
		t.Errorf("alarms after a passed drill: %d", n)
	}
}

func TestDrillNobodyAcknowledgesWarns(t *testing.T) {
	fx := newFixture(t)
	fx.start("events")
	for range 11 {
		fx.tick()
		fx.advance(time.Minute)
	}
	fx.tick()
	d := fx.drill()
	if d["result"] != "failed" || d["failed_at"] != "acknowledge" || d["levels"] != 3.0 {
		t.Fatalf("%+v", d)
	}
	warned := fx.alarmsNow("")
	if len(warned) != 1 || warned[0]["source"] != "drill" || warned[0]["severity"] != "high" || warned[0]["drill"] != nil || warned[0]["team_name"] != "Platform operations (sample)" {
		t.Fatalf("%+v", warned)
	}
	inbox := objs(fx.must(200, "GET", "/v1/inbox?kind=message", reviewerTok, nil)["items"])
	if len(inbox) != 1 || !strings.Contains(inbox[0]["title"].(string), "nobody acknowledged") {
		t.Errorf("%+v", inbox)
	}

	// The next drill that passes clears the warning.
	id := fx.start("events")["id"].(string)
	fx.must(200, "POST", "/v1/alarms/"+id+"/acknowledge", operatorTok, nil)
	if n := len(fx.alarmsNow("")); n != 0 {
		t.Errorf("the warning is still open: %d", n)
	}
}

func TestDrillNamesTheStepItStoppedAt(t *testing.T) {
	t.Run("no rule notifies", func(t *testing.T) {
		fx := newFixture(t)
		fx.start("twin")
		d := fx.drill()
		if d["failed_at"] != "rule" || stepOf(d, "rule")["detail"] != "Station forecasts (no page)" || stepOf(d, "message")["status"] != "not_reached" {
			t.Fatalf("%+v", d)
		}
	})
	t.Run("no message gets out", func(t *testing.T) {
		fx := newFixture(t)
		fx.pager.fail = errors.New("broadcast is away")
		fx.start("events")
		for range 7 {
			fx.tick()
			fx.advance(time.Minute)
		}
		if d := fx.drill(); d["failed_at"] != "message" || !strings.Contains(stepOf(d, "message")["detail"].(string), "away") {
			t.Fatalf("%+v", d)
		}
	})
	t.Run("the provider refuses the message", func(t *testing.T) {
		fx := newFixture(t)
		fx.svc.Pager = &trackedPager{fx.pager, Receipt{Status: "failed", Detail: "email: bounced"}}
		fx.start("events")
		for range 7 {
			fx.tick()
			fx.advance(time.Minute)
		}
		if d := fx.drill(); d["failed_at"] != "message" || stepOf(d, "message")["detail"] != "email: bounced" {
			t.Fatalf("%+v", d)
		}
	})
	t.Run("the source is silent", func(t *testing.T) {
		fx := newFixture(t)
		fx.svc.recordSource(context.Background(), "events", "poll", fx.clock.Add(-time.Hour), nil)
		fx.start("events")
		if st := stepOf(fx.drill(), "source"); st["status"] != "warning" {
			t.Fatalf("%+v", st)
		}
	})
}

func TestDrillWaitsForARealEmergency(t *testing.T) {
	fx := newFixture(t)
	real := fx.must(201, "POST", "/v1/alarms", operatorTok, map[string]any{"title": "Explosion", "severity": "critical"})
	fx.refused(409, "critical alarm is open", "POST", "/v1/drills", reviewerTok, map[string]any{"source": "events", "severity": "critical"})

	// The fixture's clock is at Friday 20 November 2026, 08:03 UTC.
	plan := map[string]any{"source": "events", "severity": "critical", "every_weeks": 2, "weekday": 5, "time": "15:30", "timezone": "Asia/Jakarta"}
	fx.must(403, "PUT", "/v1/drills/schedule", operatorTok, plan)
	if got := fx.must(200, "PUT", "/v1/drills/schedule", reviewerTok, plan); got["next_at"] != "2026-11-20T08:30:00Z" {
		t.Fatalf("%+v", got)
	}
	fx.advance(time.Hour)
	fx.tick()
	if list := objs(fx.must(200, "GET", "/v1/drills", viewerTok, nil)["drills"]); len(list) != 0 {
		t.Fatalf("a drill started during an emergency: %+v", list)
	}
	fx.must(200, "POST", "/v1/alarms/"+real["id"].(string)+"/resolve", operatorTok, map[string]any{"note": "over"})
	fx.tick()
	if d := fx.drill(); d["started_by"] != "schedule" || d["result"] != "running" {
		t.Fatalf("%+v", d)
	}
	sched := fx.must(200, "GET", "/v1/drills", viewerTok, nil)["schedule"].(map[string]any)
	if sched["next_at"] != "2026-12-04T08:30:00Z" || sched["skipped_at"] != nil {
		t.Errorf("%+v", sched)
	}
	fx.must(200, "POST", "/v1/drills/"+fx.drill()["id"].(string)+"/stop", reviewerTok, nil)
	if d := fx.drill(); d["result"] != "stopped" {
		t.Errorf("%+v", d)
	}

	fx.must(201, "POST", "/v1/alarms", operatorTok, map[string]any{"title": "Explosion", "severity": "critical"})
	fx.advance(14*24*time.Hour + drillWait)
	fx.tick()
	sched = fx.must(200, "GET", "/v1/drills", viewerTok, nil)["schedule"].(map[string]any)
	if sched["skipped_at"] != "2026-12-04T08:30:00Z" || sched["next_at"] != "2026-12-18T08:30:00Z" {
		t.Errorf("%+v", sched)
	}
	fx.refused(400, "IANA", "PUT", "/v1/drills/schedule", reviewerTok, map[string]any{"source": "events", "severity": "critical", "every_weeks": 1, "weekday": 1, "time": "10:00", "timezone": "Nowhere"})
}

func TestDrillIsNotClearedByItsSourceAndCannotBeSignalled(t *testing.T) {
	fx := newFixture(t)
	fx.start("events")
	if err := fx.svc.Collect(context.Background(), Collector{Source: "events", Fetch: func(context.Context) ([]Signal, error) { return nil, nil }}); err != nil {
		t.Fatal(err)
	}
	if d := fx.drill(); d["result"] != "running" || len(fx.alarmsNow("?drills=true")) != 1 {
		t.Fatalf("%+v", d)
	}
	fx.refused(400, "source drill", "POST", "/v1/signals", detectorTok, map[string]any{"source": "drill", "key": "k", "state": "raise", "severity": "low", "title": "x"})
}

func TestReceiptReadsBroadcastsRecipients(t *testing.T) {
	body := ""
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/broadcasts/pg-1/recipients" || r.Header.Get("Authorization") != "Bearer tok" {
			t.Errorf("%s %v", r.URL, r.Header)
		}
		w.Write([]byte(body))
	}))
	defer srv.Close()
	p := &HTTPPager{URL: srv.URL, Token: "tok"}
	for in, want := range map[string]string{
		`{"recipients":[{"channel":"email","status":"failed","reason":"bounced"},{"channel":"sms","status":"delivered"}]}`: "delivered",
		`{"recipients":[{"channel":"email","status":"failed","reason":"bounced"},{"channel":"sms","status":"queued"}]}`:    "sent",
		`{"recipients":[{"channel":"email","status":"failed","reason":"bounced"}]}`:                                        "failed",
		`{"recipients":[]}`: "sent",
	} {
		body = in
		if got, err := p.Receipt(context.Background(), "pg-1"); err != nil || got.Status != want {
			t.Errorf("%s: %+v %v", in, got, err)
		}
	}
}
