package broadcast

import (
	"fmt"
	"maps"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/apierr"
	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

func (s *Service) broadcastRoutes(mux *http.ServeMux) {
	const list, create, approve, send = "broadcast.messages.list", "broadcast.messages.create", "broadcast.messages.approve", "broadcast.messages.send"
	s.handle(mux, "GET /v1/summary", list, func(c *call) {
		c.read(func(t tx) { c.Reply(200, summary(t, c.Now)) })
	})
	s.handle(mux, "POST /v1/audience/preview", create, func(c *call) {
		b := c.decode(false)
		b["content"] = partialContent(b["content"])
		c.read(func(t tx) {
			b["title"] = "preview"
			in := broadcastInput(t, b)
			c.Reply(200, s.preview(t, loadWorld(t), in, c.Now))
		})
	})
	s.handle(mux, "GET /v1/broadcasts", list, func(c *call) {
		c.read(func(t tx) {
			out := []broadcastOut{}
			for _, b := range allBroadcasts(t) {
				out = append(out, broadcastView(b, c.Now))
			}
			c.Reply(200, map[string]any{"broadcasts": out})
		})
	})
	s.handle(mux, "POST /v1/broadcasts", create, func(c *call) {
		body := c.decode(false)
		var b *Broadcast
		c.write(func(t tx) {
			b = broadcastInput(t, body)
			b.ID, b.Phase = api.NewID("bc"), "draft"
			b.CreatedAt, b.CreatedBy, b.UpdatedAt = c.Now, c.Actor, c.Now
			putBroadcast(t, b)
		})
		c.Audit("create broadcast", nameOf("broadcast", b.ID), "priority", b.Priority)
		c.Reply(201, broadcastView(b, c.Now))
	})
	s.handle(mux, "GET /v1/broadcasts/{id}", list, func(c *call) {
		c.read(func(t tx) { c.Reply(200, broadcastView(mustBroadcast(t, c.Path("id")), c.Now)) })
	})
	s.handle(mux, "GET /v1/broadcasts/{id}/recipients", list, func(c *call) {
		c.read(func(t tx) {
			b := mustBroadcast(t, c.Path("id"))
			out := []recipientOut{}
			if b.Phase == "launched" && broadcastStatus(b, c.Now) != "scheduled" {
				for _, r := range recipientsOf(t, b.ID) {
					out = append(out, recipientView(r))
				}
			}
			c.Reply(200, map[string]any{"recipients": out, "excluded": nonNil(b.X.Excluded)})
		})
	})
	s.handle(mux, "PUT /v1/broadcasts/{id}", create, func(c *call) {
		body := c.decode(false)
		var b *Broadcast
		c.write(func(t tx) {
			old := mustBroadcast(t, c.Path("id"))
			if old.Phase == "launched" {
				api.Refuse(apierr.BroadcastAlreadySent, "a broadcast that has been sent or scheduled cannot be changed")
			}
			b = broadcastInput(t, body)
			b.ID, b.Phase, b.CreatedAt, b.CreatedBy, b.UpdatedAt = old.ID, old.Phase, old.CreatedAt, old.CreatedBy, c.Now
			b.SubmittedAt, b.SubmittedBy, b.Review = old.SubmittedAt, old.SubmittedBy, old.Review
			// Any change after submission needs a fresh review.
			if b.Phase != "draft" {
				b.Phase, b.Review, b.SubmittedAt, b.SubmittedBy = "draft", nil, nil, ""
			}
			putBroadcast(t, b)
		})
		c.Audit("update broadcast", nameOf("broadcast", b.ID))
		c.Reply(200, broadcastView(b, c.Now))
	})
	s.handle(mux, "DELETE /v1/broadcasts/{id}", create, func(c *call) {
		id := c.Path("id")
		c.write(func(t tx) {
			if mustBroadcast(t, id).Phase == "launched" {
				api.Refuse(apierr.BroadcastAlreadySent, "a sent or scheduled broadcast is kept: cancel it instead")
			}
			t.Del(kBroadcasts, id)
		})
		c.Audit("delete broadcast", nameOf("broadcast", id))
		c.Reply(204, nil)
	})
	s.handle(mux, "POST /v1/broadcasts/{id}/submit", create, func(c *call) {
		var b *Broadcast
		c.write(func(t tx) {
			b = mustBroadcast(t, c.Path("id"))
			if b.Phase != "draft" {
				api.Refuse(apierr.BroadcastWrongState, "a %s broadcast cannot be submitted", strings.ReplaceAll(b.Phase, "_", " "))
			}
			if !slices.Contains(getSettings(t).ApprovalPriorities, b.Priority) {
				api.Refuse(apierr.BroadcastApprovalNotNeeded, "%s broadcasts do not need approval: send it", b.Priority)
			}
			s.requireSendable(t, b, c.Now, "over_quota")
			b.Phase, b.SubmittedAt, b.SubmittedBy, b.Review = "pending_approval", timePtr(c.Now), c.Actor, nil
			putBroadcast(t, b)
		})
		c.Audit("submit broadcast", nameOf("broadcast", b.ID))
		c.Reply(200, broadcastView(b, c.Now))
	})
	decide := func(decision string) func(c *call) {
		return func(c *call) {
			body := c.decode(true)
			var b *Broadcast
			c.write(func(t tx) {
				b = mustBroadcast(t, c.Path("id"))
				if b.Phase != "pending_approval" {
					api.Refuse(apierr.BroadcastWrongState, "only a broadcast awaiting approval can be decided")
				}
				if b.SubmittedBy == c.Actor {
					api.Refuse(apierr.BroadcastTwoPersonRule, "two-person rule: someone other than the submitter must approve")
				}
				comment := text(body["comment"], "comment", 1000)
				if decision == "rejected" && comment == "" {
					api.Missing("comment", "say why the broadcast is rejected")
				}
				b.Review = &Review{By: c.Actor, At: c.Now, Comment: comment, Decision: decision}
				b.Phase = "draft"
				if decision == "approved" {
					b.Phase = "approved"
				}
				putBroadcast(t, b)
			})
			c.Audit(strings.TrimSuffix(decision, "d")+" broadcast", nameOf("broadcast", b.ID))
			c.Reply(200, broadcastView(b, c.Now))
		}
	}
	s.handle(mux, "POST /v1/broadcasts/{id}/approve", approve, decide("approved"))
	s.handle(mux, "POST /v1/broadcasts/{id}/reject", approve, decide("rejected"))
	s.handle(mux, "POST /v1/broadcasts/{id}/send", send, func(c *call) {
		var b *Broadcast
		c.write(func(t tx) {
			b = mustBroadcast(t, c.Path("id"))
			switch {
			case b.Phase == "launched":
				api.Refuse(apierr.BroadcastAlreadySent, "the broadcast has already been sent or scheduled")
			case b.Phase == "pending_approval":
				api.Refuse(apierr.BroadcastApprovalRequired, "the broadcast is waiting for approval")
			case slices.Contains(getSettings(t).ApprovalPriorities, b.Priority) && b.Phase != "approved":
				api.Refuse(apierr.BroadcastApprovalRequired, "%s broadcasts must be approved before sending", b.Priority)
			}
			s.requireSendable(t, b, c.Now)
			requested := c.Now
			if b.ScheduledAt != nil {
				requested = *b.ScheduledAt
			}
			s.launch(t, b, requested, c.Now, c.Actor)
		})
		c.Audit("send broadcast", nameOf("broadcast", b.ID), "recipients", b.X.Unsettled, "start", b.X.Start)
		c.After(s.wake)
		c.Reply(200, broadcastView(b, c.Now))
	})
	s.handle(mux, "POST /v1/broadcasts/{id}/test", create, func(c *call) {
		body := c.decode(false)
		channel := oneOf(body["channel"], channelKinds, "channel", "")
		to := text(body["to"], "to", 320)
		var b *Broadcast
		var ch *Channel
		var tpl *Template
		c.read(func(t tx) {
			b = mustBroadcast(t, c.Path("id"))
			ch = mustChannel(t, channel)
			if b.TemplateID != nil {
				tpl, _ = get[Template](t, kTemplates, *b.TemplateID)
			}
		})
		if !slices.Contains(b.Channels, channel) {
			api.BadField("channel", "the broadcast does not use %s", channel)
		}
		if !validAddress(channel, to) {
			api.BadField("to", "to is not a valid %s address", channel)
		}
		if ch.Status != "connected" {
			api.Refuse(apierr.BroadcastChannelNotConnected, "the %s channel is not connected", channel)
		}
		v := pickVariant(b.Content, b.LanguageMode, "id")
		if v == nil || !hasChannel(v, channel) {
			api.BadField("channel", "the broadcast has no %s message yet", channel)
		}
		values := map[string]string{"name": "Test", "first_name": "Test"}
		m := renderMessage(b, tpl, v, channel, values)
		res := s.testSend(c.Ctx(), ch, to, m, c.Now)
		c.Audit("test broadcast", nameOf("broadcast", b.ID), "channel", channel, "ok", res.OK)
		c.Reply(200, res)
	})
	s.handle(mux, "POST /v1/broadcasts/{id}/cancel", send, func(c *call) {
		var b *Broadcast
		c.write(func(t tx) {
			b = mustBroadcast(t, c.Path("id"))
			if st := broadcastStatus(b, c.Now); st != "scheduled" && st != "sending" {
				api.Refuse(apierr.BroadcastWrongState, "a %s broadcast cannot be cancelled", st)
			}
			b.CancelledAt, b.CancelledBy = timePtr(c.Now), c.Actor
			for _, r := range all[Recipient](t, kRecipients, docstore.Query{Where: map[string]string{"broadcast_id": b.ID, "state": stWait}}) {
				setStatus(t, b, r, "cancelled", "", c.Now, "")
				r.X.State = stDone
				t.Put(kRecipients, r.ID, r)
			}
			putBroadcast(t, b)
		})
		c.Audit("cancel broadcast", nameOf("broadcast", b.ID))
		c.Reply(200, broadcastView(b, c.Now))
	})
	s.handle(mux, "POST /v1/broadcasts/{id}/retry", send, func(c *call) {
		var b *Broadcast
		retried := 0
		c.write(func(t tx) {
			b = mustBroadcast(t, c.Path("id"))
			if b.Phase != "launched" {
				api.Refuse(apierr.BroadcastWrongState, "only a sent broadcast can be retried")
			}
			var failed []*Recipient
			for _, r := range recipientsOf(t, b.ID) {
				if r.Status == "failed" && r.Retryable {
					failed = append(failed, r)
				}
			}
			if len(failed) == 0 {
				api.Refuse(apierr.BroadcastNothingToRetry, "no failed message can be retried")
			}
			for _, r := range failed {
				if mustChannel(t, r.Channel).Status != "connected" {
					api.Refuse(apierr.BroadcastChannelNotConnected, "the %s channel is not connected", r.Channel)
				}
			}
			for _, r := range failed {
				r.Attempt++
				setStatus(t, b, r, "queued", "", c.Now, "retry")
				r.X.State, r.X.Due, r.X.Sim, r.X.Ref = stWait, c.Now, nil, ""
				t.Put(kRecipients, r.ID, r)
			}
			retried = len(failed)
			b.CancelledAt, b.CancelledBy = nil, ""
			putBroadcast(t, b)
		})
		c.Audit("retry broadcast", nameOf("broadcast", b.ID), "retried", retried)
		c.After(s.wake)
		c.Reply(200, map[string]any{"retried": retried, "broadcast": broadcastView(b, c.Now)})
	})

	s.handle(mux, "GET /v1/replies", list, func(c *call) {
		c.read(func(t tx) {
			out := []replyOut{}
			w := loadWorld(t)
			titles := map[string]string{}
			for _, b := range allBroadcasts(t) {
				titles[b.ID] = b.Title
			}
			for _, r := range allReplies(t) {
				out = append(out, replyView(r, w, titles))
			}
			c.Reply(200, map[string]any{"replies": out})
		})
	})
	s.handle(mux, "PUT /v1/replies/{id}", create, func(c *call) {
		handled, _ := c.decode(false)["handled"].(bool)
		var out replyOut
		c.write(func(t tx) {
			r, ok := get[Reply](t, kReplies, c.Path("id"))
			if !ok {
				api.NotFound("reply", c.Path("id"))
			}
			r.Handled, r.HandledBy, r.HandledAt = handled, "", nil
			if handled {
				r.HandledBy, r.HandledAt = c.Actor, timePtr(c.Now)
			}
			t.Put(kReplies, r.ID, r)
			titles := map[string]string{}
			if b, ok := get[Broadcast](t, kBroadcasts, r.BroadcastID); ok {
				titles[b.ID] = b.Title
			}
			out = replyView(r, loadWorld(t), titles)
		})
		c.Audit("update reply", out.Name, "handled", handled)
		c.Reply(200, out)
	})
}

// partialContent keeps what a preview can use of a message still being written: languages with some text, an email
// with both parts.
func partialContent(v any) any {
	items, ok := v.([]any)
	if !ok {
		return v
	}
	out := []any{}
	for _, x := range items {
		m, ok := x.(map[string]any)
		if !ok {
			return v
		}
		blank := func(k string) bool { s, _ := m[k].(string); return strings.TrimSpace(s) == "" }
		if blank("email_subject") != blank("email_body") {
			m = maps.Clone(m)
			m["email_subject"], m["email_body"] = "", ""
		}
		if blank("email_body") && blank("whatsapp_body") && blank("sms_body") && blank("telegram_body") {
			continue
		}
		out = append(out, m)
	}
	return out
}

func replyView(r *Reply, w *world, titles map[string]string) replyOut {
	name := ""
	if c := w.byID[r.ContactID]; c != nil {
		name = c.DisplayName
	}
	return replyOut{Name: nameOf("broadcast_reply", r.ID), Reply: r, BroadcastTitle: titles[r.BroadcastID], DisplayName: name}
}

func broadcastInput(t tx, b map[string]any) *Broadcast {
	x := &Broadcast{Title: required(b["title"], "title", 200)}
	a, _ := b["audience"].(map[string]any)
	x.Audience = Audience{Groups: strList(a["groups"], "audience.groups"), Organisations: strList(a["organisations"], "audience.organisations"),
		Contacts: strList(a["contacts"], "audience.contacts"), Exclude: strList(a["exclude"], "audience.exclude")}
	for _, g := range x.Audience.Groups {
		if _, ok := get[Group](t, kGroups, g); !ok {
			api.BadField("audience.groups", "audience.groups: %s does not exist", g)
		}
	}
	for _, o := range x.Audience.Organisations {
		if _, ok := get[Organisation](t, kOrgs, o); !ok {
			api.BadField("audience.organisations", "audience.organisations: %s does not exist", o)
		}
	}
	x.Channels = []string{}
	for _, ch := range strList(b["channels"], "channels") {
		x.Channels = append(x.Channels, oneOf(ch, channelKinds, "channels", ""))
	}
	x.Channels = uniq(x.Channels)
	if id := text(b["template_id"], "template_id", 200); id != "" {
		tpl := mustTemplate(t, id)
		x.TemplateID, x.TemplateVersion = &id, &tpl.Version
	}
	x.Content = variantsInput(b["content"], false)
	x.Variables = map[string]string{}
	if vars, ok := b["variables"].(map[string]any); ok {
		for k, v := range vars {
			x.Variables[k] = text(v, "variables."+k, 500)
		}
	}
	if capIn, ok := b["cap"].(map[string]any); ok {
		x.Cap = &Cap{Event: text(capIn["event"], "cap.event", 200),
			Severity:    oneOf(capIn["severity"], []string{"extreme", "severe", "moderate", "minor", "unknown"}, "cap.severity", "unknown"),
			Urgency:     oneOf(capIn["urgency"], []string{"immediate", "expected", "future", "past", "unknown"}, "cap.urgency", "unknown"),
			Certainty:   oneOf(capIn["certainty"], []string{"observed", "likely", "possible", "unlikely", "unknown"}, "cap.certainty", "unknown"),
			Area:        text(capIn["area"], "cap.area", 500),
			Expires:     timeField(capIn["expires"], "cap.expires"),
			Instruction: text(capIn["instruction"], "cap.instruction", 1000)}
	}
	x.ScheduledAt = timeField(b["scheduled_at"], "scheduled_at")
	x.Priority = oneOf(b["priority"], priorities, "priority", "routine")
	x.FallbackSMS, _ = b["fallback_sms"].(bool)
	x.RequestAck, _ = b["request_ack"].(bool)
	x.LanguageMode = oneOf(b["language_mode"], []string{"auto", "id", "en"}, "language_mode", "auto")
	x.Timezone = oneOf(b["timezone"], timezones, "timezone", "Asia/Jakarta")
	return x
}

type Stats struct {
	Total     int `json:"total"`
	Queued    int `json:"queued"`
	Sent      int `json:"sent"`
	Delivered int `json:"delivered"`
	Read      int `json:"read"`
	Failed    int `json:"failed"`
	Cancelled int `json:"cancelled"`
	Excluded  int `json:"excluded"`
}

// add counts n recipients in a status, cumulatively like a funnel: a read message was also sent and delivered.
func (s *Stats) add(status string, n int) {
	s.Total += n
	switch status {
	case "queued":
		s.Queued += n
	case "sent":
		s.Sent += n
	case "delivered":
		s.Sent += n
		s.Delivered += n
	case "read":
		s.Sent += n
		s.Delivered += n
		s.Read += n
	case "failed":
		s.Sent += n
		s.Failed += n
	case "cancelled":
		s.Cancelled += n
	}
}

type broadcastOut struct {
	Name string `json:"name"`
	*Broadcast
	Status         string           `json:"status"`
	Content        []variantOut     `json:"content"`
	Audience       Audience         `json:"audience"`
	HeldUntil      *time.Time       `json:"held_until"`
	RecipientCount int              `json:"recipient_count"`
	Stats          map[string]Stats `json:"stats"`
	Totals         Stats            `json:"totals"`
	Acknowledged   int              `json:"acknowledged"`
	Replies        int              `json:"replies"`
	Phase          *struct{}        `json:"phase,omitempty"`
	X              *struct{}        `json:"x,omitempty"`
}

// broadcastStatus: before sending its phase; scheduled until the start; sending while any recipient has not
// settled; then sent, failed (every message failed) or cancelled.
func broadcastStatus(b *Broadcast, now time.Time) string {
	if b.Phase != "launched" {
		return b.Phase
	}
	cancelled := b.CancelledAt != nil && !b.CancelledAt.After(now)
	if b.X.Start != nil && b.X.Start.After(now) && !cancelled {
		return "scheduled"
	}
	if b.X.Unsettled > 0 {
		return "sending"
	}
	if b.CancelledAt != nil {
		return "cancelled"
	}
	total, failed := 0, 0
	for _, m := range b.X.Counts {
		for st, n := range m {
			total += n
			if st == "failed" {
				failed += n
			}
		}
	}
	if total > 0 && failed == total {
		return "failed"
	}
	return "sent"
}

func broadcastView(b *Broadcast, now time.Time) broadcastOut {
	status := broadcastStatus(b, now)
	stats := map[string]Stats{}
	for _, ch := range b.Channels {
		stats[ch] = Stats{}
	}
	var totals Stats
	if status != "scheduled" {
		for ch, m := range b.X.Counts {
			st := stats[ch]
			for k, n := range m {
				st.add(k, n)
				totals.add(k, n)
			}
			stats[ch] = st
		}
	}
	for _, x := range b.X.Excluded {
		st := stats[x.Channel]
		st.Excluded++
		stats[x.Channel] = st
		totals.Excluded++
	}
	var held *time.Time
	if b.X.Start != nil && b.X.Requested != nil && b.X.Start.Sub(*b.X.Requested) > time.Second {
		held = b.X.Start
	}
	a := b.Audience
	a.Groups, a.Organisations, a.Contacts, a.Exclude = nonNil(a.Groups), nonNil(a.Organisations), nonNil(a.Contacts), nonNil(a.Exclude)
	return broadcastOut{Name: nameOf("broadcast", b.ID), Broadcast: b, Status: status, Content: variantsOut(b.Content), Audience: a, HeldUntil: held,
		RecipientCount: totals.Total, Stats: stats, Totals: totals, Acknowledged: b.X.Acked, Replies: b.X.Replies}
}

type channelReach struct {
	Reachable      int     `json:"reachable"`
	NoAddress      int     `json:"no_address"`
	OptedOut       int     `json:"opted_out"`
	NoOptIn        int     `json:"no_opt_in"`
	Suppressed     int     `json:"suppressed"`
	QuotaRemaining int     `json:"quota_remaining"`
	Messages       int     `json:"messages"`
	Cost           float64 `json:"cost"`
}

type audiencePreview struct {
	Contacts    int                     `json:"contacts"`
	Languages   map[string]int          `json:"languages"`
	Channels    map[string]channelReach `json:"channels"`
	Unreachable int                     `json:"unreachable"`
	Recipients  int                     `json:"recipients"`
	Currency    string                  `json:"currency"`
	Sample      []map[string]string     `json:"sample"`
}

func (s *Service) preview(t tx, w *world, b *Broadcast, now time.Time) audiencePreview {
	people := w.resolve(b.Audience)
	suppressed := suppressedSet(allSuppressions(t))
	out := audiencePreview{Contacts: len(people), Languages: map[string]int{"id": 0, "en": 0}, Channels: map[string]channelReach{}, Sample: []map[string]string{}}
	reached := map[string]bool{}
	for _, kind := range b.Channels {
		ch := mustChannel(t, kind)
		if out.Currency == "" {
			out.Currency = ch.Currency
		}
		r := channelReach{QuotaRemaining: max(0, ch.DailyQuota-s.channelView(ch, now).UsedToday)}
		for _, c := range people {
			switch exclusionFor(c, kind, ch.RequiresOptIn, suppressed) {
			case "no_address":
				r.NoAddress++
			case "opted_out":
				r.OptedOut++
			case "no_opt_in":
				r.NoOptIn++
			case "suppressed":
				r.Suppressed++
			default:
				r.Reachable++
				reached[c.ID] = true
				r.Messages += messagesFor(kind, pickVariant(b.Content, b.LanguageMode, c.Language), withVars(b.Variables, contactValues(c, w.orgName(c))))
			}
		}
		r.Cost = float64(r.Messages) * ch.CostPerMessage
		out.Channels[kind] = r
		out.Recipients += r.Reachable
	}
	for i, c := range people {
		out.Languages[c.Language]++
		if i < 8 {
			out.Sample = append(out.Sample, map[string]string{"id": c.ID, "display_name": c.DisplayName})
		}
	}
	out.Unreachable = len(people) - len(reached)
	return out
}

func withVars(vars, contact map[string]string) map[string]string {
	out := map[string]string{}
	for k, v := range vars {
		out[k] = v
	}
	for k, v := range contact {
		out[k] = v
	}
	return out
}

func needsCap(priority string) bool { return priority == "warning" || priority == "emergency" }

// failedChecks names what stands between a broadcast and sending, in the contract's order of importance.
func (s *Service) failedChecks(t tx, b *Broadcast, now time.Time) []string {
	var out []string
	if len(b.Channels) == 0 {
		out = append(out, "no_channels")
	}
	for _, kind := range b.Channels {
		if mustChannel(t, kind).Status != "connected" {
			out = append(out, fmt.Sprintf("channel_not_connected(%s)", kind))
		}
	}
	langs := []string{b.LanguageMode}
	if b.LanguageMode == "auto" {
		langs = nil
		for _, v := range b.Content {
			langs = append(langs, v.Language)
		}
	}
	find := func(vs []Variant, lang string) *Variant {
		for i := range vs {
			if vs[i].Language == lang {
				return &vs[i]
			}
		}
		return nil
	}
	for _, kind := range b.Channels {
		for _, lang := range langs {
			if v := find(b.Content, lang); v == nil || !hasChannel(v, kind) {
				out = append(out, fmt.Sprintf("missing_content(%s/%s)", kind, lang))
			}
		}
	}
	if slices.Contains(b.Channels, "whatsapp") {
		var tpl *Template
		if b.TemplateID != nil {
			tpl, _ = get[Template](t, kTemplates, *b.TemplateID)
		}
		if tpl == nil {
			out = append(out, "whatsapp_needs_template(whatsapp)")
		} else {
			for _, lang := range langs {
				tv, bv := find(tpl.Variants, lang), find(b.Content, lang)
				switch {
				case tv == nil || tv.WhatsAppStatus != "approved":
					out = append(out, fmt.Sprintf("whatsapp_not_approved(whatsapp/%s)", lang))
				case bv != nil && bv.WhatsAppBody != tv.WhatsAppBody:
					out = append(out, fmt.Sprintf("whatsapp_changed(whatsapp/%s)", lang))
				}
			}
		}
	}
	var used []Variant
	for _, v := range b.Content {
		if slices.Contains(langs, v.Language) {
			used = append(used, v)
		}
	}
	for _, v := range broadcastVariables(used, b.Channels) {
		if strings.TrimSpace(b.Variables[v]) == "" {
			out = append(out, fmt.Sprintf("missing_variable(%s)", v))
		}
	}
	if needsCap(b.Priority) {
		switch c := b.Cap; {
		case c == nil || strings.TrimSpace(c.Event) == "" || strings.TrimSpace(c.Area) == "" || c.Expires == nil:
			out = append(out, "cap_incomplete")
		case !c.Expires.After(now):
			out = append(out, "cap_expired")
		}
	}
	if b.ScheduledAt != nil && b.ScheduledAt.Before(now.Add(-time.Minute)) {
		out = append(out, "schedule_past")
	}
	p := s.preview(t, loadWorld(t), b, now)
	if p.Recipients == 0 {
		out = append(out, "no_recipients")
	}
	if b.ScheduledAt == nil {
		for _, kind := range b.Channels {
			if r := p.Channels[kind]; r.Messages > r.QuotaRemaining {
				out = append(out, fmt.Sprintf("over_quota(%s)", kind))
			}
		}
	}
	return out
}

func (s *Service) requireSendable(t tx, b *Broadcast, now time.Time, skip ...string) {
	var errs []string
	for _, e := range s.failedChecks(t, b, now) {
		code, _, _ := strings.Cut(e, "(")
		if !slices.Contains(skip, code) {
			errs = append(errs, e)
		}
	}
	if len(errs) > 0 {
		api.Refuse(apierr.BroadcastNotReady, "cannot send: %s", strings.Join(errs, ", "))
	}
}

// launch takes the recipient snapshot: one recipient per contact and channel, who is left out and why, and where
// an SMS fallback would go.
func (s *Service) launch(t tx, b *Broadcast, requested, now time.Time, by string) {
	w := loadWorld(t)
	people := w.resolve(b.Audience)
	suppressed := suppressedSet(allSuppressions(t))
	start := requested
	if b.Page == nil {
		start = releaseTime(requested, getSettings(t).QuietHours, b.Priority)
	}
	sms := mustChannel(t, "sms")
	b.X.Counts, b.X.Excluded, b.X.Unsettled, b.X.Acked = map[string]map[string]int{}, []Exclusion{}, 0, 0
	for _, kind := range channelKinds {
		if !slices.Contains(b.Channels, kind) {
			continue
		}
		ch := mustChannel(t, kind)
		for _, c := range people {
			if why := exclusionFor(c, kind, ch.RequiresOptIn, suppressed); why != "" {
				b.X.Excluded = append(b.X.Excluded, Exclusion{ContactID: c.ID, DisplayName: c.DisplayName, Channel: kind, Reason: why})
				continue
			}
			lang := c.Language
			if v := pickVariant(b.Content, b.LanguageMode, c.Language); v != nil {
				lang = v.Language
			}
			org := w.orgs[c.OrganisationID]
			r := &Recipient{ID: b.ID + "." + kind + "-" + c.ID, BroadcastID: b.ID, ContactID: c.ID, DisplayName: c.DisplayName, OrganisationName: w.orgName(c),
				Channel: kind, Address: normaliseAddress(kind, addressFor(c, kind)), Language: lang, Attempt: 1, CreatedAt: now,
				X: recipientState{State: stWait, Due: start, Values: contactValues(c, w.orgName(c)), AckExpected: org != nil && org.Type != "media" && org.Type != "community"}}
			if b.FallbackSMS && (kind == "whatsapp" || kind == "telegram") && sms.Status == "connected" && !slices.Contains(b.Channels, "sms") &&
				exclusionFor(c, "sms", sms.RequiresOptIn, suppressed) == "" {
				r.X.FallbackAddress = normaliseAddress("sms", addressFor(c, "sms"))
			}
			r.Status = ""
			setStatus(t, b, r, "queued", "", start, "")
			t.Put(kRecipients, r.ID, r)
		}
	}
	b.Phase, b.X.Start, b.X.Requested = "launched", &start, &requested
	b.SentAt, b.SentBy, b.UpdatedAt = timePtr(now), by, now
	putBroadcast(t, b)
}

// setStatus moves a recipient to a status, recording the event and keeping the broadcast's counts. A receipt that
// arrives late (delivered after read) adds nothing.
func setStatus(t tx, b *Broadcast, r *Recipient, status, reason string, at time.Time, detail string) bool {
	rank := map[string]int{"": -1, "queued": 0, "sent": 1, "delivered": 2, "read": 3, "failed": 4, "cancelled": 4}
	old := r.Status
	switch {
	case status == "queued": // a retry or a new recipient
	case old == "failed" || old == "cancelled":
		return false
	case status != "failed" && status != "cancelled" && rank[status] <= rank[old]:
		return false
	}
	if b.X.Counts == nil {
		b.X.Counts = map[string]map[string]int{}
	}
	if b.X.Counts[r.Channel] == nil {
		b.X.Counts[r.Channel] = map[string]int{}
	}
	if old != "" {
		b.X.Counts[r.Channel][old]--
	}
	b.X.Counts[r.Channel][status]++
	wasSettled := r.X.Settled
	r.X.Settled = status == "delivered" || status == "read" || status == "failed" || status == "cancelled"
	switch {
	case old == "" && !r.X.Settled:
		b.X.Unsettled++
	case old != "" && wasSettled && !r.X.Settled:
		b.X.Unsettled++
	case old != "" && !wasSettled && r.X.Settled:
		b.X.Unsettled--
	}
	r.Status, r.Reason, r.Retryable = status, "", false
	if status == "failed" {
		r.Reason, r.Retryable = reason, retryableReason(reason)
		if detail == "" {
			detail = reason
		}
	}
	r.Events = append(r.Events, Event{At: at, Status: status, Detail: detail})
	r.UpdatedAt = timePtr(at)
	switch status {
	case "sent":
		r.X.SentAt = at
		bump(t, at, 1, 0)
	case "failed":
		if !r.X.SentAt.IsZero() {
			bump(t, r.X.SentAt, 0, 1)
		}
	}
	return true
}

// settle marks a sent message without receipts as settled, so the broadcast can finish.
func settle(b *Broadcast, r *Recipient) {
	if !r.X.Settled {
		r.X.Settled = true
		b.X.Unsettled--
	}
}

func bump(t tx, at time.Time, sent, failed int) {
	day := at.UTC().Format("2006-01-02")
	d, ok := get[Daily](t, kDaily, day)
	if !ok {
		d = &Daily{Day: day}
	}
	d.Sent += sent
	d.Failed += failed
	t.Put(kDaily, day, d)
}

func summary(t tx, now time.Time) map[string]any {
	contacts := allContacts(t)
	missingC, missingA, optedOut := 0, 0, 0
	for _, c := range contacts {
		if missingConsent(c) {
			missingC++
		}
		if c.WhatsApp == "" && len(c.Emails) == 0 && len(c.Phones) == 0 && c.Telegram == "" {
			missingA++
		}
		for _, ch := range channelKinds {
			if c.Consent[ch].Status == "opted_out" {
				optedOut++
				break
			}
		}
	}
	pending, n30, delivered, denom := 0, 0, 0, 0
	for _, b := range allBroadcasts(t) {
		if b.Phase == "pending_approval" {
			pending++
		}
		if b.Phase != "launched" || b.X.Start == nil || b.X.Start.After(now) || b.X.Start.Before(now.Add(-30*24*time.Hour)) {
			continue
		}
		n30++
		for _, m := range b.X.Counts {
			var st Stats
			for k, n := range m {
				st.add(k, n)
			}
			delivered += st.Delivered
			denom += st.Total - st.Cancelled
		}
	}
	unhandled := 0
	for _, r := range allReplies(t) {
		if !r.Handled {
			unhandled++
		}
	}
	daily := []Daily{}
	for i := 13; i >= 0; i-- {
		day := now.Add(-time.Duration(i) * 24 * time.Hour).Format("2006-01-02")
		d, ok := get[Daily](t, kDaily, day)
		if !ok {
			d = &Daily{Day: day}
		}
		daily = append(daily, *d)
	}
	rate := 0.0
	if denom > 0 {
		rate = float64(delivered) / float64(denom)
	}
	return map[string]any{"contacts": len(contacts), "organisations": len(allOrgs(t)), "missing_consent": missingC, "missing_address": missingA,
		"opted_out": optedOut, "pending_approval": pending, "unhandled_replies": unhandled, "broadcasts_30d": n30, "delivery_rate_30d": rate, "daily": daily}
}

// renderMessage is a broadcast's message on a channel for one recipient.
func renderMessage(b *Broadcast, tpl *Template, v *Variant, channel string, contact map[string]string) Message {
	values := withVars(b.Variables, contact)
	m := Message{Channel: channel, Language: v.Language, Body: render(bodyFor(v, channel), values), RequestAck: b.RequestAck}
	if channel == "email" {
		m.Subject = render(v.EmailSubject, values)
	}
	if channel == "whatsapp" && tpl != nil {
		m.Template = waTemplateName(tpl.ID, v.Language)
		for _, name := range variablesIn(v.WhatsAppBody) {
			m.Params = append(m.Params, Param{Name: name, Value: render("{{"+name+"}}", values)})
		}
	}
	return m
}
