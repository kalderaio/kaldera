package aviation

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"
)

func TestWhoMayDoWhat(t *testing.T) {
	fx := newFixture(t)
	fx.ready(true)
	fx.must(401, "GET", "/v1/notices", "", nil)
	fx.must(200, "GET", "/v1/notices", viewerTok, nil)
	fx.must(200, "GET", "/v1/volcanoes", viewerTok, nil)
	fx.must(403, "POST", "/v1/notices", viewerTok, noticeBody(nil))
	fx.must(403, "GET", "/v1/settings", viewerTok, nil)
	fx.must(200, "GET", "/v1/settings", analystTok, nil)
	fx.must(403, "PUT", "/v1/settings", analystTok, map[string]any{})
	fx.must(403, "POST", "/v1/recipients", reviewerTok, map[string]any{})
	id := fx.draft(analystTok, nil)
	fx.must(200, "POST", "/v1/notices/"+id+"/submit", analystTok, nil)
	fx.must(403, "POST", "/v1/notices/"+id+"/approve", analystTok, nil)
	fx.must(403, "POST", "/v1/notices/"+id+"/return", analystTok, map[string]any{"comment": "x"})
	fx.must(403, "POST", "/v1/observations", viewerTok, map[string]any{})
}

func TestTwoPersonRule(t *testing.T) {
	fx := newFixture(t)
	fx.ready(true)
	id := fx.draft(analystTok, nil)
	n := fx.must(200, "PUT", "/v1/notices/"+id, analystTok, map[string]any{"remarks": "Dome growth continues.", "volcano": "elsewhere"})
	if n["volcano"] != "testvolcano" || n["remarks"] != "Dome growth continues." {
		t.Fatalf("edit: %v", n)
	}
	if n["svo"] != "TEST OBSERVATORY" || n["name"] != "//aviation.openkaldera.org/notices/"+id {
		t.Fatalf("defaults and name: svo %v name %v", n["svo"], n["name"])
	}
	fx.refused(409, "two-person rule is on", "POST", "/v1/notices/"+id+"/send", reviewerTok, nil)

	n = fx.must(200, "POST", "/v1/notices/"+id+"/submit", analystTok, nil)
	if n["status"] != "pending_approval" || n["number"] != "2026/1" || n["previous_code"] != "unassigned" {
		t.Fatalf("submitted: %v %v %v", n["status"], n["number"], n["previous_code"])
	}
	text := n["text"].(string)
	if !strings.Contains(text, "DTG: 20261205/0900Z") || !strings.Contains(text, "NOTICE NR: 2026/1") {
		t.Fatalf("text:\n%s", text)
	}
	fx.refused(409, "only a draft can be changed", "PUT", "/v1/notices/"+id, analystTok, map[string]any{"remarks": "late"})
	fx.refused(409, "only a draft can be deleted", "DELETE", "/v1/notices/"+id, analystTok, nil)
	other2 := fx.draft(analystTok, nil)
	fx.refused(409, "another notice for this volcano is awaiting approval", "POST", "/v1/notices/"+other2+"/submit", analystTok, nil)
}

func TestSubmitReturnApprove(t *testing.T) {
	fx := newFixture(t)
	fx.ready(true)
	id := fx.draft(reviewerTok, nil)
	fx.must(200, "POST", "/v1/notices/"+id+"/submit", reviewerTok, nil)
	fx.refused(403, "cannot approve", "POST", "/v1/notices/"+id+"/approve", reviewerTok, nil)
	fx.refused(403, "cannot review", "POST", "/v1/notices/"+id+"/return", reviewerTok, map[string]any{"comment": "x"})
	fx.refused(422, "say what to change", "POST", "/v1/notices/"+id+"/return", otherTok, nil)

	n := fx.must(200, "POST", "/v1/notices/"+id+"/return", otherTok, map[string]any{"comment": "Add the plume height."})
	if n["status"] != "draft" || n["number"] != nil || n["text"] != nil || n["return_comment"] != "Add the plume height." {
		t.Fatalf("returned: %v", n)
	}
	fx.clock = fx.clock.Add(10 * time.Minute)
	n = fx.must(200, "POST", "/v1/notices/"+id+"/submit", reviewerTok, nil)
	if n["number"] != "2026/1" || n["return_comment"] != "" {
		t.Fatalf("resubmitted: %v %v", n["number"], n["return_comment"])
	}
	text := n["text"].(string)

	fx.clock = fx.clock.Add(5 * time.Minute)
	n = fx.must(200, "POST", "/v1/notices/"+id+"/approve", otherTok, nil)
	if n["status"] != "sent" || n["text"] != text || n["approved_by"] != other || n["sent_by"] != other || n["submitted_by"] != reviewer {
		t.Fatalf("approved: %v", n)
	}
	if !strings.Contains(n["text"].(string), "DTG: 20261205/0910Z") {
		t.Fatal("the time of origin must be the one approved")
	}
	var actions []string
	for _, h := range n["history"].([]any) {
		actions = append(actions, h.(map[string]any)["action"].(string))
	}
	if strings.Join(actions, ",") != "created,submitted,returned,submitted,approved,sent" {
		t.Fatalf("history: %v", actions)
	}
	if d := n["delivery"].(map[string]any); d["total"] != 2.0 || d["delivered"] != 1.0 || d["pending"] != 1.0 {
		t.Fatalf("delivery totals: %v", d)
	}
	if n["broadcast_id"] != "bc-1" {
		t.Fatalf("broadcast id: %v", n["broadcast_id"])
	}
	if fx.bc.approvedBy["bc-1"] != otherTok || len(fx.bc.sent) != 1 {
		t.Fatalf("Broadcast must be approved with the approver's token and sent: %v %v", fx.bc.approvedBy, fx.bc.sent)
	}
	in := fx.bc.created[0]
	content := in["content"].([]map[string]any)[0]
	if content["email_body"] != text || in["priority"] != "warning" || in["cap"].(map[string]any)["severity"] != "severe" {
		t.Fatalf("broadcast input: %v", in)
	}

	ds := fx.must(200, "GET", "/v1/notices/"+id+"/deliveries", viewerTok, nil)["deliveries"].([]any)
	for _, x := range ds {
		d := x.(map[string]any)
		switch d["channel"] {
		case "aftn":
			if d["status"] != "sent" || d["reason"] != "gateway_stub" || d["address"] != "ZZZZZQZX" {
				t.Fatalf("aftn delivery: %v", d)
			}
		case "email":
			if d["status"] != "queued" || d["contact_id"] != "ct-vaac" {
				t.Fatalf("email delivery: %v", d)
			}
		}
	}

	fx.refused(409, "only a draft can be changed", "PUT", "/v1/notices/"+id, reviewerTok, map[string]any{"remarks": "x"})
	fx.refused(409, "only a draft can be deleted", "DELETE", "/v1/notices/"+id, adminTok, nil)
	fx.refused(409, "only a notice awaiting approval", "POST", "/v1/notices/"+id+"/approve", otherTok, nil)

	at := time.Now()
	fx.bc.recipients["bc-1"] = []BroadcastRecipient{{ContactID: "ct-vaac", Channel: "email", Status: "delivered", UpdatedAt: &at, Events: []DeliveryEvent{{At: at, Status: "delivered"}}}}
	fx.must(200, "GET", "/v1/notices/"+id+"/deliveries", viewerTok, nil)
	n = fx.must(200, "GET", "/v1/notices/"+id, viewerTok, nil)
	if d := n["delivery"].(map[string]any); d["delivered"] != 2.0 {
		t.Fatalf("Broadcast's states must be folded in: %v", d)
	}
}

func TestSentNoticeIsFrozenInStorage(t *testing.T) {
	fx := newFixture(t)
	fx.ready(false)
	id := fx.draft(reviewerTok, nil)
	fx.must(200, "POST", "/v1/notices/"+id+"/send", reviewerTok, nil)
	ctx := context.Background()
	err := fx.svc.Store.Write(ctx, func(t tx) (err error) {
		defer func() {
			if v := recover(); v != nil {
				err = v.(storeError)
			}
		}()
		n, _ := getNotice(t, id)
		n.Remarks = "rewritten"
		putNotice(t, n)
		return nil
	})
	if !errors.Is(err, errFrozen) {
		t.Fatalf("updating a sent notice: %v, want it refused", err)
	}
	err = fx.svc.Store.Write(ctx, func(t tx) (err error) {
		defer func() {
			if v := recover(); v != nil {
				err = v.(storeError)
			}
		}()
		t.del(kNotices, id)
		return nil
	})
	if !errors.Is(err, errFrozen) {
		t.Fatalf("deleting a sent notice: %v, want it refused", err)
	}
	err = fx.svc.Store.Write(ctx, func(t tx) (err error) {
		defer func() {
			if v := recover(); v != nil {
				err = v.(storeError)
			}
		}()
		var hs []historyDoc
		t.list(kHistory, query{where: map[string]string{"notice_id": id}}, &hs)
		t.del(kHistory, hs[0].ID)
		return nil
	})
	if !errors.Is(err, errFrozen) {
		t.Fatalf("deleting history: %v, want it refused", err)
	}
	n := fx.must(200, "GET", "/v1/notices/"+id, viewerTok, nil)
	if n["remarks"] != "Unrest continues." {
		t.Fatal("the sent notice changed")
	}
}

func TestDirectSendAndBroadcastApproval(t *testing.T) {
	fx := newFixture(t)
	fx.ready(false)
	id := fx.draft(analystTok, nil)
	fx.refused(409, "two-person rule is off", "POST", "/v1/notices/"+id+"/submit", analystTok, nil)
	fx.must(403, "POST", "/v1/notices/"+id+"/send", analystTok, nil)
	fx.bc.refuseAppr = true
	n := fx.must(200, "POST", "/v1/notices/"+id+"/send", reviewerTok, nil)
	if n["status"] != "sent" || n["submitted_by"] != reviewer || n["approved_by"] != "" {
		t.Fatalf("sent: %v", n)
	}
	ds := fx.must(200, "GET", "/v1/notices/"+id+"/deliveries", viewerTok, nil)["deliveries"].([]any)
	var email map[string]any
	for _, x := range ds {
		if x.(map[string]any)["channel"] == "email" {
			email = x.(map[string]any)
		}
	}
	if email["status"] != "pending" || email["reason"] != "broadcast_approval" {
		t.Fatalf("email awaiting Broadcast's approval: %v", email)
	}
	fx.bc.refuseAppr = false
	r := fx.must(200, "POST", "/v1/notices/"+id+"/deliveries/retry", reviewerTok, nil)
	if r["retried"] != 1.0 || len(fx.bc.created) != 1 || len(fx.bc.sent) != 1 {
		t.Fatalf("retry reuses the broadcast: %v created %d sent %d", r, len(fx.bc.created), len(fx.bc.sent))
	}
	fx.refused(409, "nothing to retry", "POST", "/v1/notices/"+id+"/deliveries/retry", reviewerTok, nil)
}

func TestDeliveryFailures(t *testing.T) {
	fx := newFixture(t)
	fx.ready(false)
	fx.settings(func(s map[string]any) {
		s["two_person_rule"] = false
		s["aftn"] = map[string]any{"enabled": false, "originator": "", "priority": "FF"}
	})
	fx.must(201, "POST", "/v1/recipients", adminTok, map[string]any{"display_name": "No contact", "kind": "airline", "channel": "email", "address": "ops@nocontact.example.org"})
	fx.bc.approval = false
	id := fx.draft(reviewerTok, nil)
	fx.must(200, "POST", "/v1/notices/"+id+"/send", reviewerTok, nil)
	got := map[string]string{}
	for _, x := range fx.must(200, "GET", "/v1/notices/"+id+"/deliveries", viewerTok, nil)["deliveries"].([]any) {
		d := x.(map[string]any)
		got[d["address"].(string)] = d["status"].(string) + "/" + d["reason"].(string)
	}
	want := map[string]string{"ZZZZZQZX": "failed/aftn_disabled", "ops@nocontact.example.org": "failed/no_contact", "vaac@vaac.example.org": "queued/"}
	for k, v := range want {
		if got[k] != v {
			t.Fatalf("deliveries: %v, want %v", got, want)
		}
	}
	fx.bc.down = true
	id2 := fx.draft(reviewerTok, nil)
	fx.must(200, "POST", "/v1/notices/"+id2+"/send", reviewerTok, nil)
	for _, x := range fx.must(200, "GET", "/v1/notices/"+id2+"/deliveries", viewerTok, nil)["deliveries"].([]any) {
		d := x.(map[string]any)
		if d["channel"] == "email" && !strings.HasPrefix(d["reason"].(string), "broadcast_unavailable") {
			t.Fatalf("Broadcast down: %v", d)
		}
	}
}

func TestCorrections(t *testing.T) {
	fx := newFixture(t)
	fx.ready(false)
	id := fx.draft(reviewerTok, func(b map[string]any) {
		b["activity"], b["onset_kind"], b["onset_at"], b["duration_kind"] = "eruption_ongoing", "time", "2026-12-05T08:30:00Z", "ongoing_cons"
		b["cloud_kind"], b["cloud_height_m"], b["height_source"], b["movement"], b["current_code"] = "height", 6000.0, "GND OBSERVER", "SW", "red"
	})
	fx.refused(409, "only a sent notice can be corrected", "POST", "/v1/notices/"+id+"/correct", reviewerTok, nil)
	fx.must(200, "POST", "/v1/notices/"+id+"/send", reviewerTok, nil)
	c := fx.must(201, "POST", "/v1/notices/"+id+"/correct", analystTok, nil)
	if c["corrects"] != id || c["status"] != "draft" || !strings.HasPrefix(c["remarks"].(string), "CORRECTS VONA 2026/1.") || c["cloud_height_m"] != 6000.0 {
		t.Fatalf("correction draft: %v", c)
	}
	again := fx.must(200, "POST", "/v1/notices/"+id+"/correct", analystTok, nil)
	if again["id"] != c["id"] {
		t.Fatal("an open correction is reused")
	}
	fx.must(200, "PUT", "/v1/notices/"+c["id"].(string), analystTok, map[string]any{"cloud_height_m": 7500.0})
	sent := fx.must(200, "POST", "/v1/notices/"+c["id"].(string)+"/send", reviewerTok, nil)
	if sent["number"] != "2026/2" || sent["previous_code"] != "red" {
		t.Fatalf("correction: %v %v", sent["number"], sent["previous_code"])
	}
	old := fx.must(200, "GET", "/v1/notices/"+id, viewerTok, nil)
	if old["corrected_by"] != c["id"] || old["cloud_height_m"] != 6000.0 {
		t.Fatalf("the corrected notice is kept as sent and points at its correction: %v", old)
	}
	fx.refused(409, "already corrected by 2026/2", "POST", "/v1/notices/"+id+"/correct", analystTok, nil)
}

func TestNumberingAndState(t *testing.T) {
	fx := newFixture(t)
	fx.ready(false)
	fx.settings(func(s map[string]any) {
		s["two_person_rule"] = false
		s["numbering"] = map[string]any{"carry_over": []any{map[string]any{"volcano": "testvolcano", "year": 2026, "last_number": 41}}}
	})
	send := func(change func(b map[string]any)) map[string]any {
		id := fx.draft(reviewerTok, change)
		fx.clock = fx.clock.Add(time.Hour)
		return fx.must(200, "POST", "/v1/notices/"+id+"/send", reviewerTok, nil)
	}
	a := send(func(b map[string]any) { b["current_code"] = "yellow" })
	ex := send(func(b map[string]any) {
		b["status_indicator"] = "EXER"
		b["current_code"] = "red"
		b["activity"] = "unknown"
	})
	b := send(nil)
	other := send(func(b map[string]any) { b["volcano"] = "othervolcano" })
	if a["number"] != "2026/42" || ex["number"] != "2026/1" || b["number"] != "2026/43" || other["number"] != "2026/1" {
		t.Fatalf("numbers: %v %v %v %v", a["number"], ex["number"], b["number"], other["number"])
	}
	if b["previous_code"] != "yellow" || !strings.HasPrefix(ex["text"].(string), "VONA\nSTATUS: EXER\n") {
		t.Fatalf("previous code %v; exercise text %q", b["previous_code"], ex["text"])
	}
	var states struct{ Volcanoes []VolcanoState }
	fx.do("GET", "/v1/volcanoes", viewerTok, nil, &states)
	if len(states.Volcanoes) != 2 {
		t.Fatalf("states: %+v", states)
	}
	st := states.Volcanoes[1]
	if st.Volcano != "testvolcano" || st.ColourCode != "orange" || str(st.PreviousCode) != "yellow" || len(st.History) != 2 || st.LastNotice.Number != "2026/43" {
		t.Fatalf("state: %+v", st)
	}
	if st.Due.State != "ok" || st.Due.DueAt.Sub(st.LastNotice.SentAt) != 7*24*time.Hour {
		t.Fatalf("due: %+v", st.Due)
	}
	fx.clock = fx.clock.Add(7 * 24 * time.Hour)
	fx.do("GET", "/v1/volcanoes", viewerTok, nil, &states)
	if states.Volcanoes[1].Due.State != "overdue" {
		t.Fatalf("overdue: %+v", states.Volcanoes[1].Due)
	}
	var list struct{ Notices []map[string]any }
	fx.do("GET", "/v1/notices?volcano=testvolcano&code=orange", viewerTok, nil, &list)
	if len(list.Notices) != 1 {
		t.Fatalf("filtered list: %d", len(list.Notices))
	}
	fx.do("GET", "/v1/notices?q=exer", viewerTok, nil, &list)
	if len(list.Notices) != 1 || list.Notices[0]["status_indicator"] != "EXER" {
		t.Fatalf("search: %d", len(list.Notices))
	}
	fx.refused(422, "status is not valid", "GET", "/v1/notices?status=bogus", viewerTok, nil)
}

func TestValidation(t *testing.T) {
	fx := newFixture(t)
	fx.settings(func(s map[string]any) { s["two_person_rule"] = false })
	fx.refused(422, "volcano is required", "POST", "/v1/notices", analystTok, map[string]any{})
	fx.refused(422, "current_code must be one of", "POST", "/v1/notices", analystTok, noticeBody(func(b map[string]any) { b["current_code"] = "purple" }))
	fx.refused(422, "lat must be a number or null", "POST", "/v1/notices", analystTok, noticeBody(func(b map[string]any) { b["lat"] = "south" }))
	fx.refused(400, "JSON object", "POST", "/v1/notices", analystTok, "[1]")
	id := fx.draft(reviewerTok, func(b map[string]any) {
		b["cloud_kind"], b["cloud_height_m"], b["height_source"], b["movement"] = "height", 5000.0, "GND", "W"
	})
	fx.refused(422, "cloud_kind (cloudNeedsEruption)", "POST", "/v1/notices/"+id+"/send", reviewerTok, nil)
	fx.must(200, "PUT", "/v1/notices/"+id, reviewerTok, map[string]any{"cloud_kind": "none", "movement": "no_cloud", "height_source": ""})
	fx.refused(422, "no active recipients", "POST", "/v1/notices/"+id+"/send", reviewerTok, nil)
	fx.must(204, "DELETE", "/v1/notices/"+id, reviewerTok, nil)
	fx.must(404, "GET", "/v1/notices/"+id, viewerTok, nil)
	fx.refused(422, "observation obs-nope does not exist", "POST", "/v1/notices", analystTok, noticeBody(func(b map[string]any) { b["observation_ids"] = []any{"obs-nope"} }))
}

func TestObservations(t *testing.T) {
	fx := newFixture(t)
	fx.ready(true)
	body := map[string]any{"volcano": "testvolcano", "observed_at": "2026-12-05T08:00:00Z", "height_m": 4500.0, "direction": "SW", "source": "camera", "colour": "grey",
		"frames": []any{map[string]any{"sid": "cam1", "sha256": "abc", "start": "2026-12-05T08:00:00Z", "station": "CAM1"}}}
	o := fx.must(201, "POST", "/v1/observations", analystTok, body)
	oid := o["id"].(string)
	if o["name"] != "//aviation.openkaldera.org/observations/"+oid || o["created_by"] != analyst {
		t.Fatalf("observation: %v", o)
	}
	fx.refused(422, "observed_at is in the future", "POST", "/v1/observations", analystTok, map[string]any{"volcano": "testvolcano", "observed_at": "2026-12-06T08:00:00Z"})
	fx.refused(422, "height_m must be between", "POST", "/v1/observations", analystTok, map[string]any{"volcano": "testvolcano", "observed_at": "2026-12-05T08:00:00Z", "height_m": 50000.0})
	fx.refused(422, "direction must be one of", "POST", "/v1/observations", analystTok, map[string]any{"volcano": "testvolcano", "observed_at": "2026-12-05T08:00:00Z", "direction": "UP"})
	body["notes"] = "Updated"
	if fx.must(200, "PUT", "/v1/observations/"+oid, analystTok, body)["notes"] != "Updated" {
		t.Fatal("update")
	}
	var list struct{ Observations []map[string]any }
	fx.do("GET", "/v1/observations?volcano=testvolcano&from=2026-12-05T00:00:00Z", viewerTok, nil, &list)
	if len(list.Observations) != 1 {
		t.Fatalf("list: %d", len(list.Observations))
	}
	draft := fx.draft(analystTok, func(b map[string]any) { b["observation_ids"] = []any{oid} })
	cited := fx.draft(analystTok, func(b map[string]any) { b["observation_ids"] = []any{oid} })
	fx.must(200, "POST", "/v1/notices/"+cited+"/submit", analystTok, nil)
	fx.refused(409, "cites this observation", "DELETE", "/v1/observations/"+oid, analystTok, nil)
	fx.must(200, "POST", "/v1/notices/"+cited+"/return", reviewerTok, map[string]any{"comment": "no"})
	fx.must(204, "DELETE", "/v1/notices/"+cited, analystTok, nil)
	fx.must(204, "DELETE", "/v1/observations/"+oid, analystTok, nil)
	if ids := fx.must(200, "GET", "/v1/notices/"+draft, viewerTok, nil)["observation_ids"].([]any); len(ids) != 0 {
		t.Fatalf("a draft's citation goes with the observation: %v", ids)
	}
}

func TestRecipientsAndSettings(t *testing.T) {
	fx := newFixture(t)
	s := fx.must(200, "GET", "/v1/settings", adminTok, nil)
	if s["two_person_rule"] != true || s["svo"] != "" || s["updated_at"] != nil {
		t.Fatalf("defaults: %v", s)
	}
	fx.ready(true)
	fx.refused(409, "already a recipient", "POST", "/v1/recipients", adminTok, map[string]any{"display_name": "Dup", "kind": "vaac", "channel": "email", "address": "VAAC@vaac.example.org"})
	fx.refused(422, "8 letters", "POST", "/v1/recipients", adminTok, map[string]any{"display_name": "Bad", "kind": "acc", "channel": "aftn", "address": "ZZZZ"})
	fx.refused(422, "kind must be one of", "POST", "/v1/recipients", adminTok, map[string]any{"display_name": "Bad", "kind": "pilot", "channel": "email", "address": "a@b.example"})
	var list struct{ Recipients []map[string]any }
	fx.do("GET", "/v1/recipients", analystTok, nil, &list)
	if len(list.Recipients) != 2 {
		t.Fatalf("recipients: %v", list)
	}
	id := list.Recipients[0]["id"].(string)
	r := fx.must(200, "PUT", "/v1/recipients/"+id, adminTok, map[string]any{"display_name": "Renamed", "kind": "acc", "channel": "aftn", "address": "ZZZZZQZX", "active": false})
	if r["active"] != false || r["display_name"] != "Renamed" {
		t.Fatalf("update: %v", r)
	}
	fx.must(204, "DELETE", "/v1/recipients/"+id, adminTok, nil)
	fx.must(404, "DELETE", "/v1/recipients/"+id, adminTok, nil)

	bad := func(change func(s map[string]any), msg string) {
		t.Helper()
		s := map[string]any{"svo": "X", "contacts": "Y", "cloud_unit": "M", "elev_unit": "M", "broadcast_priority": "warning",
			"reissue": map[string]any{"yellow_days": 14}, "aftn": map[string]any{"enabled": false}}
		change(s)
		fx.refused(422, msg, "PUT", "/v1/settings", adminTok, s)
	}
	bad(func(s map[string]any) { s["svo"] = "" }, "svo is required")
	bad(func(s map[string]any) { s["reissue"] = map[string]any{"yellow_days": 0} }, "reissue.yellow_days must be a whole number")
	bad(func(s map[string]any) { s["aftn"] = map[string]any{"enabled": true, "originator": "x"} }, "aftn.originator")
	bad(func(s map[string]any) { s["broadcast_priority"] = "loud" }, "broadcast_priority")
	bad(func(s map[string]any) {
		s["numbering"] = map[string]any{"carry_over": []any{map[string]any{"volcano": "v"}}}
	}, "carry_over")
	s = fx.must(200, "GET", "/v1/settings", adminTok, nil)
	if s["updated_by"] != admin || s["svo"] != "TEST OBSERVATORY" {
		t.Fatalf("settings: %v", s)
	}
}

func TestSeedIsIdempotent(t *testing.T) {
	svc := &Service{Store: NewMemoryStore()}
	v := SeedVolcano{ID: "testvolcano", Name: "TEST", Number: "999999", Area: "TESTLAND", Lat: -7.5, Lon: 100.4, ElevationM: 2930}
	n1, err := svc.Seed(context.Background(), v)
	if err != nil || n1 == 0 {
		t.Fatal(n1, err)
	}
	n2, err := svc.Seed(context.Background(), v)
	if err != nil || n2 != 0 {
		t.Fatalf("second seed added %d: %v", n2, err)
	}
	_ = svc.Store.Read(context.Background(), func(t2 tx) error {
		all := allNotices(t2, nil)
		pending := 0
		for _, n := range all {
			if n.Status == "pending_approval" {
				pending++
			}
			if n.Status == "sent" && (n.Text == nil || !strings.Contains(*n.Text, "SVO: SAMPLE VOLCANO OBSERVATORY")) {
				t.Errorf("sample notice %s text", n.ID)
			}
		}
		if len(all) != 17 || pending != 1 {
			t.Errorf("seeded %d notices, %d pending", len(all), pending)
		}
		return nil
	})
}
