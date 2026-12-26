package broadcast

import (
	"context"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

// The dispatcher. Recipients are the queue: each has a state and a due time. A pass claims the due ones in a
// transaction (every change takes the service's advisory lock, so replicas never claim the same message), sends
// them outside it at each channel's rate, then records what the providers said. A claim lapses after claimLease,
// so a replica that dies mid-send leaves its messages to the others (they may then be sent twice, never lost).

const (
	claimLease  = 2 * time.Minute
	batchSize   = 200
	settleAfter = 24 * time.Hour
	sendWorkers = 8
)

type claimed struct {
	r   *Recipient
	ch  *Channel
	msg Message
}

// wake asks the dispatcher to run a pass now (after a send or a retry).
func (s *Service) wake() {
	select {
	case s.wakeChan() <- struct{}{}:
	default:
	}
}

func (s *Service) wakeChan() chan struct{} {
	s.wakeOnce.Do(func() { s.wakeCh = make(chan struct{}, 1) })
	return s.wakeCh
}

// RunDispatcher sends and follows messages until ctx ends: a pass every `every`, or at once when woken.
func (s *Service) RunDispatcher(ctx context.Context, every time.Duration) {
	tick := time.NewTicker(every)
	defer tick.Stop()
	for {
		if _, err := s.DispatchOnce(ctx); err != nil && ctx.Err() == nil {
			slog.Error("broadcast: dispatch", "err", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		case <-s.wakeChan():
		}
	}
}

// DispatchOnce runs one pass and says how many recipients it touched.
func (s *Service) DispatchOnce(ctx context.Context) (n int, err error) {
	now := s.now()
	var due []*Recipient
	if err := s.Store.Read(ctx, func(t tx) error {
		t.List(kRecipients, docstore.Query{Due: &docstore.Due{Col: "due", By: docstore.Stamp(now)}, Limit: 1}, &due)
		return nil
	}); err != nil {
		return 0, err
	}
	if len(due) == 0 {
		return 0, nil
	}
	var jobs []claimed
	err = s.Store.Write(ctx, func(t tx) error {
		jobs, n = s.claim(t, now)
		return nil
	})
	if err != nil || len(jobs) == 0 {
		return n, err
	}
	results := s.sendAll(ctx, jobs)
	return n, s.Store.Write(ctx, func(t tx) error {
		s.record(t, jobs, results)
		return nil
	})
}

type pass struct {
	t          tx
	now        time.Time
	broadcasts map[string]*Broadcast
	channels   map[string]*Channel
	templates  map[string]*Template
	settings   *Settings
}

func (p *pass) broadcast(id string) *Broadcast {
	if b, ok := p.broadcasts[id]; ok {
		return b
	}
	b, _ := get[Broadcast](p.t, kBroadcasts, id)
	p.broadcasts[id] = b
	return b
}

func (p *pass) channel(id string) *Channel {
	if c, ok := p.channels[id]; ok {
		return c
	}
	c := mustChannel(p.t, id)
	p.channels[id] = c
	return c
}

func (p *pass) template(id *string) *Template {
	if id == nil {
		return nil
	}
	if x, ok := p.templates[*id]; ok {
		return x
	}
	x, _ := get[Template](p.t, kTemplates, *id)
	p.templates[*id] = x
	return x
}

func (p *pass) save() {
	for _, b := range p.broadcasts {
		if b != nil {
			putBroadcast(p.t, b)
		}
	}
	for _, c := range p.channels {
		p.t.Put(kChannels, c.ID, c)
	}
}

func newPass(t tx, now time.Time) *pass {
	return &pass{t: t, now: now, broadcasts: map[string]*Broadcast{}, channels: map[string]*Channel{}, templates: map[string]*Template{}, settings: getSettings(t)}
}

func (s *Service) claim(t tx, now time.Time) ([]claimed, int) {
	p := newPass(t, now)
	var due []*Recipient
	t.List(kRecipients, docstore.Query{Due: &docstore.Due{Col: "due", By: docstore.Stamp(now)}, Limit: batchSize}, &due)
	var jobs []claimed
	for _, r := range due {
		b := p.broadcast(r.BroadcastID)
		if b == nil {
			r.X.State = stDone
			t.Put(kRecipients, r.ID, r)
			continue
		}
		switch r.X.State {
		case stWait, stClaimed:
			if job, ok := s.claimOne(p, b, r); ok {
				jobs = append(jobs, job)
			}
		case stOpen:
			s.playSim(p, b, r)
		}
		t.Put(kRecipients, r.ID, r)
	}
	p.save()
	return jobs, len(due)
}

// claimOne decides whether a due message may leave now: not cancelled, outside the quiet hours (unless a warning
// or an emergency), within the channel's daily quota and its rate.
func (s *Service) claimOne(p *pass, b *Broadcast, r *Recipient) (claimed, bool) {
	now := p.now
	if b.CancelledAt != nil {
		setStatus(p.t, b, r, "cancelled", "", now, "")
		r.X.State = stDone
		return claimed{}, false
	}
	// An opt-out (a STOP reply, say) applies at once, also to messages already queued.
	if c, ok := get[Contact](p.t, kContacts, r.ContactID); ok && c.Consent[r.Channel].Status == "opted_out" {
		setStatus(p.t, b, r, "cancelled", "", now, "opted_out")
		r.X.State = stDone
		return claimed{}, false
	}
	if at := releaseTime(now, p.settings.QuietHours, b.Priority); at.After(now) && b.Page == nil {
		r.X.Due = at
		return claimed{}, false
	}
	ch := p.channel(r.Channel)
	if ch.Status != "connected" {
		setStatus(p.t, b, r, "failed", "provider_auth", now, "the channel is not connected")
		r.X.State = stDone
		s.fallback(p, b, r, now)
		return claimed{}, false
	}
	tpl := p.template(b.TemplateID)
	v := pickVariant(b.Content, b.LanguageMode, r.Language)
	if v == nil {
		setStatus(p.t, b, r, "failed", "undeliverable", now, "no message")
		r.X.State = stDone
		return claimed{}, false
	}
	if r.FallbackOf != nil && strings.TrimSpace(v.SMSBody) == "" {
		// An SMS fallback without an SMS text of its own carries the text that failed, without its formatting.
		x := *v
		x.SMSBody = strings.NewReplacer("*", "", "_", "").Replace(bodyFor(v, *r.FallbackOf))
		v = &x
	}
	m := renderMessage(b, tpl, v, r.Channel, r.X.Values)
	units := 1
	if r.Channel == "sms" {
		units = max(1, smsSegments(m.Body))
	}
	day := localDay(now, quotaZone)
	if ch.X.UsedDay != day {
		ch.X.UsedDay, ch.X.Used = day, 0
	}
	if ch.X.Used+units > ch.DailyQuota {
		r.X.Due = nextLocalMidnight(now, quotaZone)
		return claimed{}, false
	}
	// The pace advances by one interval per message, catching up at most a second: the rate holds on average and
	// a fast channel sends many messages in one pass.
	if ch.X.Pace.After(now) {
		r.X.Due = ch.X.Pace
		return claimed{}, false
	}
	if earliest := now.Add(-time.Second); ch.X.Pace.Before(earliest) {
		ch.X.Pace = earliest
	}
	ch.X.Pace = ch.X.Pace.Add(time.Minute / time.Duration(max(1, ch.RatePerMinute)))
	ch.X.Used += units
	r.X.State, r.X.Due, r.X.Segments = stClaimed, now.Add(claimLease), units
	m.To, m.Key, m.At, m.AckExpected = r.Address, simKey(r), now, r.X.AckExpected
	return claimed{r: r, ch: ch, msg: m}, true
}

func simKey(r *Recipient) string {
	return r.BroadcastID + "|" + r.ContactID + "|" + r.Channel + "|" + itoa(r.Attempt)
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var b []byte
	for ; n > 0; n /= 10 {
		b = append([]byte{byte('0' + n%10)}, b...)
	}
	return string(b)
}

type sendResult struct {
	res Result
	err error
	at  time.Time
}

// sendAll sends the claimed messages, a few at a time, each channel's in the order claimed.
func (s *Service) sendAll(ctx context.Context, jobs []claimed) []sendResult {
	out := make([]sendResult, len(jobs))
	byChannel := map[string][]int{}
	for i, j := range jobs {
		byChannel[j.r.Channel] = append(byChannel[j.r.Channel], i)
	}
	var wg sync.WaitGroup
	sem := make(chan struct{}, sendWorkers)
	for _, idx := range byChannel {
		wg.Add(1)
		go func(idx []int) {
			defer wg.Done()
			for _, i := range idx {
				sem <- struct{}{}
				j := jobs[i]
				cctx, cancel := context.WithTimeout(ctx, 30*time.Second)
				res, err := s.provider(j.ch.ID).Send(cctx, s.creds(j.ch), j.msg)
				cancel()
				<-sem
				at := s.now()
				if j.msg.At.After(at) {
					at = j.msg.At
				}
				out[i] = sendResult{res: res, err: err, at: at}
			}
		}(idx)
	}
	wg.Wait()
	return out
}

func (s *Service) record(t tx, jobs []claimed, results []sendResult) {
	p := newPass(t, s.now())
	for i, j := range jobs {
		r, ok := get[Recipient](t, kRecipients, j.r.ID)
		if !ok || r.X.State != stClaimed || r.Attempt != j.r.Attempt {
			continue
		}
		b := p.broadcast(r.BroadcastID)
		if b == nil {
			continue
		}
		res := results[i]
		if res.err != nil {
			se := asSendError(res.err)
			if se.Reason == "" || se.Reason == transientReason[""] {
				se.Reason = transientReason[r.Channel]
			}
			slog.Warn("broadcast: message failed", "broadcast", b.ID, "recipient", r.ID, "channel", r.Channel, "reason", se.Reason)
			setStatus(t, b, r, "failed", se.Reason, res.at, "")
			r.Retryable = se.Retryable
			r.X.State = stDone
			s.fallback(p, b, r, res.at)
			t.Put(kRecipients, r.ID, r)
			continue
		}
		setStatus(t, b, r, "sent", "", res.at, "")
		r.X.Ref = res.res.Ref
		if res.res.Delivered {
			setStatus(t, b, r, "delivered", "", res.at, res.res.Detail)
		}
		r.X.Sim = res.res.Sim
		s.schedule(b, r)
		t.Put(kRecipients, r.ID, r)
	}
	p.save()
}

// schedule sets when a sent message next needs attention: its next simulated event, or the time after which a
// message without receipts counts as settled.
func (s *Service) schedule(b *Broadcast, r *Recipient) {
	switch {
	case len(r.X.Sim) > 0:
		r.X.State, r.X.Due = stOpen, r.X.Sim[0].At
	case r.Status == "sent":
		r.X.State, r.X.Due = stOpen, r.X.SentAt.Add(settleAfter)
	default:
		r.X.State = stDone
	}
}

// playSim applies the simulated provider's events that are due, as its callbacks would.
func (s *Service) playSim(p *pass, b *Broadcast, r *Recipient) {
	for len(r.X.Sim) > 0 && !r.X.Sim[0].At.After(p.now) {
		e := r.X.Sim[0]
		r.X.Sim = r.X.Sim[1:]
		switch e.Kind {
		case "delivered", "read":
			setStatus(p.t, b, r, e.Kind, "", e.At, "")
		case "failed":
			setStatus(p.t, b, r, "failed", e.Detail, e.At, "")
			s.fallback(p, b, r, e.At)
		case "reply":
			s.receive(p, inbound{channel: r.Channel, from: r.Address, text: e.Detail, at: e.At}, r)
		}
	}
	if len(r.X.Sim) == 0 && r.Status == "sent" && !p.now.Before(r.X.SentAt.Add(settleAfter)) {
		settle(b, r)
		r.X.State = stDone
		return
	}
	s.schedule(b, r)
}

// fallback sends an SMS to a contact whose WhatsApp or Telegram message failed, when the broadcast asked for it.
func (s *Service) fallback(p *pass, b *Broadcast, r *Recipient, at time.Time) {
	if !b.FallbackSMS || r.FallbackOf != nil || r.X.FallbackAddress == "" || b.CancelledAt != nil || (r.Channel != "whatsapp" && r.Channel != "telegram") {
		return
	}
	if p.channel("sms").Status != "connected" {
		return
	}
	id := b.ID + ".sms-fb-" + r.ContactID
	if _, exists := get[Recipient](p.t, kRecipients, id); exists {
		return
	}
	of := r.Channel
	fb := &Recipient{ID: id, BroadcastID: b.ID, ContactID: r.ContactID, DisplayName: r.DisplayName, OrganisationName: r.OrganisationName, Channel: "sms",
		Address: r.X.FallbackAddress, Language: r.Language, Attempt: 1, FallbackOf: &of, CreatedAt: at,
		X: recipientState{State: stWait, Due: at, Values: r.X.Values, AckExpected: r.X.AckExpected}}
	setStatus(p.t, b, fb, "queued", "", at, "fallback")
	p.t.Put(kRecipients, fb.ID, fb)
}

// RunJobs runs the slower housekeeping until ctx ends: WhatsApp template decisions and the retention of delivery
// records and replies.
func (s *Service) RunJobs(ctx context.Context, every time.Duration) {
	tick := time.NewTicker(every)
	defer tick.Stop()
	lastRetention := time.Time{}
	for {
		if err := s.ReviewTemplates(ctx); err != nil && ctx.Err() == nil {
			slog.Error("broadcast: template reviews", "err", err)
		}
		if time.Since(lastRetention) > time.Hour {
			if n, err := s.Retain(ctx); err != nil && ctx.Err() == nil {
				slog.Error("broadcast: retention", "err", err)
			} else if n > 0 {
				slog.Info("broadcast: retention removed old delivery records and replies", "removed", n)
			}
			lastRetention = time.Now()
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

// ReviewTemplates settles pending WhatsApp template reviews: the simulated reviewer decides after twenty seconds;
// WhatsApp itself is asked for its decision.
func (s *Service) ReviewTemplates(ctx context.Context) error {
	now := s.now()
	type ask struct {
		id, lang, ref string
	}
	var asks []ask
	var ch *Channel
	err := s.Store.Read(ctx, func(t tx) error {
		ch = mustChannel(t, "whatsapp")
		for _, x := range allTemplates(t) {
			for _, v := range x.Variants {
				if v.WhatsAppStatus == "pending" {
					asks = append(asks, ask{x.ID, v.Language, v.WARef})
				}
			}
		}
		return nil
	})
	if err != nil || len(asks) == 0 {
		return err
	}
	decided := map[string][2]string{}
	reviewer, live := s.provider("whatsapp").(TemplateReviewer)
	if _, sim := s.provider("whatsapp").(Simulated); sim {
		live = false
	}
	for _, a := range asks {
		if live && !strings.HasPrefix(a.ref, "sim-") {
			status, reason, err := reviewer.TemplateStatus(ctx, s.creds(ch), a.ref)
			if err != nil {
				slog.Warn("broadcast: WhatsApp template status", "template", a.id, "err", err)
				continue
			}
			if status == "approved" || status == "rejected" {
				decided[a.id+"/"+a.lang] = [2]string{status, reason}
			}
		}
	}
	return s.Store.Write(ctx, func(t tx) error {
		for _, x := range allTemplates(t) {
			changed := false
			for i := range x.Variants {
				v := &x.Variants[i]
				if v.WhatsAppStatus != "pending" {
					continue
				}
				d, ok := decided[x.ID+"/"+v.Language]
				if !ok && (!live || strings.HasPrefix(v.WARef, "sim-")) {
					if st, reason, done := simReview(v, now); done {
						d, ok = [2]string{st, reason}, true
					}
				}
				if ok {
					v.WhatsAppStatus, v.WhatsAppReason, v.WASubmittedAt = d[0], d[1], nil
					changed = true
					slog.Info("broadcast: WhatsApp template decided", "audit", true, "name", nameOf("message_template", x.ID), "language", v.Language, "decision", d[0])
				}
			}
			if changed {
				t.Put(kTemplates, x.ID, x)
			}
		}
		return nil
	})
}

// Retain deletes delivery records and replies older than the sending policy's retention; broadcasts keep their
// counts.
func (s *Service) Retain(ctx context.Context) (int, error) {
	now := s.now()
	n := 0
	err := s.Store.Write(ctx, func(t tx) error {
		cutoff := now.Add(-time.Duration(getSettings(t).RetentionDays) * 24 * time.Hour)
		for _, b := range allBroadcasts(t) {
			if b.Phase != "launched" || b.SentAt == nil || b.SentAt.After(cutoff) {
				continue
			}
			for _, r := range recipientsOf(t, b.ID) {
				if r.X.State == stDone || r.X.Settled {
					t.Del(kRecipients, r.ID)
					n++
				}
			}
		}
		for _, r := range allReplies(t) {
			if r.ReceivedAt.Before(cutoff) {
				t.Del(kReplies, r.ID)
				n++
			}
		}
		return nil
	})
	return n, err
}
