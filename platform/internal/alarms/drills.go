package alarms

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"
	_ "time/tzdata"

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/apierr"
	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

// A drill is an alarm marked as one. It goes through the same rules, rota, pages and acknowledgement as a real alarm
// from the source it plays, and is left out of the board's counts, the reports and every list other services read.

const (
	drillRunning = "running"
	drillPassed  = "passed"
	drillFailed  = "failed"
	drillStopped = "stopped"

	drillLimit = 15.0 // minutes to acknowledge, by default
	// A scheduled drill waits while a critical alarm is open, at most this long; then it is left out.
	drillWait = 12 * time.Hour
	// sourceQuiet: a source not heard from for this long is a warning in a drill that plays it.
	sourceQuiet     = 10 * time.Minute
	drillReceiptFor = 10 * time.Minute
	drillsKept      = 200
	drillScheduleID = "drill.schedule"
)

// drillSubjects gives a drill the kind of subject its source's alarms have, for rules that choose by it.
var drillSubjects = map[string]string{"events": "volcano", "health": "service", "lahar": "river", "aviation": "volcano", "twin": "station",
	"gas": "volcano", "similarity": "volcano", "thermal": "volcano", "infrasound": "volcano", "criteria": "volcano", "manual": "other", "signal": "other"}

var drillSources = slices.DeleteFunc(slices.Clone(sourceKinds), func(s string) bool { return s == "drill" })

type Drill struct {
	StartedBy string `json:"started_by"` // a person, or "schedule"
	// Owner hears about a failure: who started it, or who set the schedule.
	Owner        string     `json:"owner"`
	LimitMinutes float64    `json:"limit_minutes"`
	Deadline     time.Time  `json:"deadline"`
	Result       string     `json:"result"`
	FailedAt     string     `json:"failed_at"` // the step it stopped at: rule, duty, message or acknowledge
	EndedAt      *time.Time `json:"ended_at"`
	RuleName     string     `json:"rule_name"`
	// SourceHeard is when the played source was last heard from, at the start; nil when it reports nothing by itself.
	SourceHeard *time.Time `json:"source_heard"`
	SourceError string     `json:"source_error"`
}

// Receipt is what became of a page after Broadcast took it.
type Receipt struct {
	Status string     `json:"status"` // delivered, sent (no confirmation from the provider yet) or failed
	Detail string     `json:"detail"`
	At     *time.Time `json:"at"`
}

func (r *Receipt) final() bool { return r != nil && (r.Status == "delivered" || r.Status == "failed") }

type receipts interface {
	Receipt(ctx context.Context, broadcastID string) (Receipt, error)
}

// Receipt reads a page's recipients: it is delivered when any channel delivered it, and failed when all failed.
func (p *HTTPPager) Receipt(ctx context.Context, broadcastID string) (Receipt, error) {
	var out struct {
		Recipients []struct {
			Channel   string     `json:"channel"`
			Status    string     `json:"status"`
			Reason    string     `json:"reason"`
			UpdatedAt *time.Time `json:"updated_at"`
		} `json:"recipients"`
	}
	body, err := p.do(ctx, http.MethodGet, "/v1/broadcasts/"+url.PathEscape(broadcastID)+"/recipients", nil)
	if err != nil {
		return Receipt{}, err
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return Receipt{}, err
	}
	var failures []string
	for _, r := range out.Recipients {
		switch r.Status {
		case "delivered", "read":
			return Receipt{Status: "delivered", Detail: r.Channel, At: r.UpdatedAt}, nil
		case "failed", "cancelled":
			failures = append(failures, r.Channel+": "+r.Reason)
		}
	}
	if len(failures) > 0 && len(failures) == len(out.Recipients) {
		return Receipt{Status: "failed", Detail: strings.Join(failures, "; ")}, nil
	}
	return Receipt{Status: "sent"}, nil
}

type DrillSchedule struct {
	Enabled      bool       `json:"enabled"`
	Source       string     `json:"source"`
	Severity     string     `json:"severity"`
	LimitMinutes float64    `json:"limit_minutes"`
	EveryWeeks   int        `json:"every_weeks"`
	Weekday      int        `json:"weekday"` // 0 is Sunday
	Time         string     `json:"time"`    // HH:MM in Timezone
	Timezone     string     `json:"timezone"`
	NextAt       *time.Time `json:"next_at"`
	// SkippedAt is the last drill left out because a critical alarm stayed open.
	SkippedAt *time.Time `json:"skipped_at"`
	UpdatedAt *time.Time `json:"updated_at"`
	UpdatedBy string     `json:"updated_by"`
}

func drillSchedule(t tx) DrillSchedule {
	d := DrillSchedule{Source: "events", Severity: "critical", LimitMinutes: drillLimit, EveryWeeks: 4, Weekday: 2, Time: "10:00", Timezone: "UTC"}
	t.Get(kState, drillScheduleID, &d)
	return d
}

// first is the schedule's first time after now.
func (d *DrillSchedule) first(now time.Time) time.Time {
	loc, _ := time.LoadLocation(d.Timezone)
	clock, _ := time.Parse("15:04", d.Time)
	local := now.In(loc)
	days := (d.Weekday - int(local.Weekday()) + 7) % 7
	at := time.Date(local.Year(), local.Month(), local.Day()+days, clock.Hour(), clock.Minute(), 0, 0, loc)
	if !at.After(now) {
		at = at.AddDate(0, 0, 7)
	}
	return at.UTC()
}

// following is the next time after now, whole intervals after the one that was due.
func (d *DrillSchedule) following(now time.Time) time.Time {
	loc, _ := time.LoadLocation(d.Timezone)
	at := d.NextAt.In(loc)
	for !at.After(now) {
		at = at.AddDate(0, 0, 7*max(1, d.EveryWeeks))
	}
	return at.UTC()
}

func drills(t tx) []Alarm {
	var list []Alarm
	t.List(kAlarms, docstore.Query{Where: map[string]string{"drill": "1"}}, &list)
	return list
}

// drillBlocked says why no drill may start now, or "".
func drillBlocked(t tx) string {
	for _, a := range drills(t) {
		if a.Drill.Result == drillRunning {
			return "a drill is already running"
		}
	}
	for _, a := range openAlarms(t) {
		if a.Severity == "critical" {
			return "a critical alarm is open: " + a.Title
		}
	}
	return ""
}

func (s *Service) startDrill(t tx, source, severity string, limit float64, by, owner string, now time.Time) *Alarm {
	id := api.NewID("al")
	d := &Drill{StartedBy: by, Owner: owner, LimitMinutes: limit, Deadline: now.Add(time.Duration(limit * float64(time.Minute))), Result: drillRunning}
	var st SourceStatus
	if t.Get(kState, "source."+source, &st) {
		d.SourceHeard, d.SourceError = st.LastOK, st.LastErr
	}
	starter := by
	if by == "schedule" {
		starter = "the schedule"
	}
	a := &Alarm{ID: id, Key: "drill:" + id, Source: source, Severity: severity, Title: "DRILL: test alarm",
		Detail:  "This is a drill, started by " + starter + ". Nothing has happened. Acknowledge it as you would a real alarm.",
		Subject: Subject{Kind: drillSubjects[source]}, State: "raised", Active: true, RaisedAt: now, LastSeen: now, UpdatedAt: now, Count: 1,
		Steps: []Step{}, Timeline: []Entry{}, EscalateFrom: now, Drill: d}
	a.log(Entry{At: now, Kind: "raised", By: by, Severity: severity, Note: a.Detail})
	route(t, a, now)
	var r Rule
	if t.Get(kRules, a.RuleID, &r) {
		d.RuleName = r.DisplayName
	}
	s.settleDrill(t, a, now)
	t.Put(kAlarms, a.ID, a)
	s.trimDrills(t)
	return a
}

func (s *Service) trimDrills(t tx) {
	var old []string
	for i, a := range drills(t) {
		if i >= drillsKept && a.Drill.Result != drillRunning {
			old = append(old, a.ID)
		}
	}
	t.Del(kAlarms, old...)
}

// settleDrill ends a running drill once its outcome is known. The caller stores the alarm.
func (s *Service) settleDrill(t tx, a *Alarm, now time.Time) {
	d := a.Drill
	if d == nil || d.Result != drillRunning {
		return
	}
	var tm Team
	hasTeam := a.TeamID != "" && t.Get(kTeams, a.TeamID, &tm)
	pending, reached, someone := false, false, false
	for _, st := range a.Steps {
		pending = pending || st.Status == "sending"
		reached = reached || (st.Status == "sent" && (st.Receipt == nil || st.Receipt.Status != "failed"))
		someone = someone || st.Email != ""
	}
	switch {
	case a.AckedAt != nil:
		s.endDrill(t, a, drillPassed, "", now)
	case !hasTeam || !a.Notify || len(tm.Escalation) == 0:
		s.endDrill(t, a, drillFailed, "rule", now)
	case !someone && len(a.Steps) >= len(tm.Escalation):
		s.endDrill(t, a, drillFailed, "duty", now)
	case !reached && !pending && len(a.Steps) >= len(tm.Escalation):
		s.endDrill(t, a, drillFailed, "message", now)
	case now.Before(d.Deadline):
	case reached:
		s.endDrill(t, a, drillFailed, "acknowledge", now)
	case someone:
		s.endDrill(t, a, drillFailed, "message", now)
	default:
		s.endDrill(t, a, drillFailed, "duty", now)
	}
}

var drillFailures = map[string]string{
	"rule":        "no alarm rule sends such an alarm to anyone",
	"duty":        "nobody is on duty",
	"message":     "no message reached the people on duty",
	"acknowledge": "nobody acknowledged it in time",
}

func (s *Service) endDrill(t tx, a *Alarm, result, failedAt string, now time.Time) {
	d := a.Drill
	d.Result, d.FailedAt, d.EndedAt = result, failedAt, &now
	a.State, a.Active, a.UpdatedAt = "cleared", false, now
	a.ClosedAt, a.ClosedBy = &now, "drill"
	note := "the drill " + result
	if failedAt != "" {
		note += ": " + drillFailures[failedAt]
	}
	a.log(Entry{At: now, Kind: "cleared", By: "drill", Note: note})

	key := "drill:" + a.Source + ":" + a.Severity
	switch result {
	case drillPassed:
		s.clear(t, key, now, "drill")
	case drillFailed:
		what := drillFailures[failedAt]
		detail := fmt.Sprintf("A drill of a %s alarm from %s failed on %s: %s. A real alarm would have gone the same way.",
			a.Severity, a.Source, now.Format("2 January 15:04 UTC"), what)
		s.raise(t, Signal{Source: "drill", Key: key, Severity: "high", Title: "Alarm drill failed: " + what, Detail: detail,
			SourceRef: "/alarms/drills", Subject: Subject{Kind: "service", ID: "alarms", Label: "alarms"}}, now, "drill")
		if strings.Contains(d.Owner, "@") {
			m := Message{ID: "m-" + strings.ReplaceAll(a.ID, "al-", "drill-"), Owner: d.Owner, Type: "error", Title: "Alarm drill failed: " + what,
				Detail: detail, App: "alarms", Href: "/alarms/drills", At: now}
			t.Put(kMessages, m.ID, &m)
		}
	}
}

// runDrills starts a scheduled drill that is due and ends those whose time is up.
func (s *Service) runDrills(ctx context.Context) error {
	now := s.now()
	type ask struct {
		alarm string
		level int
		id    string
	}
	var asks []ask
	err := s.Store.Write(ctx, func(t tx) error {
		if d := drillSchedule(t); d.Enabled && d.NextAt != nil && !now.Before(*d.NextAt) {
			switch blocked := drillBlocked(t); {
			case blocked == "":
				a := s.startDrill(t, d.Source, d.Severity, d.LimitMinutes, "schedule", d.UpdatedBy, now)
				slog.Info("alarms: scheduled drill started", "alarm", a.ID)
				d.NextAt = ptr(d.following(now))
				t.Put(kState, drillScheduleID, &d)
			case now.Sub(*d.NextAt) > drillWait:
				slog.Warn("alarms: scheduled drill left out", "due", d.NextAt, "why", blocked)
				d.SkippedAt, d.NextAt = d.NextAt, ptr(d.following(now))
				t.Put(kState, drillScheduleID, &d)
			}
		}
		for _, a := range drills(t) {
			if a.Drill.Result == drillRunning {
				s.settleDrill(t, &a, now)
				t.Put(kAlarms, a.ID, &a)
			}
			if now.Sub(a.RaisedAt) > drillReceiptFor+time.Duration(a.Drill.LimitMinutes)*time.Minute {
				continue
			}
			for _, st := range a.Steps {
				if st.BroadcastID != "" && st.Status == "sent" && !st.Receipt.final() {
					asks = append(asks, ask{a.ID, st.Level, st.BroadcastID})
				}
			}
		}
		return nil
	})
	r, ok := s.Pager.(receipts)
	if err != nil || !ok {
		return err
	}
	for _, q := range asks {
		got, err := r.Receipt(ctx, q.id)
		if err != nil {
			slog.Warn("alarms: a drill's delivery is not known", "broadcast", q.id, "err", err)
			continue
		}
		if got.Status == "delivered" && got.At == nil {
			got.At = &now
		}
		err = s.Store.Write(ctx, func(t tx) error {
			var a Alarm
			if t.Get(kAlarms, q.alarm, &a) && q.level < len(a.Steps) {
				a.Steps[q.level].Receipt = &got
				t.Put(kAlarms, a.ID, &a)
			}
			return nil
		})
		if err != nil {
			return err
		}
	}
	return nil
}

// DrillStep is one stage of the way an alarm goes, and how the drill got through it.
type DrillStep struct {
	Step   string     `json:"step"`   // source, rule, duty, message, acknowledge
	Status string     `json:"status"` // ok, warning, failed, waiting, not_reached or unchecked
	At     *time.Time `json:"at"`
	// Seconds is the time since the drill started.
	Seconds *float64 `json:"seconds"`
	Who     string   `json:"who"`
	Detail  string   `json:"detail"`
}

func drillSteps(a *Alarm) []DrillStep {
	d := a.Drill
	step := func(name, status string, at *time.Time, who, detail string) DrillStep {
		out := DrillStep{Step: name, Status: status, At: at, Who: who, Detail: detail}
		if at != nil {
			out.Seconds = ptr(max(0, at.Sub(a.RaisedAt).Seconds()))
		}
		return out
	}
	source := step("source", "unchecked", nil, "", "")
	if d.SourceHeard != nil || d.SourceError != "" {
		source.Status, source.Detail = "ok", ""
		if d.SourceHeard == nil || a.RaisedAt.Sub(*d.SourceHeard) > sourceQuiet {
			source.Status, source.Detail = "warning", d.SourceError
		}
		source.At = d.SourceHeard
	}
	out := []DrillStep{source}
	// A step the drill has not come to yet, or never will.
	rest := "waiting"
	if d.Result != drillRunning {
		rest = "not_reached"
	}

	if d.FailedAt == "rule" {
		detail := d.RuleName
		return append(out, step("rule", "failed", nil, "", detail), step("duty", rest, nil, "", ""), step("message", rest, nil, "", ""), step("acknowledge", rest, nil, "", ""))
	}
	out = append(out, step("rule", "ok", &a.RaisedAt, "", d.RuleName))

	var duty, sent, failed *Step
	for i := range a.Steps {
		st := &a.Steps[i]
		if st.Email != "" && duty == nil {
			duty = st
		}
		switch bad := st.Status == "failed" || st.Status == "no_contact" || (st.Receipt != nil && st.Receipt.Status == "failed"); {
		case bad:
			failed = st
		case st.Status == "sent" && (sent == nil || (sent.Receipt == nil || sent.Receipt.Status != "delivered") && st.Receipt != nil && st.Receipt.Status == "delivered"):
			sent = st
		}
	}
	switch {
	case duty != nil:
		out = append(out, step("duty", "ok", &duty.At, duty.Email, duty.Target))
	case d.FailedAt == "duty":
		out = append(out, step("duty", "failed", nil, "", ""))
	default:
		out = append(out, step("duty", rest, nil, "", ""))
	}
	switch {
	case sent != nil && sent.Receipt != nil && sent.Receipt.Status == "delivered":
		out = append(out, step("message", "ok", sent.Receipt.At, sent.Email, "delivered: "+sent.Receipt.Detail))
	case sent != nil:
		out = append(out, step("message", "ok", &sent.At, sent.Email, "sent"))
	case failed != nil:
		detail := failed.Detail
		if detail == "" && failed.Receipt != nil {
			detail = failed.Receipt.Detail
		}
		out = append(out, step("message", "failed", &failed.At, failed.Email, detail))
	default:
		out = append(out, step("message", rest, nil, "", ""))
	}
	switch {
	case a.AckedAt != nil:
		out = append(out, step("acknowledge", "ok", a.AckedAt, a.AckedBy, ""))
	case d.FailedAt == "acknowledge":
		out = append(out, step("acknowledge", "failed", nil, "", ""))
	default:
		out = append(out, step("acknowledge", rest, nil, "", ""))
	}
	return out
}

type drillOut struct {
	ID           string      `json:"id"`
	Name         string      `json:"name"`
	Source       string      `json:"source"`
	Severity     string      `json:"severity"`
	StartedAt    time.Time   `json:"started_at"`
	StartedBy    string      `json:"started_by"`
	LimitMinutes float64     `json:"limit_minutes"`
	Deadline     time.Time   `json:"deadline"`
	Result       string      `json:"result"`
	FailedAt     string      `json:"failed_at"`
	EndedAt      *time.Time  `json:"ended_at"`
	TeamName     string      `json:"team_name"`
	Levels       int         `json:"levels"` // how many escalation levels were reached
	Steps        []DrillStep `json:"steps"`
}

func drillView(v *views, a *Alarm) drillOut {
	d := a.Drill
	out := drillOut{ID: a.ID, Name: nameOf("alarm", a.ID), Source: a.Source, Severity: a.Severity, StartedAt: a.RaisedAt, StartedBy: d.StartedBy,
		LimitMinutes: d.LimitMinutes, Deadline: d.Deadline, Result: d.Result, FailedAt: d.FailedAt, EndedAt: d.EndedAt, Levels: len(a.Steps), Steps: drillSteps(a)}
	if tm := v.team(a.TeamID); tm != nil {
		out.TeamName = tm.DisplayName
	}
	return out
}

func (s *Service) drillRoutes(mux *http.ServeMux) {
	s.handle(mux, "GET /v1/drills", pRead, func(c *call) {
		out := struct {
			Drills   []drillOut    `json:"drills"`
			Schedule DrillSchedule `json:"schedule"`
			Blocked  string        `json:"blocked"`
		}{Drills: []drillOut{}}
		c.read(func(t tx) {
			v := newViews(t, c.Now)
			for _, a := range drills(t) {
				out.Drills = append(out.Drills, drillView(v, &a))
			}
			out.Schedule, out.Blocked = drillSchedule(t), drillBlocked(t)
		})
		c.Reply(200, out)
	})
	s.handle(mux, "POST /v1/drills", pDrills, func(c *call) {
		b := c.Object(false)
		source, severity, limit := drillInput(b)
		var out drillOut
		c.write(func(t tx) {
			if why := drillBlocked(t); why != "" {
				api.Refuse(apierr.AlarmsDrillBlocked, "%s", why)
			}
			out = drillView(newViews(t, c.Now), s.startDrill(t, source, severity, limit, c.Actor, c.Actor, c.Now))
		})
		c.Audit("drill started", out.Name, "source", source, "severity", severity)
		c.Reply(201, out)
	})
	s.handle(mux, "POST /v1/drills/{id}/stop", pDrills, func(c *call) {
		var out drillOut
		c.write(func(t tx) {
			a := getAlarm(t, c.Path("id"))
			if a.Drill == nil {
				api.NotFound("drill", a.ID)
			}
			if a.Drill.Result != drillRunning {
				api.Refuse(apierr.AlarmsDrillEnded, "the drill has already ended")
			}
			s.endDrill(t, &a, drillStopped, "", c.Now)
			t.Put(kAlarms, a.ID, &a)
			out = drillView(newViews(t, c.Now), &a)
		})
		c.Audit("drill stopped", out.Name)
		c.Reply(200, out)
	})
	s.handle(mux, "PUT /v1/drills/schedule", pDrills, func(c *call) {
		b := c.Object(false)
		d := DrillSchedule{Enabled: b.Bool("enabled", true), UpdatedAt: &c.Now, UpdatedBy: c.Actor}
		d.Source, d.Severity, d.LimitMinutes = drillInput(b)
		d.EveryWeeks, d.Weekday = int(*b.Number("every_weeks", 1, 13, true)), int(*b.Number("weekday", 0, 6, true))
		d.Time, d.Timezone = *b.Text("time", 5, true), *b.Text("timezone", 64, true)
		if _, err := time.Parse("15:04", d.Time); err != nil || len(d.Time) != 5 {
			api.BadField("time", "time must be HH:MM")
		}
		if _, err := time.LoadLocation(d.Timezone); err != nil || d.Timezone == "Local" {
			api.BadField("timezone", "timezone must be an IANA name, such as Asia/Jakarta")
		}
		if d.Enabled {
			d.NextAt = ptr(d.first(c.Now))
		}
		c.write(func(t tx) {
			d.SkippedAt = drillSchedule(t).SkippedAt
			t.Put(kState, drillScheduleID, &d)
		})
		c.Audit("drill schedule updated", api.Platform, "enabled", d.Enabled)
		c.Reply(200, d)
	})
}

func drillInput(b api.Object) (source, severity string, limit float64) {
	source, severity, limit = *b.OneOf("source", drillSources, true), *b.OneOf("severity", severities, true), drillLimit
	if v := b.Number("limit_minutes", 1, 240, false); v != nil {
		limit = *v
	}
	return source, severity, limit
}
