package planner

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/apierr"
)

var scheduleFields = []string{"station", "site_id", "asset_id", "title", "description", "every", "unit", "checklist", "default_assignee",
	"estimate_hours", "last_done", "auto_open_days", "work_type"}

func (s *Service) maintenanceRoutes(mux *http.ServeMux) {
	s.handle(mux, "GET /v1/maintenance", "planner.maintenance.list", s.listSchedules)
	s.handle(mux, "POST /v1/maintenance", "planner.maintenance.update", s.createSchedule)
	s.handle(mux, "GET /v1/maintenance/{id}", "planner.maintenance.list", s.getSchedule)
	s.handle(mux, "PATCH /v1/maintenance/{id}", "planner.maintenance.update", s.patchSchedule)
	s.handle(mux, "DELETE /v1/maintenance/{id}", "planner.maintenance.update", s.deleteSchedule)
	s.handle(mux, "POST /v1/maintenance/{id}/done", "planner.maintenance.record", s.markDone)
	s.handle(mux, "POST /v1/maintenance/{id}/task", "planner.maintenance.record", s.scheduleTask)
}

func (c *call) scheduleOut(x *Schedule) *Schedule {
	x.NextDue = nextDue(x.LastDone, x.Every, x.Unit)
	x.State = maintenanceState(x.NextDue, c.today)
	return x
}

// place is where a schedule's work is: a registry place (with its station code when it is a station) and, when
// the work is on one piece of equipment, that asset or instrument.
type place struct{ station, siteID, assetID string }

// resolvePlace reads station, site_id and asset_id from a body over the schedule's current place and checks them
// against the registry: a station is found by its code, an asset must be at the place.
func (c *call) resolvePlace(b map[string]any, cur place, isNew bool) place {
	p := cur
	station, hasStation := text(b, "station", false, 50)
	site, hasSite := text(b, "site_id", false, 100)
	asset, hasAsset := text(b, "asset_id", false, 100)
	if hasStation {
		p.station = station
		if !hasSite {
			p.siteID = ""
		}
	}
	if hasSite {
		p.siteID = site
		if !hasStation {
			p.station = ""
		}
	}
	if hasAsset {
		p.assetID = asset
	}
	if p.station == "" && p.siteID == "" {
		if isNew || hasStation || hasSite {
			api.Required("station")
		}
	}
	idx := c.index()
	if idx == nil || !(hasStation || hasSite || hasAsset || isNew) {
		return p
	}
	if p.siteID != "" {
		s, ok := idx.Sites[p.siteID]
		if !ok {
			api.BadField("site_id", "site_id: %s is not a place in the registry", p.siteID)
		}
		if s.Kind == "station" && s.Code != "" {
			if p.station != "" && p.station != s.Code {
				api.BadField("station", "station %s is not the station at %s", p.station, p.siteID)
			}
			p.station = s.Code
		}
	} else if p.station != "" {
		id, ok := idx.Stations[p.station]
		if !ok {
			api.BadField("station", "station: %s is not a station in the registry", p.station)
		}
		p.siteID = id
	}
	if p.assetID != "" {
		a, ok := idx.Assets[p.assetID]
		if !ok {
			api.BadField("asset_id", "asset_id: %s is not an asset or instrument in the registry", p.assetID)
		}
		if a.SiteID != p.siteID {
			api.BadField("asset_id", "asset_id: %s is not at this place", p.assetID)
		}
	}
	return p
}

func (c *call) applySchedule(t tx, x *Schedule, b map[string]any, isNew bool) {
	onlyFields(b, scheduleFields...)
	if title, ok := text(b, "title", isNew, 200); ok {
		if title == "" {
			api.Required("title")
		}
		x.Title = title
	}
	if v, ok := text(b, "description", false, 4000); ok {
		x.Description = v
	}
	if every, ok := number(b, "every", 1, 365); ok {
		x.Every = int(math.Round(every))
	} else if isNew {
		api.Required("every")
	}
	if v, ok := oneOf(b, "unit", intervalUnits); ok {
		x.Unit = v
	}
	if v, ok := stringList(b, "checklist"); ok {
		if len(v) > 50 {
			v = v[:50]
		}
		x.Checklist = v
	}
	if _, ok := b["default_assignee"]; ok {
		a, _ := text(b, "default_assignee", false, 0)
		if a != "" {
			c.checkPeople(t, []string{a}, "default_assignee")
		}
		x.DefaultAssignee = a
	}
	if v, ok := number(b, "estimate_hours", 0, 1000); ok {
		x.EstimateHours = v
	}
	if v, ok := number(b, "auto_open_days", 0, 90); ok {
		x.AutoOpenDays = int(v)
	}
	if v, ok := oneOf(b, "work_type", registryWorkTypes); ok {
		x.WorkType = v
	}
	if last, ok := day(b, "last_done"); ok {
		if last != nil && *last > c.today {
			api.BadField("last_done", "last_done cannot be in the future")
		}
		x.LastDone = last
	}
	for _, o := range allSchedules(t) {
		if o.ID != x.ID && samePlace(o, x) && strings.EqualFold(o.Title, x.Title) {
			api.Refuse(apierr.AlreadyExists, "this station already has a schedule with that title")
		}
	}
}

func samePlace(a, b *Schedule) bool {
	if a.SiteID != "" || b.SiteID != "" {
		return a.SiteID == b.SiteID
	}
	return a.Station == b.Station
}

func (s *Service) listSchedules(c *call) {
	q := c.R.URL.Query()
	out := []*Schedule{}
	c.read(func(t tx) {
		for _, x := range allSchedules(t) {
			if (len(q["station"]) == 0 || slices.Contains(q["station"], x.Station)) &&
				(len(q["site"]) == 0 || slices.Contains(q["site"], x.SiteID)) &&
				(len(q["asset"]) == 0 || slices.Contains(q["asset"], x.AssetID)) {
				out = append(out, c.scheduleOut(x))
			}
		}
	})
	c.Reply(http.StatusOK, map[string]any{"schedules": out})
}

func (s *Service) getSchedule(c *call) {
	var x *Schedule
	c.read(func(t tx) { x = c.scheduleOut(mustSchedule(t, c.Path("id"))) })
	c.Reply(http.StatusOK, x)
}

func (s *Service) createSchedule(c *call) {
	b := c.Object(false)
	onlyFields(b, scheduleFields...)
	p := c.resolvePlace(b, place{}, true)
	x := &Schedule{ID: api.NewID("ms"), Station: p.station, SiteID: p.siteID, AssetID: p.assetID, Every: 1, Unit: "month", Checklist: []string{},
		WorkType: "inspection", Log: []MaintenanceLog{}, CreatedAt: c.Now, UpdatedAt: c.Now}
	c.write(func(t tx) {
		c.applySchedule(t, x, b, true)
		putSchedule(t, x)
		c.feed(t, FeedEntry{Kind: "created", ObjectType: "schedule", ObjectID: x.ID, Title: x.Title})
	})
	c.Audit("schedule created", nameOf("maintenance_schedule", x.ID), "station", x.Station, "site", x.SiteID, "asset", x.AssetID)
	c.Reply(http.StatusCreated, c.scheduleOut(x))
}

func (s *Service) patchSchedule(c *call) {
	b := c.Object(false)
	onlyFields(b, scheduleFields...)
	var cur *Schedule
	c.read(func(t tx) { cur = mustSchedule(t, c.Path("id")) })
	p := c.resolvePlace(b, place{cur.Station, cur.SiteID, cur.AssetID}, false)
	var x *Schedule
	c.write(func(t tx) {
		x = mustSchedule(t, c.Path("id"))
		if x.SiteID != cur.SiteID || x.Station != cur.Station || x.AssetID != cur.AssetID {
			api.Refuse(apierr.EditConflict, "the schedule changed while it was being saved: try again")
		}
		x.Station, x.SiteID, x.AssetID = p.station, p.siteID, p.assetID
		c.applySchedule(t, x, b, false)
		x.UpdatedAt = c.Now
		putSchedule(t, x)
		c.feed(t, FeedEntry{Kind: "updated", ObjectType: "schedule", ObjectID: x.ID, Title: x.Title, To: keys(b)})
	})
	c.Audit("schedule updated", nameOf("maintenance_schedule", x.ID), "fields", keys(b))
	c.Reply(http.StatusOK, c.scheduleOut(x))
}

func (s *Service) deleteSchedule(c *call) {
	id := c.Path("id")
	c.write(func(t tx) {
		x := mustSchedule(t, id)
		t.Del(kSchedules, id)
		for _, task := range allTasks(t, map[string]string{"schedule_id": id}) {
			task.ScheduleID = ""
			putTask(t, task)
		}
		c.feed(t, FeedEntry{Kind: "deleted", ObjectType: "schedule", ObjectID: id, Title: x.Title})
	})
	c.Audit("schedule deleted", nameOf("maintenance_schedule", id))
	c.Reply(http.StatusNoContent, nil)
}

// recordVisit adds a visit to the schedule's log, newest first, and makes it the last one done.
func (c *call) recordVisit(t tx, x *Schedule, day, notes string, results []VisitResult, taskID string, toRegistry bool) {
	var due *string
	if x.LastDone != nil {
		due = ptr(addInterval(*x.LastDone, x.Every, x.Unit))
	}
	if results == nil {
		results = []VisitResult{}
	}
	entry := MaintenanceLog{ID: api.NewID("ml"), Day: day, By: c.Actor, At: c.Now, Notes: notes, Due: due, OnTime: due == nil || day <= *due,
		Results: results, TaskID: taskID, Registry: "skipped"}
	if toRegistry && (x.SiteID != "" || x.AssetID != "") {
		entry.Registry = "pending"
		c.pending = append(c.pending, pendingVisit{schedule: x.ID, log: entry.ID})
	}
	x.Log = append([]MaintenanceLog{entry}, x.Log...)
	x.LastDone = ptr(day)
	x.UpdatedAt = c.Now
	c.feed(t, FeedEntry{Kind: "visit", ObjectType: "schedule", ObjectID: x.ID, Title: x.Title, To: day})
}

type pendingVisit struct{ schedule, log string }

func (s *Service) markDone(c *call) {
	b := c.Object(true)
	d, _ := day(b, "day")
	dayV := c.today
	if d != nil {
		dayV = *d
	}
	if dayV > c.today {
		api.Bad("a visit cannot be recorded in the future")
	}
	notes, _ := text(b, "notes", false, 4000)
	var results []VisitResult
	if items, ok := list(b, "results", 0, ""); ok {
		for _, r := range items {
			txt, _ := text(r, "text", true, 300)
			okV, _ := r["ok"].(bool)
			results = append(results, VisitResult{Text: txt, OK: okV})
		}
	}
	toRegistry := true
	if v, ok := boolean(b, "record_in_registry"); ok {
		toRegistry = v
	}
	var x *Schedule
	c.write(func(t tx) {
		x = mustSchedule(t, c.Path("id"))
		if x.LastDone != nil && dayV < *x.LastDone {
			api.Bad("a later visit is already recorded")
		}
		taskID := ""
		if x.OpenTaskID != "" {
			if task, ok := getTask(t, x.OpenTaskID); ok && task.Status != "done" {
				c.log(task, "status", task.Status, "done")
				task.Status, task.CompletedAt, task.BlockedReason, task.UpdatedAt = "done", ptr(dayV), "", c.Now
				putTask(t, task)
			}
			taskID = x.OpenTaskID
			x.OpenTaskID = ""
		}
		c.recordVisit(t, x, dayV, notes, results, taskID, toRegistry)
		putSchedule(t, x)
	})
	c.Audit("visit recorded", nameOf("maintenance_schedule", x.ID), "day", dayV)
	c.recordInRegistry()
	c.read(func(t tx) { x = c.scheduleOut(mustSchedule(t, x.ID)) })
	c.Reply(http.StatusOK, x)
}

// recordInRegistry adds the visits recorded in this request to the registry's maintenance record of their place
// or equipment, as the caller (the registry checks that they may write there and names them in its change log).
// The visit stands either way; its registry_status says what happened.
func (c *call) recordInRegistry() {
	if len(c.pending) == 0 {
		return
	}
	pending := c.pending
	c.pending = nil
	var idx *RegistryIndex
	if c.s.Registry != nil {
		idx, _ = c.s.Registry.Index(c.Ctx())
	}
	type result struct{ status, event string }
	results := map[string]result{}
	var people []*Person
	c.read(func(t tx) { people = allPeople(t) })
	for _, p := range pending {
		var x *Schedule
		c.read(func(t tx) { x, _ = getSchedule(t, p.schedule) })
		if x == nil {
			continue
		}
		var entry *MaintenanceLog
		for i := range x.Log {
			if x.Log[i].ID == p.log {
				entry = &x.Log[i]
			}
		}
		if entry == nil {
			continue
		}
		typ, id, concerns := registryTarget(idx, x)
		switch {
		case c.s.Registry == nil || typ == "":
			results[p.log] = result{"skipped", ""}
			continue
		case c.Token.Token == "":
			results[p.log] = result{"forbidden", ""}
			continue
		}
		ctx, cancel := context.WithTimeout(c.Ctx(), 15*time.Second)
		event, err := c.s.Registry.RecordWork(ctx, c.Token.Token, typ, id, WorkEntry{
			Summary: x.Title, Detail: visitDetail(entry), PerformedAt: c.performedAt(entry.Day), PerformedBy: displayOf(people, c.Actor),
			WorkType: x.WorkType, Concerns: concerns,
		})
		cancel()
		switch {
		case err == nil:
			results[p.log] = result{"recorded", event}
		case errors.Is(err, ErrRegistryForbidden):
			results[p.log] = result{"forbidden", ""}
		case errors.Is(err, ErrRegistryUnavailable):
			results[p.log] = result{"unavailable", ""}
		default:
			slog.Warn("planner: the registry refused a visit", "schedule", x.ID, "err", err)
			results[p.log] = result{"failed", ""}
		}
	}
	c.write(func(t tx) {
		for _, p := range pending {
			x, ok := getSchedule(t, p.schedule)
			if !ok {
				continue
			}
			for i := range x.Log {
				if r, ok := results[x.Log[i].ID]; ok {
					x.Log[i].Registry, x.Log[i].RegistryEventID = r.status, r.event
				}
			}
			putSchedule(t, x)
		}
	})
}

func displayOf(people []*Person, email string) string {
	for _, p := range people {
		if p.Email == email && p.DisplayName != "" {
			return p.DisplayName
		}
	}
	return email
}

// performedAt is when a visit on day was done, as the registry wants it: now for today, else noon of that day.
func (c *call) performedAt(d string) string {
	if d == c.today {
		return c.Now.Format(time.RFC3339)
	}
	loc := c.s.Location
	if loc == nil {
		loc = time.UTC
	}
	t := parseDay(d)
	return time.Date(t.Year(), t.Month(), t.Day(), 12, 0, 0, 0, loc).UTC().Format(time.RFC3339)
}

func visitDetail(e *MaintenanceLog) string {
	var lines []string
	if e.Notes != "" {
		lines = append(lines, e.Notes)
	}
	for _, r := range e.Results {
		mark := "✗"
		if r.OK {
			mark = "✓"
		}
		lines = append(lines, fmt.Sprintf("%s %s", mark, r.Text))
	}
	if e.Due != nil {
		state := "on time"
		if !e.OnTime {
			state = "late"
		}
		lines = append(lines, fmt.Sprintf("Due %s, done %s (%s). Recorded through the planner.", *e.Due, e.Day, state))
	}
	return strings.Join(lines, "\n")
}

func (s *Service) scheduleTask(c *call) {
	var task *Task
	c.write(func(t tx) {
		x := mustSchedule(t, c.Path("id"))
		if x.OpenTaskID != "" {
			if open, ok := getTask(t, x.OpenTaskID); ok && open.Status != "done" {
				api.Refuse(apierr.PlannerOpenTaskExists, "this schedule already has an open task")
			}
		}
		task = c.openScheduleTask(t, x)
	})
	c.Audit("schedule task created", nameOf("planner_task", task.ID), "schedule", c.Path("id"))
	c.Reply(http.StatusCreated, task)
}

// openScheduleTask creates the task for a schedule's next visit: its checklist and default assignee, high
// priority when the visit is overdue.
func (c *call) openScheduleTask(t tx, x *Schedule) *Task {
	out := c.scheduleOut(x)
	due := c.today
	if out.NextDue != nil && *out.NextDue > c.today {
		due = *out.NextDue
	}
	assignees := []any{}
	if x.DefaultAssignee != "" {
		assignees = append(assignees, x.DefaultAssignee)
	}
	items := make([]any, len(x.Checklist))
	for i, txt := range x.Checklist {
		items[i] = map[string]any{"text": txt, "done": false}
	}
	priority := "normal"
	if out.State == "overdue" {
		priority = "high"
	}
	label := x.Station
	if label == "" {
		label = x.SiteID
	}
	b := map[string]any{"title": fmt.Sprintf("%s (%s)", x.Title, label), "kind": "maintenance", "schedule_id": x.ID, "due": due,
		"assignees": assignees, "estimate_hours": x.EstimateHours, "checklist": items, "priority": priority}
	if x.Station != "" {
		b["stations"] = []any{x.Station}
	}
	if x.SiteID != "" && x.Station == "" {
		b["sites"] = []any{x.SiteID}
	}
	if x.AssetID != "" {
		b["assets"] = []any{x.AssetID}
	}
	task := c.insertTask(t, b)
	x.OpenTaskID = task.ID
	putSchedule(t, x)
	return task
}

// OpenDueTasks opens the task of every schedule whose next visit is within its auto_open_days and that has no open
// task. It runs as the planner itself.
func (s *Service) OpenDueTasks(ctx context.Context) (opened int, err error) {
	c := &call{Call: s.server().Job(ctx, "service:planner"), s: s, today: s.today()}
	defer func() {
		if v := recover(); v != nil {
			err = fmt.Errorf("planner: open due tasks: %v", v)
		}
	}()
	c.write(func(t tx) {
		for _, x := range allSchedules(t) {
			if x.AutoOpenDays <= 0 {
				continue
			}
			if x.OpenTaskID != "" {
				if open, ok := getTask(t, x.OpenTaskID); ok && open.Status != "done" {
					continue
				}
			}
			next := nextDue(x.LastDone, x.Every, x.Unit)
			if next == nil || daysBetween(c.today, *next) > x.AutoOpenDays {
				continue
			}
			c.openScheduleTask(t, x)
			opened++
		}
	})
	return opened, nil
}

// RunJobs opens due maintenance tasks every interval until ctx ends.
func (s *Service) RunJobs(ctx context.Context, every time.Duration) {
	for {
		if n, err := s.OpenDueTasks(ctx); err != nil {
			slog.Warn("planner: opening due maintenance tasks failed", "err", err)
		} else if n > 0 {
			slog.Info("planner: opened due maintenance tasks", "count", n, "audit", true, "name", api.Platform, "by", "service:planner")
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(every):
		}
	}
}
