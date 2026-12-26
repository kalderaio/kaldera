package aviation

import (
	"fmt"
	"math"
	"net/http"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/apierr"
)

var noticeStatuses = []string{"draft", "pending_approval", "sent"}

func (s *Service) noticeRoutes(mux *http.ServeMux) {
	const (
		list    = "aviation.notices.list"
		create  = "aviation.notices.create"
		approve = "aviation.notices.approve"
		send    = "aviation.notices.send"
	)
	s.handle(mux, "GET /v1/volcanoes", list, func(c *call) {
		c.read(func(t tx) {
			c.Reply(200, map[string]any{"volcanoes": volcanoStates(t, c.Now)})
		})
	})
	s.handle(mux, "GET /v1/notices", list, listNotices)
	s.handle(mux, "POST /v1/notices", create, createNotice)
	s.handle(mux, "GET /v1/notices/{id}", list, func(c *call) {
		c.read(func(t tx) { c.Reply(200, c.out(t, mustNotice(t, c.Path("id")))) })
	})
	s.handle(mux, "PUT /v1/notices/{id}", create, updateNotice)
	s.handle(mux, "DELETE /v1/notices/{id}", create, func(c *call) {
		id := c.Path("id")
		c.write(func(t tx) {
			if mustNotice(t, id).Status != "draft" {
				api.Refuse(apierr.AviationNotDraft, "only a draft can be deleted: submitted and sent notices are kept")
			}
			t.Del(kNotices, id)
			c.history(t, id, "deleted", "")
		})
		c.Audit("delete notice", nameOf("vona", id))
		c.Reply(204, nil)
	})
	s.handle(mux, "POST /v1/notices/{id}/submit", create, submitNotice)
	s.handle(mux, "POST /v1/notices/{id}/return", approve, returnNotice)
	s.handle(mux, "POST /v1/notices/{id}/approve", approve, approveNotice)
	s.handle(mux, "POST /v1/notices/{id}/send", send, sendNotice)
	s.handle(mux, "POST /v1/notices/{id}/correct", create, correctNotice)
	s.handle(mux, "GET /v1/notices/{id}/deliveries", list, listDeliveries)
	s.handle(mux, "POST /v1/notices/{id}/deliveries/retry", send, retryDeliveries)
}

func mustNotice(t tx, id string) *Notice {
	n, ok := getNotice(t, id)
	if !ok {
		api.NotFound("notice", id)
	}
	return n
}

func deliveryTotals(ds []*Delivery) *DeliveryTotals {
	if len(ds) == 0 {
		return nil
	}
	out := &DeliveryTotals{Total: len(ds)}
	for _, d := range ds {
		switch {
		case d.Status == "delivered" || d.Status == "read" || (d.Channel == "aftn" && d.Status == "sent"):
			out.Delivered++
		case d.Status == "failed" || d.Status == "excluded":
			out.Failed++
		case d.Status == "pending" || d.Status == "queued" || (d.Channel == "email" && d.Status == "sent"):
			out.Pending++
		}
	}
	return out
}

func (c *call) out(t tx, n *Notice) noticeOut {
	o := noticeOut{Name: nameOf("vona", n.ID), Notice: n, History: historyOf(t, n.ID)}
	if n.Status == "sent" {
		for _, x := range allNotices(t, map[string]string{"corrects": n.ID, "status": "sent"}) {
			id := x.ID
			o.CorrectedBy = &id
		}
		ds := deliveriesOf(t, n.ID)
		o.Delivery = deliveryTotals(ds)
		for _, d := range ds {
			if d.BroadcastID != nil {
				o.BroadcastID = d.BroadcastID
				break
			}
		}
	}
	if o.ObservationIDs == nil {
		o.ObservationIDs = []string{}
	}
	return o
}

func sortTime(n *Notice) time.Time {
	if n.IssuedAt != nil {
		return *n.IssuedAt
	}
	return n.UpdatedAt
}

func byTimeDesc(ns []*Notice) {
	sort.SliceStable(ns, func(i, j int) bool { return sortTime(ns[i]).After(sortTime(ns[j])) })
}

// operational are a volcano's sent notices that are neither tests nor exercises, oldest first.
func operational(all []*Notice, volcano string) []*Notice {
	var out []*Notice
	for _, n := range all {
		if n.Volcano == volcano && n.Status == "sent" && n.StatusIndicator == "" {
			out = append(out, n)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return sortTime(out[i]).Before(sortTime(out[j])) })
	return out
}

func volcanoStates(t tx, now time.Time) []VolcanoState {
	all := allNotices(t, nil)
	settings := getSettings(t)
	var volcanoes []string
	for _, n := range all {
		if !slices.Contains(volcanoes, n.Volcano) {
			volcanoes = append(volcanoes, n.Volcano)
		}
	}
	sort.Strings(volcanoes)
	out := []VolcanoState{}
	for _, v := range volcanoes {
		ops := operational(all, v)
		st := VolcanoState{Volcano: v, ColourCode: "unassigned", History: []CodeTimeEntry{}}
		for _, n := range ops {
			if len(st.History) == 0 || st.History[len(st.History)-1].Code != n.CurrentCode {
				st.History = append(st.History, CodeTimeEntry{Code: n.CurrentCode, Since: *n.IssuedAt, NoticeID: n.ID})
			}
		}
		var last *Notice
		if len(ops) > 0 {
			last = ops[len(ops)-1]
			st.ColourCode, st.PreviousCode = last.CurrentCode, last.PreviousCode
			since := st.History[len(st.History)-1].Since
			st.Since = &since
			ln := &LastNotice{ID: last.ID, Number: str(last.Number), SentAt: *last.SentAt, CurrentCode: last.CurrentCode, Activity: last.Activity,
				CloudRef: last.CloudRef, Movement: last.Movement}
			if last.CloudKind == "height" {
				ln.CloudHeightM = last.CloudHeightM
			}
			st.LastNotice = ln
		}
		var open []*Notice
		for _, n := range all {
			if n.Volcano == v && n.Status != "sent" {
				open = append(open, n)
			}
		}
		byTimeDesc(open)
		if len(open) > 0 {
			st.Open = &OpenNotice{ID: open[0].ID, Status: open[0].Status}
		}
		st.Due = due(last, settings.Reissue, now)
		out = append(out, st)
	}
	return out
}

func listNotices(c *call) {
	q := c.R.URL.Query()
	volcano, status, code := q.Get("volcano"), q.Get("status"), q.Get("code")
	text := strings.ToLower(strings.TrimSpace(q.Get("q")))
	if status != "" && !slices.Contains(noticeStatuses, status) {
		api.BadField("status", "status is not valid")
	}
	from, to := queryTime(q.Get("from"), "from"), queryTime(q.Get("to"), "to")
	c.read(func(t tx) {
		where := map[string]string{}
		if volcano != "" {
			where["volcano"] = volcano
		}
		if status != "" {
			where["status"] = status
		}
		ns := allNotices(t, where)
		out := []noticeOut{}
		byTimeDesc(ns)
		for _, n := range ns {
			at := sortTime(n)
			if (code != "" && n.CurrentCode != code) || (from != nil && at.Before(*from)) || (to != nil && !at.Before(*to)) {
				continue
			}
			if text != "" && !slices.ContainsFunc([]string{str(n.Number), n.VolcanoName, n.Remarks, str(n.Text), str(n.Subject)}, func(s string) bool {
				return strings.Contains(strings.ToLower(s), text)
			}) {
				continue
			}
			out = append(out, c.out(t, n))
		}
		c.Reply(200, map[string]any{"notices": out})
	})
}

func queryTime(v, key string) *time.Time {
	if v == "" {
		return nil
	}
	t, err := time.Parse(time.RFC3339, v)
	if err != nil {
		api.BadField(key, "%s must be a date-time", key)
	}
	return &t
}

// Body readers for the notice's elements: a present element must have the right type and value.

func optNumber(b map[string]any, key string, dst **float64) {
	v, ok := b[key]
	if !ok {
		return
	}
	if v == nil {
		*dst = nil
		return
	}
	f, isNum := v.(float64)
	if !isNum || math.IsNaN(f) || math.IsInf(f, 0) {
		api.BadField(key, "%s must be a number or null", key)
	}
	*dst = &f
}

func optTime(b map[string]any, key string, dst **time.Time) {
	v, ok := b[key]
	if !ok {
		return
	}
	if v == nil {
		*dst = nil
		return
	}
	s, isStr := v.(string)
	t, err := time.Parse(time.RFC3339, s)
	if !isStr || err != nil {
		api.BadField(key, "%s must be a date-time or null", key)
	}
	t = t.UTC()
	*dst = &t
}

func optString(b map[string]any, key string, dst *string, values []string) {
	v, ok := b[key]
	if !ok {
		return
	}
	s, isStr := v.(string)
	if !isStr {
		api.BadField(key, "%s must be a string", key)
	}
	if values != nil && !slices.Contains(values, s) {
		shown := strings.Join(values, ", ")
		if values[0] == "" {
			shown = `"", ` + strings.Join(values[1:], ", ")
		}
		api.BadField(key, "%s must be one of %s", key, shown)
	}
	if utf8Len(s) > 2000 {
		api.BadField(key, "%s is too long", key)
	}
	*dst = s
}

func utf8Len(s string) int { return len([]rune(s)) }

func optBool(b map[string]any, key string, dst *bool) {
	v, ok := b[key]
	if !ok {
		return
	}
	x, isBool := v.(bool)
	if !isBool {
		api.BadField(key, "%s must be a boolean", key)
	}
	*dst = x
}

// parseFields applies the elements a body sets over base.
func parseFields(b map[string]any, base Fields) Fields {
	f := base
	optString(b, "volcano", &f.Volcano, nil)
	optString(b, "status_indicator", &f.StatusIndicator, indicators)
	optString(b, "volcano_name", &f.VolcanoName, nil)
	optString(b, "volcano_number", &f.VolcanoNumber, nil)
	optNumber(b, "lat", &f.Lat)
	optNumber(b, "lon", &f.Lon)
	optString(b, "area", &f.Area, nil)
	optNumber(b, "source_elev_m", &f.SourceElevM)
	optString(b, "source_elev_unit", &f.SourceElevUnit, elevUnits)
	optString(b, "current_code", &f.CurrentCode, codesOrNil)
	optString(b, "svo", &f.SVO, nil)
	optString(b, "activity", &f.Activity, activities)
	optTime(b, "last_emission_at", &f.LastEmissionAt)
	optString(b, "onset_kind", &f.OnsetKind, onsetKinds)
	optTime(b, "onset_at", &f.OnsetAt)
	optString(b, "duration_kind", &f.DurationKind, durationKinds)
	optNumber(b, "duration_value", &f.DurationValue)
	optString(b, "cloud_kind", &f.CloudKind, cloudKinds)
	optNumber(b, "cloud_height_m", &f.CloudHeightM)
	optString(b, "cloud_unit", &f.CloudUnit, heightUnits)
	optString(b, "cloud_ref", &f.CloudRef, heightRefs)
	optBool(b, "cloud_above", &f.CloudAbove)
	optString(b, "height_source", &f.HeightSource, nil)
	optString(b, "movement", &f.Movement, movements)
	optString(b, "contacts", &f.Contacts, nil)
	optString(b, "remarks", &f.Remarks, nil)
	optString(b, "next_kind", &f.NextKind, nextKinds)
	optTime(b, "next_at", &f.NextAt)
	if f.Volcano == "" {
		api.Required("volcano")
	}
	return f
}

func observationIDs(t tx, b map[string]any, fallback []string) []string {
	v, ok := b["observation_ids"]
	if !ok {
		return fallback
	}
	arr, isArr := v.([]any)
	if !isArr {
		api.BadField("observation_ids", "observation_ids must be a list of ids")
	}
	out := []string{}
	for _, x := range arr {
		id, isStr := x.(string)
		if !isStr {
			api.BadField("observation_ids", "observation_ids must be a list of ids")
		}
		if _, ok := getObservation(t, id); !ok {
			api.BadField("observation_ids", "observation %s does not exist", id)
		}
		if !slices.Contains(out, id) {
			out = append(out, id)
		}
	}
	return out
}

func createNotice(c *call) {
	b := c.Object(false)
	var n *Notice
	c.write(func(t tx) {
		s := getSettings(t)
		base := emptyFields()
		base.Contacts, base.SVO, base.CloudUnit, base.SourceElevUnit = s.Contacts, s.SVO, s.CloudUnit, s.ElevUnit
		n = &Notice{ID: api.NewID("vona"), Status: "draft", Fields: parseFields(b, base), ObservationIDs: observationIDs(t, b, []string{}),
			CreatedAt: c.Now, CreatedBy: c.Actor, UpdatedAt: c.Now}
		putNotice(t, n)
		c.history(t, n.ID, "created", "")
	})
	c.Audit("create notice", nameOf("vona", n.ID), "volcano", n.Volcano)
	c.read(func(t tx) { c.Reply(201, c.out(t, n)) })
}

func updateNotice(c *call) {
	b := c.Object(false)
	var n *Notice
	c.write(func(t tx) {
		n = mustNotice(t, c.Path("id"))
		if n.Status != "draft" {
			api.Refuse(apierr.AviationNotDraft, "only a draft can be changed: a notice is fixed once submitted or sent")
		}
		volcano := n.Volcano
		n.Fields = parseFields(b, n.Fields)
		n.Volcano = volcano
		n.ObservationIDs = observationIDs(t, b, n.ObservationIDs)
		n.UpdatedAt = c.Now
		putNotice(t, n)
		if h := historyOf(t, n.ID); len(h) == 0 || h[len(h)-1].Action != "edited" {
			c.history(t, n.ID, "edited", "")
		}
	})
	c.Audit("update notice", nameOf("vona", n.ID))
	c.read(func(t tx) { c.Reply(200, c.out(t, n)) })
}

func checkIssuable(t tx, n *Notice, now time.Time) {
	if errs := errorsOf(validate(&n.Fields, now, false)); len(errs) > 0 {
		parts := make([]string, len(errs))
		for i, p := range errs {
			parts[i] = fmt.Sprintf("%s (%s)", p.Field, p.Code)
		}
		api.Refuse(apierr.AviationIncomplete, "the notice breaks a rule: %s", strings.Join(parts, ", "))
	}
	if !slices.ContainsFunc(allRecipients(t), func(r *Recipient) bool { return r.Active }) {
		api.Refuse(apierr.AviationNoRecipients, "no active recipients: add one in the settings")
	}
}

// assignIssue fixes the time of origin, the number, the previous code and the text, so what is approved is what
// is sent.
func assignIssue(t tx, n *Notice, now time.Time) {
	all := allNotices(t, map[string]string{"volcano": n.Volcano})
	year := now.Year()
	carried := 0
	for _, co := range getSettings(t).Numbering.CarryOver {
		if co.Volcano == n.Volcano && co.Year == year {
			carried = co.LastNumber
		}
	}
	previous := "unassigned"
	if ops := operational(all, n.Volcano); len(ops) > 0 {
		previous = ops[len(ops)-1].CurrentCode
	}
	number := nextNumber(all, n, year, carried)
	text := render(&n.Fields, issue{At: now, Number: number, PreviousCode: previous})
	subj := subject(&n.Fields, number)
	n.IssuedAt, n.Number, n.PreviousCode, n.Text, n.Subject = &now, &number, &previous, &text, &subj
}

func clearIssue(n *Notice) {
	n.IssuedAt, n.Number, n.PreviousCode, n.Text, n.Subject = nil, nil, nil, nil, nil
}

func submitNotice(c *call) {
	var n *Notice
	c.write(func(t tx) {
		if !getSettings(t).TwoPersonRule {
			api.Refuse(apierr.AviationApprovalOff, "the two-person rule is off: send the notice directly")
		}
		n = mustNotice(t, c.Path("id"))
		if n.Status != "draft" {
			api.Refuse(apierr.AviationNotDraft, "only a draft can be submitted")
		}
		if len(allNotices(t, map[string]string{"volcano": n.Volcano, "status": "pending_approval"})) > 0 {
			api.Refuse(apierr.AviationAnotherAwaitingApproval, "another notice for this volcano is awaiting approval")
		}
		checkIssuable(t, n, c.Now)
		assignIssue(t, n, c.Now)
		n.Status, n.SubmittedBy, n.ReturnComment, n.UpdatedAt = "pending_approval", c.Actor, "", c.Now
		putNotice(t, n)
		c.history(t, n.ID, "submitted", "")
	})
	c.Audit("submit notice", nameOf("vona", n.ID), "number", str(n.Number))
	c.read(func(t tx) { c.Reply(200, c.out(t, n)) })
}

func returnNotice(c *call) {
	b := c.Object(true)
	comment, _ := b["comment"].(string)
	comment = strings.TrimSpace(comment)
	var n *Notice
	c.write(func(t tx) {
		n = mustNotice(t, c.Path("id"))
		if n.Status != "pending_approval" {
			api.Refuse(apierr.AviationNotAwaitingApproval, "only a notice awaiting approval can be returned")
		}
		if n.SubmittedBy == c.Actor {
			api.Refuse(apierr.AviationTwoPersonRule, "the person who submitted a notice cannot review it")
		}
		if comment == "" {
			api.Missing("comment", "say what to change")
		}
		if utf8Len(comment) > 1000 {
			api.BadField("comment", "the comment is limited to 1000 characters")
		}
		clearIssue(n)
		n.Status, n.ReturnComment, n.UpdatedAt = "draft", comment, c.Now
		putNotice(t, n)
		c.history(t, n.ID, "returned", comment)
	})
	c.Audit("return notice", nameOf("vona", n.ID))
	c.read(func(t tx) { c.Reply(200, c.out(t, n)) })
}

// issueNotice marks the notice sent, which freezes it, and records a delivery per active recipient; then it hands
// the notice to each channel and records what each did.
func (c *call) issueNotice(t tx, n *Notice) {
	n.Status, n.SentAt, n.SentBy, n.UpdatedAt = "sent", &c.Now, c.Actor, c.Now
	putNotice(t, n)
	c.history(t, n.ID, "sent", "")
	s := getSettings(t)
	for _, r := range allRecipients(t) {
		if !r.Active {
			continue
		}
		d := &Delivery{NoticeID: n.ID, RecipientID: r.ID, RecipientName: r.DisplayName, Kind: r.Kind, Channel: r.Channel, Address: r.Address, Events: []DeliveryEvent{}}
		d.set("pending", "", false, c.Now)
		if r.Channel == "aftn" {
			c.aftn(d, s)
		}
		putDelivery(t, d)
	}
}

// aftn hands the notice to the AFTN gateway. The gateway is a stub: the delivery is recorded as sent.
func (c *call) aftn(d *Delivery, s *Settings) {
	if s.AFTN.Enabled {
		d.set("queued", "", false, c.Now)
		d.set("sent", "gateway_stub", false, c.Now)
	} else {
		d.set("failed", "aftn_disabled", true, c.Now)
	}
}

// deliverEmail runs after the notice is committed as sent: Broadcast is called outside the transaction.
func (c *call) deliverEmail(id string) {
	var n *Notice
	var rows []*Delivery
	var s *Settings
	recipients := map[string]*Recipient{}
	c.read(func(t tx) {
		n = mustNotice(t, id)
		rows = deliveriesOf(t, id)
		s = getSettings(t)
		for _, r := range allRecipients(t) {
			recipients[r.ID] = r
		}
	})
	retry := map[string]*Recipient{}
	var emails []*Delivery
	for _, d := range rows {
		if d.Channel == "email" && (d.Status == "pending" || d.Retryable || d.Reason == "no_contact") {
			emails = append(emails, d)
			if r, ok := recipients[d.RecipientID]; ok {
				retry[d.RecipientID] = r
			} else {
				retry[d.RecipientID] = &Recipient{ID: d.RecipientID, Address: d.Address, Channel: "email"}
			}
		}
	}
	if len(emails) == 0 {
		return
	}
	c.sendEmail(n, emails, retry, s)
	c.write(func(t tx) {
		for _, d := range emails {
			putDelivery(t, d)
		}
	})
}

func approveNotice(c *call) {
	var n *Notice
	c.write(func(t tx) {
		n = mustNotice(t, c.Path("id"))
		if n.Status != "pending_approval" {
			api.Refuse(apierr.AviationNotAwaitingApproval, "only a notice awaiting approval can be approved")
		}
		if n.SubmittedBy == c.Actor {
			api.Refuse(apierr.AviationTwoPersonRule, "the person who submitted a notice cannot approve it")
		}
		n.ApprovedBy = c.Actor
		c.history(t, n.ID, "approved", "")
		c.issueNotice(t, n)
	})
	c.Audit("approve and send notice", nameOf("vona", n.ID), "number", str(n.Number))
	c.deliverEmail(n.ID)
	c.read(func(t tx) { c.Reply(200, c.out(t, mustNotice(t, n.ID))) })
}

func sendNotice(c *call) {
	var n *Notice
	c.write(func(t tx) {
		if getSettings(t).TwoPersonRule {
			api.Refuse(apierr.AviationApprovalRequired, "the two-person rule is on: submit the notice for approval")
		}
		n = mustNotice(t, c.Path("id"))
		if n.Status != "draft" {
			api.Refuse(apierr.AviationNotDraft, "only a draft can be sent")
		}
		checkIssuable(t, n, c.Now)
		assignIssue(t, n, c.Now)
		n.SubmittedBy = c.Actor
		c.issueNotice(t, n)
	})
	c.Audit("send notice", nameOf("vona", n.ID), "number", str(n.Number))
	c.deliverEmail(n.ID)
	c.read(func(t tx) { c.Reply(200, c.out(t, mustNotice(t, n.ID))) })
}

func correctNotice(c *call) {
	var n *Notice
	created := false
	c.write(func(t tx) {
		old := mustNotice(t, c.Path("id"))
		if old.Status != "sent" {
			api.Refuse(apierr.AviationNotSent, "only a sent notice can be corrected")
		}
		for _, x := range allNotices(t, map[string]string{"corrects": old.ID}) {
			if x.Status == "sent" {
				api.Refuse(apierr.AviationAlreadyCorrected, "already corrected by %s", str(x.Number))
			}
			n = x
		}
		if n != nil {
			return
		}
		f := old.Fields
		f.Remarks = truncate("CORRECTS VONA "+str(old.Number)+". "+old.Remarks, maxRemarks)
		if f.NextAt == nil || !f.NextAt.After(c.Now) {
			f.NextAt, f.NextKind = nil, "conditional"
		}
		corrects := old.ID
		n = &Notice{ID: api.NewID("vona"), Status: "draft", Fields: f, Corrects: &corrects, ObservationIDs: slices.Clone(old.ObservationIDs),
			CreatedAt: c.Now, CreatedBy: c.Actor, UpdatedAt: c.Now}
		if n.ObservationIDs == nil {
			n.ObservationIDs = []string{}
		}
		putNotice(t, n)
		c.history(t, n.ID, "corrected", str(old.Number))
		created = true
	})
	status := 200
	if created {
		status = 201
		c.Audit("correct notice", nameOf("vona", n.ID), "corrects", str(n.Corrects))
	}
	c.read(func(t tx) { c.Reply(status, c.out(t, n)) })
}

func truncate(s string, n int) string {
	r := []rune(strings.TrimSpace(s))
	if len(r) > n {
		r = r[:n]
	}
	return strings.TrimSpace(string(r))
}

func listDeliveries(c *call) {
	id := c.Path("id")
	var rows []*Delivery
	c.read(func(t tx) {
		mustNotice(t, id)
		rows = deliveriesOf(t, id)
	})
	if c.s.syncEmail(c.Ctx(), rows) {
		c.write(func(t tx) {
			for _, d := range rows {
				putDelivery(t, d)
			}
		})
	}
	if rows == nil {
		rows = []*Delivery{}
	}
	c.Reply(200, map[string]any{"deliveries": rows})
}

func retryDeliveries(c *call) {
	id := c.Path("id")
	failed := 0
	c.write(func(t tx) {
		n := mustNotice(t, id)
		if n.Status != "sent" {
			api.Refuse(apierr.AviationNotSent, "only a sent notice has deliveries to retry")
		}
		s := getSettings(t)
		for _, d := range deliveriesOf(t, id) {
			if !d.Retryable && d.Reason != "no_contact" {
				continue
			}
			failed++
			if d.Channel == "aftn" && s.AFTN.Enabled {
				c.aftn(d, s)
				putDelivery(t, d)
			}
		}
		if failed == 0 {
			api.Refuse(apierr.AviationNothingToRetry, "nothing to retry")
		}
		c.history(t, id, "retried", "")
	})
	c.Audit("retry deliveries", nameOf("vona", id), "deliveries", failed)
	c.deliverEmail(id)
	var rows []*Delivery
	c.read(func(t tx) { rows = deliveriesOf(t, id) })
	c.Reply(200, map[string]any{"deliveries": rows, "retried": failed})
}
