package alarms

import (
	"net/http"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Signal is a condition a source reports: raised while it holds, cleared when it no longer does.
type Signal struct {
	Source    string
	Key       string
	Severity  string
	Title     string
	Detail    string
	SourceRef string
	Subject   Subject
}

func (s *Service) flapWindow() time.Duration {
	if s.FlapWindow > 0 {
		return s.FlapWindow
	}
	return 10 * time.Minute
}

// raise records that a source reports a condition. One alarm stands per dedup key: while it is open the report
// only refreshes it; a cleared alarm that comes back within the flap window is reopened without paging anyone
// again; an alarm resolved while its condition held stays resolved until the condition clears.
func (s *Service) raise(t tx, sig Signal, now time.Time, by string) *Alarm {
	var list []Alarm
	t.list(kAlarms, map[string]string{"dedup_key": sig.Key}, &list)
	if len(list) > 0 {
		a := &list[0]
		switch {
		case a.Open():
			a.LastSeen, a.Active = now, true
			if a.Severity != sig.Severity {
				a.log(Entry{At: now, Kind: "severity", By: by, Severity: sig.Severity, Note: a.Severity + " → " + sig.Severity})
				a.Severity = sig.Severity
				a.UpdatedAt = now
			}
			if sig.Title != "" {
				a.Title = sig.Title
			}
			a.Detail, a.Subject, a.SourceRef = sig.Detail, sig.Subject, sig.SourceRef
			t.put(kAlarms, a.ID, a)
			return a
		case a.State == "resolved" && a.Active:
			a.LastSeen = now
			t.put(kAlarms, a.ID, a)
			return a
		case a.State == "cleared" && a.ClosedAt != nil && now.Sub(*a.ClosedAt) <= s.flapWindow():
			a.State, a.Active, a.LastSeen, a.UpdatedAt = "raised", true, now, now
			a.ClosedAt, a.ClosedBy, a.AckedAt, a.AckedBy = nil, "", nil, ""
			a.Count++
			a.Flaps++
			a.Severity, a.Title, a.Detail, a.Subject, a.SourceRef = sig.Severity, sig.Title, sig.Detail, sig.Subject, sig.SourceRef
			a.EscalateFrom = now
			a.log(Entry{At: now, Kind: "reraised", By: by, Severity: sig.Severity, Note: "back within the flap window: reopened, not paged again"})
			t.put(kAlarms, a.ID, a)
			return a
		}
	}
	a := &Alarm{ID: newID("al"), Key: sig.Key, Source: sig.Source, SourceRef: sig.SourceRef, Severity: sig.Severity, Title: sig.Title,
		Detail: sig.Detail, Subject: sig.Subject, State: "raised", Active: true, RaisedAt: now, LastSeen: now, UpdatedAt: now, Count: 1,
		Steps: []Step{}, Timeline: []Entry{}, EscalateFrom: now}
	a.log(Entry{At: now, Kind: "raised", By: by, Severity: sig.Severity, Note: sig.Detail})
	route(t, a, now)
	t.put(kAlarms, a.ID, a)
	return a
}

// clear closes the open alarm of a key when its source no longer reports the condition, and marks a resolved one
// whose condition held as no longer active.
func (s *Service) clear(t tx, key string, now time.Time, by string) *Alarm {
	var list []Alarm
	t.list(kAlarms, map[string]string{"dedup_key": key}, &list)
	if len(list) == 0 {
		return nil
	}
	a := &list[0]
	switch {
	case a.Open():
		a.State, a.Active, a.ClosedAt, a.ClosedBy, a.UpdatedAt = "cleared", false, &now, by, now
		a.Shelf = nil
		a.log(Entry{At: now, Kind: "cleared", By: by, Note: "the source no longer reports the condition"})
	case a.Active:
		a.Active = false
		a.log(Entry{At: now, Kind: "returned", By: by, Note: "the condition cleared after the alarm was resolved"})
	default:
		return nil
	}
	t.put(kAlarms, a.ID, a)
	return a
}

// route applies the first matching rule: the team it names, and its primary on duty now as the assignee.
func route(t tx, a *Alarm, now time.Time) {
	for _, r := range allRules(t) {
		if !r.matches(a) {
			continue
		}
		var tm Team
		if !t.get(kTeams, r.TeamID, &tm) {
			continue
		}
		a.RuleID, a.TeamID, a.Notify = r.ID, tm.ID, r.Notify
		d := dutyAt(&tm, teamOverrides(t, tm.ID), now)
		a.Assignee = d.Primary
		a.log(Entry{At: now, Kind: "routed", By: "rules", Email: d.Primary, Note: r.DisplayName + " → " + tm.DisplayName})
		return
	}
	a.log(Entry{At: now, Kind: "unrouted", By: "rules", Note: "no rule matches"})
}

func getAlarm(t tx, id string) Alarm {
	var a Alarm
	if !t.get(kAlarms, id, &a) {
		notFound("alarm", id)
	}
	return a
}

// openAlarms and allAlarms leave drills out.
func openAlarms(t tx) []Alarm {
	var list []Alarm
	t.list(kAlarms, map[string]string{"open": "1", "drill": "0"}, &list)
	return list
}

func allAlarms(t tx) []Alarm {
	var list []Alarm
	t.list(kAlarms, map[string]string{"drill": "0"}, &list)
	return list
}

// LadderRung is one level of an alarm's escalation ladder: when it is due, who it reaches and whether it has.
type LadderRung struct {
	Level        int        `json:"level"`
	Target       string     `json:"target"`
	AfterMinutes float64    `json:"after_minutes"`
	DueAt        *time.Time `json:"due_at"`
	Email        string     `json:"email"`
	State        string     `json:"state"` // reached, next, waiting, stopped
	Step         *Step      `json:"step"`
}

type alarmOut struct {
	Name string `json:"name"`
	*Alarm
	Shelved  bool         `json:"shelved"`
	TeamName string       `json:"team_name"`
	Ladder   []LadderRung `json:"ladder"`
}

// views shares the teams and overrides among the alarms of one response.
type views struct {
	t     tx
	now   time.Time
	teams map[string]*Team
	ovs   map[string][]Override
}

func newViews(t tx, now time.Time) *views {
	return &views{t: t, now: now, teams: map[string]*Team{}, ovs: map[string][]Override{}}
}

func (v *views) team(id string) *Team {
	if tm, ok := v.teams[id]; ok {
		return tm
	}
	var tm Team
	var p *Team
	if id != "" && v.t.get(kTeams, id, &tm) {
		p = &tm
		v.ovs[id] = teamOverrides(v.t, id)
	}
	v.teams[id] = p
	return p
}

func (v *views) alarm(a Alarm) alarmOut {
	out := alarmOut{Name: nameOf("alarm", a.ID), Alarm: &a, Shelved: a.shelved(v.now), Ladder: []LadderRung{}}
	a.Steps, a.Timeline = nz(a.Steps), nz(a.Timeline)
	tm := v.team(a.TeamID)
	if tm == nil {
		return out
	}
	out.TeamName = tm.DisplayName
	duty := dutyAt(tm, v.ovs[tm.ID], v.now)
	running := a.State == "raised" && a.Notify && !out.Shelved
	next := true
	for i, lv := range tm.Escalation {
		r := LadderRung{Level: i, Target: lv.Target, AfterMinutes: lv.AfterMinutes, Email: duty.target(lv.Target, tm)}
		if i < len(a.Steps) {
			st := a.Steps[i]
			r.State, r.Step, r.Email = "reached", &st, st.Email
			r.DueAt = &st.At
		} else {
			due := a.EscalateFrom.Add(time.Duration(lv.AfterMinutes * float64(time.Minute)))
			r.DueAt = &due
			switch {
			case !running:
				r.State = "stopped"
			case next:
				r.State, next = "next", false
			default:
				r.State = "waiting"
			}
		}
		out.Ladder = append(out.Ladder, r)
	}
	return out
}

func (s *Service) alarmRoutes(mux *http.ServeMux) {
	s.handle(mux, "GET /v1/alarms", pRead, func(c *call) {
		state, source, sev, team := c.query("state"), c.query("source"), c.query("severity"), c.query("team")
		mine := c.query("mine") == "true"
		limit := 200
		if v := c.query("limit"); v != "" {
			if n, err := strconv.Atoi(v); err == nil && n > 0 && n <= 1000 {
				limit = n
			}
		}
		out := []alarmOut{}
		c.read(func(t tx) {
			var list []Alarm
			switch state {
			case "", "active", "shelved":
				list = openAlarms(t)
			case "closed", "all":
				list = allAlarms(t)
			default:
				bad("state must be active, shelved, closed or all")
			}
			// Drills are listed for those who ask, and for the person one is waiting for.
			if c.query("drills") == "true" || mine {
				for _, a := range drills(t) {
					if a.Open() || state == "closed" || state == "all" {
						list = append(list, a)
					}
				}
			}
			v := newViews(t, c.now)
			for _, a := range list {
				switch {
				case state == "" || state == "active":
					if a.shelved(c.now) {
						continue
					}
				case state == "shelved":
					if !a.shelved(c.now) {
						continue
					}
				case state == "closed":
					if a.Open() {
						continue
					}
				}
				if (source != "" && a.Source != source) || (sev != "" && a.Severity != sev) || (team != "" && a.TeamID != team) {
					continue
				}
				if mine && !concerns(&a, c.actor) {
					continue
				}
				out = append(out, v.alarm(a))
				if len(out) >= limit {
					break
				}
			}
		})
		sort.SliceStable(out, func(i, j int) bool {
			if out[i].Open() != out[j].Open() {
				return out[i].Open()
			}
			if r1, r2 := sevRank(out[i].Severity), sevRank(out[j].Severity); r1 != r2 && out[i].Open() {
				return r1 > r2
			}
			return out[i].RaisedAt.After(out[j].RaisedAt)
		})
		c.reply(200, map[string]any{"alarms": out})
	})
	s.handle(mux, "GET /v1/alarms/{id}", pRead, func(c *call) {
		var out alarmOut
		c.read(func(t tx) { out = newViews(t, c.now).alarm(getAlarm(t, c.path("id"))) })
		c.reply(200, out)
	})
	s.handle(mux, "POST /v1/alarms", pRaise, func(c *call) {
		b := c.body(false)
		sig := Signal{Source: "manual", Key: "manual:" + newID("m"), Severity: *b.oneOf("severity", severities, true),
			Title: *b.text("title", 200, true), Detail: deref(b.text("detail", 2000, false)), Subject: subjectInput(b)}
		var out alarmOut
		c.write(func(t tx) {
			a := s.raise(t, sig, c.now, c.actor)
			out = newViews(t, c.now).alarm(*a)
		})
		c.audit("alarm raised", out.Name, "severity", out.Severity)
		c.reply(201, out)
	})
	s.handle(mux, "POST /v1/signals", pSignal, func(c *call) {
		b := c.body(false)
		src := "signal"
		if v := b.oneOf("source", sourceKinds, false); v != nil {
			src = *v
		}
		if src == "drill" {
			bad("source drill is for failed drills: POST /v1/drills")
		}
		if src == "manual" {
			bad("source manual is for alarms people raise: POST /v1/alarms")
		}
		key := src + ":" + *b.text("key", 200, true)
		var out *alarmOut
		status := 200
		c.write(func(t tx) {
			var a *Alarm
			if *b.oneOf("state", []string{"raise", "clear"}, true) == "clear" {
				a = s.clear(t, key, c.now, c.actor)
			} else {
				sig := Signal{Source: src, Key: key, Severity: *b.oneOf("severity", severities, true), Title: *b.text("title", 200, true),
					Detail: deref(b.text("detail", 2000, false)), SourceRef: deref(b.text("source_ref", 300, false)), Subject: subjectInput(b)}
				a = s.raise(t, sig, c.now, c.actor)
			}
			if a != nil {
				o := newViews(t, c.now).alarm(*a)
				out = &o
			}
		})
		if out == nil {
			c.reply(200, map[string]any{"alarm": nil})
			return
		}
		c.audit("signal", out.Name, "state", out.State)
		c.reply(status, map[string]any{"alarm": out})
	})
	s.handle(mux, "POST /v1/alarms/{id}/acknowledge", pRespond, func(c *call) {
		note := deref(c.body(true).text("note", 1000, false))
		s.change(c, "acknowledged", func(a *Alarm) {
			if a.State != "raised" {
				conflict("only a raised alarm can be acknowledged; this one is %s", a.State)
			}
			a.State, a.AckedAt, a.AckedBy = "acknowledged", &c.now, c.actor
			a.log(Entry{At: c.now, Kind: "acknowledged", By: c.actor, Note: note})
		})
	})
	s.handle(mux, "POST /v1/alarms/{id}/shelve", pRespond, func(c *call) {
		b := c.body(false)
		minutes := *b.number("minutes", 5, 7*24*60, true)
		reason := *b.text("reason", 500, true)
		s.change(c, "shelved", func(a *Alarm) {
			if !a.Open() {
				conflict("a %s alarm cannot be shelved", a.State)
			}
			if a.Drill != nil {
				conflict("a drill cannot be shelved; acknowledge it")
			}
			until := c.now.Add(time.Duration(minutes * float64(time.Minute)))
			a.Shelf = &Shelf{Until: until, Reason: reason, By: c.actor, At: c.now}
			a.log(Entry{At: c.now, Kind: "shelved", By: c.actor, Note: reason + " (until " + until.Format(time.RFC3339) + ")"})
		})
	})
	s.handle(mux, "POST /v1/alarms/{id}/unshelve", pRespond, func(c *call) {
		note := deref(c.body(true).text("note", 1000, false))
		s.change(c, "unshelved", func(a *Alarm) {
			if !a.shelved(c.now) {
				conflict("the alarm is not shelved")
			}
			a.Shelf, a.EscalateFrom = nil, c.now
			a.log(Entry{At: c.now, Kind: "unshelved", By: c.actor, Note: note})
		})
	})
	s.handle(mux, "POST /v1/alarms/{id}/resolve", pRespond, func(c *call) {
		note := *c.body(false).text("note", 2000, true)
		s.change(c, "resolved", func(a *Alarm) {
			if !a.Open() {
				conflict("the alarm is already %s", a.State)
			}
			if a.Drill != nil && a.AckedAt == nil {
				a.AckedAt, a.AckedBy = &c.now, c.actor
			}
			a.State, a.ClosedAt, a.ClosedBy, a.Shelf = "resolved", &c.now, c.actor, nil
			a.log(Entry{At: c.now, Kind: "resolved", By: c.actor, Note: note})
		})
	})
	s.handle(mux, "POST /v1/alarms/{id}/notes", pRespond, func(c *call) {
		note := *c.body(false).text("note", 2000, true)
		s.change(c, "note added", func(a *Alarm) { a.log(Entry{At: c.now, Kind: "note", By: c.actor, Note: note}) })
	})
}

func (s *Service) change(c *call, what string, fn func(a *Alarm)) {
	var out alarmOut
	c.write(func(t tx) {
		a := getAlarm(t, c.path("id"))
		fn(&a)
		a.UpdatedAt = c.now
		s.settleDrill(t, &a, c.now)
		t.put(kAlarms, a.ID, &a)
		out = newViews(t, c.now).alarm(a)
	})
	c.audit("alarm "+what, out.Name, "state", out.State)
	c.reply(200, out)
}

// concerns: the alarm is assigned to the person or paged them.
func concerns(a *Alarm, email string) bool {
	if a.Assignee == email {
		return true
	}
	return slices.ContainsFunc(a.Steps, func(st Step) bool { return st.Email == email })
}

func subjectInput(b obj) Subject {
	if !b.has("subject") || b["subject"] == nil {
		return Subject{Kind: "other"}
	}
	o := asObj(b["subject"], "subject")
	sub := Subject{Kind: *o.oneOf("kind", subjectKinds, true), ID: deref(o.text("id", 200, false)), Label: deref(o.text("label", 200, false))}
	if strings.TrimSpace(sub.ID) == "" && sub.Kind != "other" {
		bad("subject.id is required")
	}
	return sub
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}
