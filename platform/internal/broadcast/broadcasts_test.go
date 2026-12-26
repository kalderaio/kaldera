package broadcast

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeProvider records what it is asked to send; addresses in fail are refused with that reason.
type fakeProvider struct {
	mu        sync.Mutex
	sent      []Message
	fail      map[string]*SendError
	delivered bool
}

func (f *fakeProvider) Name() string { return "fake" }

func (f *fakeProvider) Send(_ context.Context, _ Creds, m Message) (Result, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.sent = append(f.sent, m)
	if e := f.fail[m.To]; e != nil {
		return Result{}, e
	}
	return Result{Ref: fmt.Sprintf("fake-%d", len(f.sent)), Delivered: f.delivered}, nil
}

func (f *fakeProvider) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.sent)
}

func (fx *fixture) create(tok string, body map[string]any) string {
	fx.t.Helper()
	return fx.must(201, "POST", "/v1/broadcasts", tok, body)["id"].(string)
}

func (fx *fixture) setChannel(id string, quota, rate int) {
	fx.t.Helper()
	var ch *Channel
	fx.svc.Store.Read(context.Background(), func(t tx) error { ch = mustChannel(t, id); return nil })
	cfg := map[string]any{}
	for k, v := range ch.Config {
		cfg[k] = v
	}
	fx.must(200, "PUT", "/v1/channels/"+id, adminTok, map[string]any{"config": cfg, "daily_quota": quota, "rate_per_minute": rate, "requires_opt_in": ch.RequiresOptIn})
}

func TestDraftValidationAndPreview(t *testing.T) {
	fx := newFixture(t)
	fx.refused(400, "title is required", "POST", "/v1/broadcasts", operatorTok, map[string]any{"title": ""})
	fx.refused(400, "audience.groups: g-x does not exist", "POST", "/v1/broadcasts", operatorTok, emailDraft(map[string]any{"audience": map[string]any{"groups": []string{"g-x"}}}))
	fx.refused(404, "template tpl-x not found", "POST", "/v1/broadcasts", operatorTok, emailDraft(map[string]any{"template_id": "tpl-x"}))
	fx.refused(400, "priority must be one of", "POST", "/v1/broadcasts", operatorTok, emailDraft(map[string]any{"priority": "urgent"}))
	fx.refused(400, "scheduled_at is not a time", "POST", "/v1/broadcasts", operatorTok, emailDraft(map[string]any{"scheduled_at": "tomorrow"}))
	fx.refused(403, "forbidden", "POST", "/v1/broadcasts", analystTok, emailDraft(nil))
	// A draft may have no message yet.
	b := fx.must(201, "POST", "/v1/broadcasts", operatorTok, map[string]any{"title": "Later", "created_by": "x@example.org"})
	if b["status"] != "draft" || b["created_by"] != operator || len(b["content"].([]any)) != 0 || b["name"] != "//broadcast.openkaldera.org/broadcasts/"+b["id"].(string) {
		t.Fatalf("draft: %v", b)
	}

	// Village heads: Darmaji has no WhatsApp, Puji opted out of SMS, Mulyono and Wartini never opted in to WhatsApp,
	// Wartini has no WhatsApp at all.
	p := fx.must(200, "POST", "/v1/audience/preview", operatorTok, map[string]any{"audience": map[string]any{"groups": []string{"g-village-heads"}, "exclude": []string{"c-1012"}},
		"channels": []string{"whatsapp", "sms"}, "content": []any{map[string]any{"language": "id", "whatsapp_body": "x", "sms_body": strings.Repeat("a", 161)}}})
	wa, sms := p["channels"].(map[string]any)["whatsapp"].(map[string]any), p["channels"].(map[string]any)["sms"].(map[string]any)
	if num(p["contacts"]) != 8 || num(wa["no_address"]) != 2 || num(wa["no_opt_in"]) != 1 || num(sms["opted_out"]) != 1 || num(wa["reachable"]) != 5 {
		t.Fatalf("preview: %v", p)
	}
	// A message still being written is previewed with what it has.
	fx.must(200, "POST", "/v1/audience/preview", operatorTok, map[string]any{"audience": map[string]any{"groups": []string{"g-staff"}}, "channels": []string{"email"},
		"content": []any{map[string]any{"language": "id", "email_subject": "Only a subject"}, map[string]any{"language": "en"}}})
	if num(sms["messages"]) != 2*num(sms["reachable"]) || sms["cost"].(float64) != float64(num(sms["messages"])*350) {
		t.Fatalf("SMS counts segments: %v", sms)
	}
}

func TestSendChecksNameEachFailure(t *testing.T) {
	fx := newFixture(t)
	id := fx.create(operatorTok, emailDraft(map[string]any{"channels": []string{"email", "whatsapp", "telegram"}, "variables": map[string]string{}}))
	fx.refused(409, "cannot send: channel_not_connected(telegram), missing_content(whatsapp/id), missing_content(whatsapp/en), missing_content(telegram/id), missing_content(telegram/en), whatsapp_needs_template(whatsapp), missing_variable(level)",
		"POST", "/v1/broadcasts/"+id+"/send", operatorTok, nil)

	expired := fx.now().Add(-time.Hour).Format(time.RFC3339)
	w := fx.create(reviewerTok, emailDraft(map[string]any{"priority": "warning", "cap": map[string]any{"event": "Eruption", "area": "Summit", "expires": expired}}))
	fx.refused(409, "cannot send: cap_expired", "POST", "/v1/broadcasts/"+w+"/submit", reviewerTok, nil)
	fx.must(200, "PUT", "/v1/broadcasts/"+w, reviewerTok, emailDraft(map[string]any{"priority": "warning", "cap": map[string]any{"event": "Eruption"}}))
	fx.refused(409, "cannot send: cap_incomplete", "POST", "/v1/broadcasts/"+w+"/submit", reviewerTok, nil)

	past := fx.create(operatorTok, emailDraft(map[string]any{"scheduled_at": fx.now().Add(-time.Hour).Format(time.RFC3339)}))
	fx.refused(409, "cannot send: schedule_past", "POST", "/v1/broadcasts/"+past+"/send", operatorTok, nil)

	nobody := fx.create(operatorTok, emailDraft(map[string]any{"audience": map[string]any{"contacts": []string{"c-1016"}}}))
	fx.refused(409, "cannot send: no_recipients", "POST", "/v1/broadcasts/"+nobody+"/send", operatorTok, nil)

	fx.setChannel("email", 2, 60)
	quota := fx.create(operatorTok, emailDraft(nil))
	fx.refused(409, "cannot send: over_quota(email)", "POST", "/v1/broadcasts/"+quota+"/send", operatorTok, nil)
	// A schedule is not held to today's quota.
	fx.must(200, "PUT", "/v1/broadcasts/"+quota, operatorTok, emailDraft(map[string]any{"scheduled_at": fx.now().Add(48 * time.Hour).Format(time.RFC3339)}))
	fx.must(200, "POST", "/v1/broadcasts/"+quota+"/send", operatorTok, nil)

	// WhatsApp only from the template, approved and unchanged.
	wa := map[string]any{"title": "Meeting", "channels": []string{"whatsapp"}, "language_mode": "id", "template_id": "tpl-meeting", "audience": map[string]any{"groups": []string{"g-leadership"}},
		"content":   []any{map[string]any{"language": "id", "whatsapp_body": "Rapat {{volcano}} {{date}} {{time}} {{venue}} (changed)"}},
		"variables": map[string]string{"volcano": "G", "date": "d", "time": "t", "venue": "v"}}
	changed := fx.create(operatorTok, wa)
	fx.refused(409, "cannot send: whatsapp_changed(whatsapp/id)", "POST", "/v1/broadcasts/"+changed+"/send", operatorTok, nil)
	wa["language_mode"] = "en"
	wa["content"] = []any{map[string]any{"language": "en", "whatsapp_body": "x"}}
	fx.refused(409, "whatsapp_not_approved(whatsapp/en)", "POST", "/v1/broadcasts/"+fx.create(operatorTok, wa)+"/send", operatorTok, nil)
}

// The advisory is written and submitted by one reviewer; the same person cannot approve it, another can.
func TestApprovalIsTwoPerson(t *testing.T) {
	fx := newFixture(t)
	body := emailDraft(map[string]any{"priority": "advisory"})
	id := fx.create(reviewerTok, body)
	fx.refused(409, "advisory broadcasts must be approved before sending", "POST", "/v1/broadcasts/"+id+"/send", reviewerTok, nil)
	fx.refused(409, "only a broadcast awaiting approval can be decided", "POST", "/v1/broadcasts/"+id+"/approve", adminTok, nil)
	b := fx.must(200, "POST", "/v1/broadcasts/"+id+"/submit", reviewerTok, nil)
	if b["status"] != "pending_approval" || b["submitted_by"] != reviewer {
		t.Fatalf("submitted: %v", b)
	}
	fx.refused(409, "a pending approval broadcast cannot be submitted", "POST", "/v1/broadcasts/"+id+"/submit", reviewerTok, nil)
	fx.refused(409, "the broadcast is waiting for approval", "POST", "/v1/broadcasts/"+id+"/send", adminTok, nil)
	fx.refused(403, "two-person rule", "POST", "/v1/broadcasts/"+id+"/approve", reviewerTok, nil)
	fx.refused(403, "forbidden", "POST", "/v1/broadcasts/"+id+"/approve", operatorTok, nil)
	fx.refused(400, "say why the broadcast is rejected", "POST", "/v1/broadcasts/"+id+"/reject", adminTok, map[string]any{})
	b = fx.must(200, "POST", "/v1/broadcasts/"+id+"/reject", adminTok, map[string]any{"comment": "Name the villages."})
	if b["status"] != "draft" || b["review"].(map[string]any)["decision"] != "rejected" {
		t.Fatalf("returned: %v", b)
	}
	fx.must(200, "POST", "/v1/broadcasts/"+id+"/submit", reviewerTok, nil)
	b = fx.must(200, "POST", "/v1/broadcasts/"+id+"/approve", adminTok, map[string]any{"comment": "ok"})
	if b["status"] != "approved" || b["review"].(map[string]any)["by"] != admin {
		t.Fatalf("approved: %v", b)
	}
	// Changing it after approval needs approval again.
	b = fx.must(200, "PUT", "/v1/broadcasts/"+id, reviewerTok, body)
	if b["status"] != "draft" || b["review"] != nil || b["submitted_at"] != nil {
		t.Fatalf("changed after approval: %v", b)
	}
	fx.must(200, "POST", "/v1/broadcasts/"+id+"/submit", reviewerTok, nil)
	fx.must(200, "POST", "/v1/broadcasts/"+id+"/approve", adminTok, nil)
	fx.refused(403, "forbidden", "POST", "/v1/broadcasts/"+id+"/send", analystTok, nil)
	if b = fx.must(200, "POST", "/v1/broadcasts/"+id+"/send", reviewerTok, nil); b["status"] != "sending" || b["sent_by"] != reviewer {
		t.Fatalf("sent: %v", b)
	}
	fx.refused(409, "routine broadcasts do not need approval", "POST", "/v1/broadcasts/"+fx.create(operatorTok, emailDraft(nil))+"/submit", operatorTok, nil)
}

func TestSendingAtTheChannelRate(t *testing.T) {
	fx := newFixture(t)
	fx.run(time.Hour, 10*time.Second) // the seed's own broadcast in flight
	fx.setChannel("email", 2000, 6)   // one message every ten seconds
	id := fx.create(operatorTok, emailDraft(nil))
	b := fx.must(200, "POST", "/v1/broadcasts/"+id+"/send", operatorTok, nil)
	n := num(b["recipient_count"])
	if b["status"] != "sending" || n != 5 || num(b["totals"].(map[string]any)["queued"]) != 5 {
		t.Fatalf("sending: %v", b)
	}
	fx.run(0, time.Second)
	if got := num(fx.broadcast(id)["totals"].(map[string]any)["sent"]); got != 1 {
		t.Fatalf("one message leaves at once, the rest at the rate: %d sent", got)
	}
	fx.run(25*time.Second, time.Second)
	if got := num(fx.broadcast(id)["totals"].(map[string]any)["sent"]); got != 3 {
		t.Fatalf("after 25 s at 6 a minute: %d sent", got)
	}
	fx.run(15*time.Minute, 5*time.Second)
	b = fx.broadcast(id)
	tot := b["totals"].(map[string]any)
	if b["status"] != "sent" && b["status"] != "failed" {
		t.Fatalf("settled: %v", b["status"])
	}
	if num(tot["sent"]) != n || num(tot["delivered"])+num(tot["failed"]) != n || num(tot["queued"]) != 0 {
		t.Fatalf("totals: %v", tot)
	}
	for _, r := range fx.recipients(id) {
		ev := objs(r["events"])
		if ev[0]["status"] != "queued" || ev[1]["status"] != "sent" || (r["status"] != "failed" && ev[2]["status"] != "delivered") {
			t.Fatalf("events: %v", ev)
		}
		if r["status"] == "failed" && (r["reason"] == "" || r["retryable"] == nil) {
			t.Fatalf("a failure says why: %v", r)
		}
	}
	for _, ch := range objs(fx.must(200, "GET", "/v1/channels", operatorTok, nil)["channels"]) {
		if ch["id"] == "email" && num(ch["used_today"]) < n {
			t.Fatalf("used today: %v", ch["used_today"])
		}
	}
	s := fx.must(200, "GET", "/v1/summary", operatorTok, nil)
	daily := objs(s["daily"])
	if len(daily) != 14 || daily[13]["day"] != "2026-11-02" || num(daily[13]["sent"]) < n || num(s["pending_approval"]) != 1 {
		t.Fatalf("summary: %v", s)
	}
}

func TestQuietHours(t *testing.T) {
	fx := newFixture(t)
	fx.clock = time.Date(2026, 11, 2, 15, 0, 0, 0, time.UTC) // 22:00 in Jakarta
	routine := fx.create(operatorTok, emailDraft(nil))
	b := fx.must(200, "POST", "/v1/broadcasts/"+routine+"/send", operatorTok, nil)
	if b["status"] != "scheduled" || b["held_until"] != "2026-11-02T23:00:00Z" {
		t.Fatalf("a routine message waits for 06:00: %v", b)
	}
	if len(fx.recipients(routine)) != 0 {
		t.Fatal("recipients show once it starts")
	}

	// A warning goes out at any hour.
	warning := emailDraft(map[string]any{"priority": "warning", "cap": map[string]any{"event": "Eruption", "area": "Summit", "expires": fx.now().Add(24 * time.Hour).Format(time.RFC3339)}})
	w := fx.create(reviewerTok, warning)
	fx.must(200, "POST", "/v1/broadcasts/"+w+"/submit", reviewerTok, nil)
	fx.must(200, "POST", "/v1/broadcasts/"+w+"/approve", adminTok, nil)
	if b = fx.must(200, "POST", "/v1/broadcasts/"+w+"/send", reviewerTok, nil); b["status"] != "sending" || b["held_until"] != nil {
		t.Fatalf("a warning is not held: %v", b)
	}
	fx.run(time.Minute, 5*time.Second)
	if fx.broadcast(routine)["totals"].(map[string]any)["sent"] != float64(0) || num(fx.broadcast(w)["totals"].(map[string]any)["sent"]) != 5 {
		t.Fatal("during the quiet hours only the warning leaves")
	}

	fx.clock = time.Date(2026, 11, 2, 23, 0, 0, 0, time.UTC) // 06:00: the held routine message leaves
	fx.run(5*time.Minute, 10*time.Second)
	if got := num(fx.broadcast(routine)["totals"].(map[string]any)["sent"]); got != 5 {
		t.Fatalf("the held message leaves at 06:00: %d", got)
	}

	// Messages still queued when the quiet hours begin wait for them to end.
	fx.clock = time.Date(2026, 11, 3, 13, 58, 0, 0, time.UTC) // 20:58
	fx.setChannel("email", 2000, 1)
	late := fx.create(operatorTok, emailDraft(nil))
	fx.must(200, "POST", "/v1/broadcasts/"+late+"/send", operatorTok, nil)
	fx.run(10*time.Minute, 10*time.Second)
	if got := num(fx.broadcast(late)["totals"].(map[string]any)["sent"]); got != 2 {
		t.Fatalf("two leave before 21:00, then the rest wait: %d", got)
	}
	fx.clock = time.Date(2026, 11, 3, 23, 0, 0, 0, time.UTC)
	fx.run(5*time.Minute, 10*time.Second)
	if got := num(fx.broadcast(late)["totals"].(map[string]any)["sent"]); got != 5 {
		t.Fatalf("after 06:00 the rest leave: %d", got)
	}
}

func TestScheduleCancelAndDelete(t *testing.T) {
	fx := newFixture(t)
	at := fx.now().Add(2 * time.Hour)
	id := fx.create(operatorTok, emailDraft(map[string]any{"scheduled_at": at.Format(time.RFC3339)}))
	b := fx.must(200, "POST", "/v1/broadcasts/"+id+"/send", operatorTok, nil)
	if b["status"] != "scheduled" || b["held_until"] != nil {
		t.Fatalf("scheduled: %v", b)
	}
	fx.refused(409, "already been sent or scheduled", "POST", "/v1/broadcasts/"+id+"/send", operatorTok, nil)
	fx.refused(409, "cannot be changed", "PUT", "/v1/broadcasts/"+id, operatorTok, emailDraft(nil))
	fx.refused(409, "cancel it instead", "DELETE", "/v1/broadcasts/"+id, operatorTok, nil)
	fx.run(time.Hour, time.Minute)
	if fx.broadcast(id)["status"] != "scheduled" {
		t.Fatal("nothing leaves before the schedule")
	}
	fx.refused(403, "forbidden", "POST", "/v1/broadcasts/"+id+"/cancel", analystTok, nil)
	b = fx.must(200, "POST", "/v1/broadcasts/"+id+"/cancel", operatorTok, nil)
	if b["status"] != "cancelled" || b["cancelled_by"] != operator || num(b["totals"].(map[string]any)["cancelled"]) != 5 {
		t.Fatalf("cancelled: %v", b)
	}
	fx.refused(409, "a cancelled broadcast cannot be cancelled", "POST", "/v1/broadcasts/"+id+"/cancel", operatorTok, nil)
	fx.run(2*time.Hour, time.Minute)
	if fx.broadcast(id)["totals"].(map[string]any)["sent"] != float64(0) {
		t.Fatal("a cancelled schedule sends nothing")
	}

	// Cancelling while sending stops what has not left.
	fx.setChannel("email", 2000, 1)
	live := fx.create(operatorTok, emailDraft(nil))
	fx.must(200, "POST", "/v1/broadcasts/"+live+"/send", operatorTok, nil)
	fx.run(70*time.Second, 10*time.Second)
	fx.must(200, "POST", "/v1/broadcasts/"+live+"/cancel", operatorTok, nil)
	fx.run(5*time.Minute, 10*time.Second)
	b = fx.broadcast(live)
	tot := b["totals"].(map[string]any)
	if b["status"] != "cancelled" || num(tot["sent"]) != 2 || num(tot["cancelled"]) != 3 {
		t.Fatalf("cancelled while sending: %v %v", b["status"], tot)
	}

	draft := fx.create(operatorTok, emailDraft(nil))
	fx.refused(409, "a draft broadcast cannot be cancelled", "POST", "/v1/broadcasts/"+draft+"/cancel", operatorTok, nil)
	fx.refused(409, "only a sent broadcast can be retried", "POST", "/v1/broadcasts/"+draft+"/retry", operatorTok, nil)
	fx.must(204, "DELETE", "/v1/broadcasts/"+draft, operatorTok, nil)
	fx.refused(404, "not found", "GET", "/v1/broadcasts/"+draft, operatorTok, nil)
}

func meetingOnWhatsApp(over map[string]any) map[string]any {
	b := map[string]any{"title": "Meeting", "channels": []string{"whatsapp"}, "language_mode": "id", "template_id": "tpl-meeting",
		"audience":  map[string]any{"groups": []string{"g-leadership"}},
		"content":   []any{map[string]any{"language": "id", "whatsapp_body": "Undangan rapat koordinasi kesiapsiagaan {{volcano}}: {{date}} pukul {{time}} di {{venue}}. Mohon konfirmasi kehadiran."}},
		"variables": map[string]string{"volcano": "Gunung Contoh", "date": "Kamis", "time": "09.00", "venue": "Balai"}}
	for k, v := range over {
		b[k] = v
	}
	return b
}

func TestFailuresFallBackToSMSAndRetry(t *testing.T) {
	fx := newFixture(t)
	fx.run(time.Hour, 10*time.Second)
	wa := &fakeProvider{fail: map[string]*SendError{
		"+6281200001001": {Reason: "not_on_whatsapp"},
		"+6281200001004": {Reason: "rate_limited", Retryable: true},
	}, delivered: true}
	sms := &fakeProvider{delivered: true}
	fx.svc.Providers = map[string]Provider{"whatsapp": wa, "sms": sms}
	id := fx.create(operatorTok, meetingOnWhatsApp(map[string]any{"fallback_sms": true}))
	fx.must(200, "POST", "/v1/broadcasts/"+id+"/send", operatorTok, nil)
	fx.run(2*time.Minute, 2*time.Second)
	var fallbacks, failed int
	for _, r := range fx.recipients(id) {
		if r["fallback_of"] == "whatsapp" {
			fallbacks++
			if r["channel"] != "sms" || r["status"] != "delivered" || objs(r["events"])[0]["detail"] != "fallback" {
				t.Fatalf("fallback: %v", r)
			}
		}
		if r["status"] == "failed" {
			failed++
		}
	}
	if fallbacks != 2 || failed != 2 || sms.count() != 2 {
		t.Fatalf("fallbacks %d, failed %d, SMS sent %d", fallbacks, failed, sms.count())
	}
	if !strings.Contains(sms.sent[0].Body, "Gunung Contoh") {
		t.Fatalf("the fallback carries the message: %q", sms.sent[0].Body)
	}
	if wa.sent[0].Template != "kal_tpl_meeting_id" || len(wa.sent[0].Params) != 4 || wa.sent[0].Params[0] != (Param{"volcano", "Gunung Contoh"}) {
		t.Fatalf("WhatsApp sends the template with its parameters: %+v", wa.sent[0])
	}

	// Only the temporary failure is retried, and this time it goes through.
	delete(wa.fail, "+6281200001004")
	out := fx.must(200, "POST", "/v1/broadcasts/"+id+"/retry", operatorTok, nil)
	if num(out["retried"]) != 1 || out["broadcast"].(map[string]any)["status"] != "sending" {
		t.Fatalf("retry: %v", out)
	}
	fx.run(time.Minute, 2*time.Second)
	for _, r := range fx.recipients(id) {
		if r["contact_id"] == "c-1004" && r["channel"] == "whatsapp" && (r["status"] != "delivered" || num(r["attempt"]) != 2) {
			t.Fatalf("retried: %v", r)
		}
	}
	fx.refused(409, "no failed message can be retried", "POST", "/v1/broadcasts/"+id+"/retry", operatorTok, nil)
}

func TestStopReplyOptsOutAtOnce(t *testing.T) {
	fx := newFixture(t)
	fx.run(time.Hour, 10*time.Second)
	fx.setChannel("sms", 1000, 1)
	sms := map[string]any{"title": "Drill", "channels": []string{"sms"}, "language_mode": "id", "request_ack": true,
		"audience": map[string]any{"contacts": []string{"c-1001", "c-1002", "c-1003"}},
		"content":  []any{map[string]any{"language": "id", "sms_body": "Simulasi besok. Balas 1 bila diterima."}}}
	id := fx.create(operatorTok, sms)
	fx.must(200, "POST", "/v1/broadcasts/"+id+"/send", operatorTok, nil)
	fx.run(30*time.Second, 5*time.Second)

	// The third contact replies STOP before their message leaves: they are opted out at once and not sent it.
	if code, out := fx.signed(map[string]any{"type": "reply", "channel": "sms", "from": "0812-0000-1003", "text": "stop"}); code != 200 || out["matched"] != true {
		t.Fatalf("STOP: %d %v", code, out)
	}
	c := fx.must(200, "GET", "/v1/contacts/c-1003", operatorTok, nil)
	if sc := c["consent"].(map[string]any)["sms"].(map[string]any); sc["status"] != "opted_out" || sc["source"] != "keyword_stop" {
		t.Fatalf("consent after STOP: %v", sc)
	}
	// The first acknowledges.
	fx.signed(map[string]any{"type": "reply", "channel": "sms", "from": "+6281200001001", "text": "Siap, diterima!"})
	fx.signed(map[string]any{"type": "reply", "channel": "sms", "from": "+6281200001002", "text": "Jam berapa mulainya?"})
	fx.run(5*time.Minute, 10*time.Second)
	b := fx.broadcast(id)
	if num(b["acknowledged"]) < 1 || num(b["replies"]) < 3 {
		t.Fatalf("acknowledged %v, replies %v", b["acknowledged"], b["replies"])
	}
	for _, r := range fx.recipients(id) {
		if r["contact_id"] == "c-1003" && (r["status"] != "cancelled" || objs(r["events"])[1]["detail"] != "opted_out") {
			t.Fatalf("queued message to the opted-out contact: %v", r)
		}
		if r["contact_id"] == "c-1001" && r["acknowledged_at"] == nil {
			t.Fatalf("acknowledged: %v", r)
		}
	}
	replies := objs(fx.must(200, "GET", "/v1/replies", operatorTok, nil)["replies"])
	kinds := map[string]map[string]any{}
	for _, r := range replies {
		if r["broadcast_id"] == id {
			kinds[r["kind"].(string)] = r
		}
	}
	if kinds["stop"] == nil || kinds["ack"]["handled"] != true || kinds["question"]["handled"] != false || kinds["question"]["display_name"] != "Bambang Hartono" || kinds["ack"]["broadcast_title"] != "Drill" {
		t.Fatalf("replies: %v", kinds)
	}
	r := fx.must(200, "PUT", "/v1/replies/"+kinds["question"]["id"].(string), operatorTok, map[string]any{"handled": true})
	if r["handled"] != true || r["handled_by"] != operator {
		t.Fatalf("handled: %v", r)
	}
	fx.refused(404, "reply rp-x not found", "PUT", "/v1/replies/rp-x", operatorTok, map[string]any{"handled": true})

	// Opt-outs are respected for every priority, emergencies included.
	p := fx.must(200, "POST", "/v1/audience/preview", operatorTok, map[string]any{"audience": map[string]any{"contacts": []string{"c-1003"}}, "channels": []string{"sms"}})
	if num(p["channels"].(map[string]any)["sms"].(map[string]any)["opted_out"]) != 1 {
		t.Fatal("STOP shows in the next audience")
	}
	act := objs(fx.must(200, "GET", "/v1/contacts/c-1003/activity", operatorTok, nil)["activity"])
	seen := map[string]bool{}
	for _, a := range act {
		seen[a["kind"].(string)+"/"+fmt.Sprint(a["source"])+fmt.Sprint(a["status"])] = true
	}
	if !seen["consent/keyword_stopopted_out"] || !seen["reply/stop"] {
		t.Fatalf("activity: %v", seen)
	}
	// START opts back in.
	fx.signed(map[string]any{"type": "reply", "channel": "sms", "from": "+6281200001003", "text": "START"})
	if sc := fx.must(200, "GET", "/v1/contacts/c-1003", operatorTok, nil)["consent"].(map[string]any)["sms"].(map[string]any); sc["status"] != "opted_in" || sc["source"] != "keyword_start" {
		t.Fatalf("START: %v", sc)
	}
}

func TestDailyQuotaHoldsTheRest(t *testing.T) {
	fx := newFixture(t)
	fx.run(time.Hour, 10*time.Second)
	fx.setChannel("email", 0, 600)
	used := 0
	for _, ch := range objs(fx.must(200, "GET", "/v1/channels", operatorTok, nil)["channels"]) {
		if ch["id"] == "email" {
			used = num(ch["used_today"])
		}
	}
	fx.setChannel("email", used+2, 600)
	id := fx.create(operatorTok, emailDraft(map[string]any{"scheduled_at": fx.now().Add(time.Minute).Format(time.RFC3339)}))
	fx.must(200, "POST", "/v1/broadcasts/"+id+"/send", operatorTok, nil)
	fx.run(10*time.Minute, 10*time.Second)
	if got := num(fx.broadcast(id)["totals"].(map[string]any)["sent"]); got != 2 {
		t.Fatalf("the quota lets two through today: %d", got)
	}
	fx.clock = time.Date(2026, 11, 2, 23, 1, 0, 0, time.UTC) // the next day, once the quiet hours are over
	fx.run(time.Minute, 10*time.Second)
	if got := num(fx.broadcast(id)["totals"].(map[string]any)["sent"]); got != 5 {
		t.Fatalf("the next day the quota is fresh: %d", got)
	}
}

func TestReplicasSendEachMessageOnce(t *testing.T) {
	fx := newFixture(t)
	fx.run(time.Hour, 10*time.Second)
	email := &fakeProvider{delivered: true}
	fx.svc.Providers = map[string]Provider{"email": email}
	other := &Service{Store: fx.svc.Store, Providers: fx.svc.Providers, Now: fx.now}
	fx.setChannel("email", 2000, 6000)
	id := fx.create(operatorTok, emailDraft(map[string]any{"audience": map[string]any{"groups": []string{"g-responders", "g-staff", "g-leadership"}}}))
	n := num(fx.must(200, "POST", "/v1/broadcasts/"+id+"/send", operatorTok, nil)["recipient_count"])
	for i := 0; i < 20; i++ {
		var wg sync.WaitGroup
		for _, s := range []*Service{fx.svc, other, fx.svc, other} {
			wg.Add(1)
			go func(s *Service) {
				defer wg.Done()
				if _, err := s.DispatchOnce(context.Background()); err != nil {
					t.Error(err)
				}
			}(s)
		}
		wg.Wait()
		fx.advance(time.Second)
	}
	if email.count() != n {
		t.Fatalf("%d recipients, %d sent", n, email.count())
	}
	if b := fx.broadcast(id); b["status"] != "sent" || num(b["totals"].(map[string]any)["delivered"]) != n {
		t.Fatalf("sent once each: %v", b["totals"])
	}
}

func TestRetentionDropsOldDeliveryRecords(t *testing.T) {
	fx := newFixture(t)
	before := fx.broadcast("bc-level3")
	fx.advance(400 * 24 * time.Hour)
	n, err := fx.svc.Retain(context.Background())
	if err != nil || n == 0 {
		t.Fatalf("retain: %d %v", n, err)
	}
	if len(fx.recipients("bc-level3")) != 0 || len(objs(fx.must(200, "GET", "/v1/replies", operatorTok, nil)["replies"])) != 0 {
		t.Fatal("old delivery records and replies are gone")
	}
	if after := fx.broadcast("bc-level3"); fmt.Sprint(after["totals"]) != fmt.Sprint(before["totals"]) {
		t.Fatalf("the broadcast keeps its counts: %v", after["totals"])
	}
}

func TestBroadcastTestSend(t *testing.T) {
	fx := newFixture(t)
	id := fx.create(operatorTok, emailDraft(nil))
	fx.refused(400, "the broadcast does not use sms", "POST", "/v1/broadcasts/"+id+"/test", operatorTok, map[string]any{"channel": "sms", "to": "+6281200001001"})
	fx.refused(400, "to is not a valid email address", "POST", "/v1/broadcasts/"+id+"/test", operatorTok, map[string]any{"channel": "email", "to": "x"})
	email := &fakeProvider{}
	fx.svc.Providers = map[string]Provider{"email": email}
	res := fx.must(200, "POST", "/v1/broadcasts/"+id+"/test", operatorTok, map[string]any{"channel": "email", "to": "Me@Example.org"})
	if res["ok"] != true || email.sent[0].To != "me@example.org" || email.sent[0].Subject != "Halo Test" || email.sent[0].Body != "Isi III" || !email.sent[0].Test {
		t.Fatalf("test send: %v %+v", res, email.sent)
	}
	email.fail = map[string]*SendError{"me@example.org": {Reason: "mailbox_not_found", Detail: "550 no such user"}}
	res = fx.must(200, "POST", "/v1/broadcasts/"+id+"/test", operatorTok, map[string]any{"channel": "email", "to": "me@example.org"})
	if res["ok"] != false || !strings.Contains(res["detail"].(string), "mailbox_not_found") {
		t.Fatalf("failed test: %v", res)
	}
}

func TestSeededStates(t *testing.T) {
	fx := newFixture(t)
	want := map[string]string{"bc-level3": "sent", "bc-meeting": "sent", "bc-ash-west": "sent", "bc-telegram": "failed", "bc-drill-live": "sending",
		"bc-drill-sat": "scheduled", "bc-moved": "cancelled", "bc-road": "approved", "bc-ash-update": "pending_approval", "bc-monthly": "draft"}
	for id, st := range want {
		if got := fx.broadcast(id)["status"]; got != st {
			t.Errorf("%s: %v, want %s", id, got, st)
		}
	}
	if n, err := fx.svc.Seed(context.Background()); err != nil || n != 0 {
		t.Fatalf("seeding again adds nothing: %d %v", n, err)
	}
	fx.run(30*time.Minute, 10*time.Second)
	if got := fx.broadcast("bc-drill-live")["status"]; got != "sent" && got != "failed" {
		t.Fatalf("the live drill reminder finishes: %v", got)
	}
}
