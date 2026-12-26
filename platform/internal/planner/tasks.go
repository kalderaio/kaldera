package planner

import (
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/apierr"
	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

var taskFields = []string{"title", "description", "kind", "status", "priority", "assignees", "watchers", "start", "due", "stations", "sites",
	"assets", "plan_id", "schedule_id", "parent_id", "depends_on", "milestone", "estimate_hours", "checklist", "links", "recurrence",
	"blocked_reason"}

var bulkFields = []string{"status", "priority", "assignees", "due", "kind"}

var urlRe = regexp.MustCompile(`^https?://\S+$`)

func (s *Service) taskRoutes(mux *http.ServeMux) {
	s.handle(mux, "GET /v1/tasks", "planner.tasks.list", s.listTasks)
	s.handle(mux, "POST /v1/tasks", "planner.tasks.create", s.createTask)
	s.handle(mux, "POST /v1/tasks/bulk", "planner.tasks.update", s.bulkTasks)
	s.handle(mux, "GET /v1/tasks/{id}", "planner.tasks.list", s.getTask)
	s.handle(mux, "PATCH /v1/tasks/{id}", "planner.tasks.update", s.patchTask)
	s.handle(mux, "DELETE /v1/tasks/{id}", "planner.tasks.delete", s.deleteTask)
	s.handle(mux, "POST /v1/tasks/{id}/comments", "planner.tasks.update", s.commentTask)
	s.handle(mux, "POST /v1/tasks/{id}/time", "planner.tasks.update", s.logTime)
	s.handle(mux, "GET /v1/task-templates", "planner.tasks.list", s.listTaskTemplates)
	s.handle(mux, "POST /v1/task-templates", "planner.tasks.create", s.createTaskTemplate)
	s.handle(mux, "DELETE /v1/task-templates/{id}", "planner.tasks.delete", s.deleteTaskTemplate)
	s.handle(mux, "GET /v1/activity", "planner.tasks.list", s.listActivity)
}

func mustTask(t tx, id string) *Task {
	x, ok := getTask(t, id)
	if !ok {
		api.NotFound("task")
	}
	return x
}

func mustPlan(t tx, id string) *Plan {
	x, ok := getPlan(t, id)
	if !ok {
		api.NotFound("plan")
	}
	return x
}

func mustSchedule(t tx, id string) *Schedule {
	x, ok := getSchedule(t, id)
	if !ok {
		api.NotFound("schedule")
	}
	return x
}

func (c *call) log(x *Task, kind, from, to string) {
	x.Activity = append(x.Activity, Activity{ID: api.NewID("a"), At: c.Now, By: c.Actor, Kind: kind, From: from, To: to})
}

// reaches reports whether following depends_on from `from` arrives at target.
func reaches(t tx, from, target string, seen map[string]bool) bool {
	if from == target {
		return true
	}
	if seen[from] {
		return false
	}
	seen[from] = true
	x, ok := getTask(t, from)
	if !ok {
		return false
	}
	for _, d := range x.DependsOn {
		if reaches(t, d, target, seen) {
			return true
		}
	}
	return false
}

func newTask(c *call) *Task {
	return &Task{ID: api.NewID("t"), Kind: "task", Status: "todo", Priority: "normal", Assignees: []string{}, Watchers: []string{},
		Stations: []string{}, Sites: []string{}, Assets: []string{}, DependsOn: []string{}, TimeEntries: []TimeEntry{},
		Checklist: []ChecklistItem{}, Links: []Link{}, Comments: []Comment{}, Activity: []Activity{}, CreatedAt: c.Now,
		CreatedBy: c.Actor, UpdatedAt: c.Now}
}

// applyTask validates the fields of a create or patch body and applies them to x.
func (c *call) applyTask(t tx, x *Task, b map[string]any, isNew bool) {
	onlyFields(b, taskFields...)
	if title, ok := text(b, "title", isNew, 200); ok {
		if title == "" {
			api.Required("title")
		}
		if !isNew && title != x.Title {
			c.log(x, "title", x.Title, title)
		}
		x.Title = title
	}
	if v, ok := text(b, "description", false, 10_000); ok {
		x.Description = v
	}
	if v, ok := oneOf(b, "kind", taskKinds); ok {
		x.Kind = v
	}
	if v, ok := oneOf(b, "priority", priorities); ok && v != x.Priority {
		if !isNew {
			c.log(x, "priority", x.Priority, v)
		}
		x.Priority = v
	}
	if assignees, ok := stringList(b, "assignees"); ok {
		c.checkPeople(t, assignees, "assignees")
		var added []string
		for _, a := range assignees {
			if !slices.Contains(x.Assignees, a) {
				added = append(added, a)
			}
		}
		if !isNew && (len(added) > 0 || len(assignees) != len(x.Assignees)) {
			c.log(x, "assignees", strings.Join(x.Assignees, ","), strings.Join(assignees, ","))
		}
		x.Assignees = assignees
		x.Watchers = union(x.Watchers, added)
		c.notify(t, added, Notification{Kind: "assigned", TaskID: x.ID, Title: x.Title})
	}
	if watchers, ok := stringList(b, "watchers"); ok {
		c.checkPeople(t, watchers, "watchers")
		x.Watchers = watchers
	}
	if v, ok := day(b, "start"); ok {
		x.Start = v
	}
	if v, ok := day(b, "due"); ok {
		if !isNew && deref(v) != deref(x.Due) {
			c.log(x, "due", deref(x.Due), deref(v))
		}
		x.Due = v
	}
	if x.Start != nil && x.Due != nil && *x.Start > *x.Due {
		api.BadField("start", "start is after due")
	}
	if v, ok := stringList(b, "stations"); ok {
		x.Stations = v
	}
	if v, ok := stringList(b, "sites"); ok {
		x.Sites = v
	}
	if v, ok := stringList(b, "assets"); ok {
		x.Assets = v
	}
	if _, ok := b["plan_id"]; ok {
		pid, _ := text(b, "plan_id", false, 0)
		if pid != "" {
			p := mustPlan(t, pid)
			if p.Status == "done" || p.Status == "cancelled" {
				api.Refuse(apierr.PlannerPlanClosed, "the plan is closed: reopen it to add tasks")
			}
		}
		x.PlanID = pid
	}
	if _, ok := b["schedule_id"]; ok {
		sid, _ := text(b, "schedule_id", false, 0)
		if sid != "" {
			mustSchedule(t, sid)
		}
		x.ScheduleID = sid
	}
	if _, ok := b["parent_id"]; ok {
		parent, _ := text(b, "parent_id", false, 0)
		if parent != "" {
			if parent == x.ID {
				api.BadField("parent_id", "a task cannot be its own parent")
			}
			p := mustTask(t, parent)
			if p.ParentID != "" {
				api.BadField("parent_id", "subtasks cannot have subtasks")
			}
			if !isNew && len(allTasks(t, map[string]string{"parent_id": x.ID})) > 0 {
				api.BadField("parent_id", "a task with subtasks cannot become a subtask")
			}
		}
		x.ParentID = parent
	}
	if deps, ok := stringList(b, "depends_on"); ok {
		for _, d := range deps {
			mustTask(t, d)
			if d == x.ID {
				api.BadField("depends_on", "a task cannot depend on itself")
			}
			if reaches(t, d, x.ID, map[string]bool{}) {
				api.Refuse(apierr.PlannerDependencyCycle, "this dependency would make a cycle")
			}
		}
		x.DependsOn = deps
	}
	if v, ok := boolean(b, "milestone"); ok {
		x.Milestone = v
	}
	if v, ok := number(b, "estimate_hours", 0, 1000); ok {
		x.EstimateHours = v
	}
	if items, ok := list(b, "checklist", 100, "items"); ok {
		x.Checklist = make([]ChecklistItem, len(items))
		for i, it := range items {
			txt, _ := text(it, "text", true, 300)
			done, _ := it["done"].(bool)
			x.Checklist[i] = ChecklistItem{ID: idOr(it, "ci"), Text: txt, Done: done}
		}
	}
	if items, ok := list(b, "links", 50, "links"); ok {
		x.Links = make([]Link, len(items))
		for i, it := range items {
			u, _ := text(it, "url", true, 2000)
			if !urlRe.MatchString(u) {
				api.BadField("links", "a link must be an http or https URL")
			}
			title, _ := text(it, "title", false, 200)
			if title == "" {
				title = u
			}
			x.Links[i] = Link{ID: idOr(it, "l"), Title: title, URL: u}
		}
	}
	if v, ok := b["recurrence"]; ok {
		if v == nil {
			x.Recurrence = nil
		} else {
			r := asBody(v)
			every, okE := number(r, "every", 1, 365)
			if !okE {
				api.Required("recurrence.every")
			}
			unit, okU := oneOf(r, "unit", intervalUnits)
			if !okU {
				api.Required("recurrence.unit")
			}
			x.Recurrence = &Recurrence{Every: int(every), Unit: unit}
		}
	}
	if x.Recurrence != nil && x.Due == nil {
		api.Missing("due", "a recurring task needs a due date")
	}
	if v, ok := text(b, "blocked_reason", false, 1000); ok {
		x.BlockedReason = v
	}
	if status, ok := oneOf(b, "status", taskStatuses); ok && status != x.Status {
		c.setStatus(t, x, status, isNew)
	}
}

func (c *call) setStatus(t tx, x *Task, status string, isNew bool) {
	if status == "done" {
		var open []string
		for _, d := range x.DependsOn {
			if dt, ok := getTask(t, d); ok && dt.Status != "done" {
				open = append(open, dt.Title)
			}
		}
		if len(open) > 0 {
			api.Refuse(apierr.PlannerTaskBlocked, "blocked by unfinished tasks: %s", strings.Join(open, "; "))
		}
		subs := 0
		for _, st := range allTasks(t, map[string]string{"parent_id": x.ID}) {
			if st.Status != "done" {
				subs++
			}
		}
		if subs > 0 {
			api.Refuse(apierr.PlannerOpenTasks, "%d subtask(s) are not done yet", subs)
		}
	}
	if !isNew {
		c.log(x, "status", x.Status, status)
	}
	was := x.Status
	x.Status = status
	if status != "blocked" {
		x.BlockedReason = ""
	}
	if status == "done" {
		x.CompletedAt = ptr(c.today)
		if was != "done" {
			c.onDone(t, x)
		}
	} else {
		x.CompletedAt = nil
	}
}

// onDone records the visit of the task's schedule and opens the next occurrence of a recurring task.
func (c *call) onDone(t tx, x *Task) {
	if sch, ok := getSchedule(t, x.ScheduleID); ok {
		results := make([]VisitResult, len(x.Checklist))
		for i, ci := range x.Checklist {
			results[i] = VisitResult{Text: ci.Text, OK: ci.Done}
		}
		c.recordVisit(t, sch, c.today, "Done through task: "+x.Title, results, x.ID, true)
		if sch.OpenTaskID == x.ID {
			sch.OpenTaskID = ""
		}
		putSchedule(t, sch)
	}
	if x.Recurrence != nil && x.Due != nil {
		due := addInterval(*x.Due, x.Recurrence.Every, x.Recurrence.Unit)
		var start *string
		if x.Start != nil {
			start = ptr(addDays(due, -daysBetween(*x.Start, *x.Due)))
		}
		next := *x
		next.ID, next.Status, next.Start, next.Due = api.NewID("t"), "todo", start, &due
		next.Checklist = make([]ChecklistItem, len(x.Checklist))
		for i, ci := range x.Checklist {
			next.Checklist[i] = ChecklistItem{ID: api.NewID("ci"), Text: ci.Text}
		}
		next.Comments, next.TimeEntries, next.Activity = []Comment{}, []TimeEntry{}, []Activity{}
		next.LoggedHours, next.CompletedAt, next.BlockedReason = 0, nil, ""
		next.CreatedAt, next.CreatedBy, next.UpdatedAt = c.Now, c.Actor, c.Now
		next.Assignees = slices.Clone(x.Assignees)
		next.Watchers = slices.Clone(x.Watchers)
		next.DependsOn = []string{}
		c.log(&next, "recurred", x.ID, "")
		putTask(t, &next)
		x.Recurrence = nil
	}
}

// insertTask creates a task from a body, in a transaction the caller runs.
func (c *call) insertTask(t tx, b map[string]any) *Task {
	x := newTask(c)
	if c.Actor != "" {
		x.Watchers = []string{c.Actor}
	}
	c.applyTask(t, x, b, true)
	x.Activity = []Activity{{ID: api.NewID("a"), At: x.CreatedAt, By: c.Actor, Kind: "created"}}
	putTask(t, x)
	c.feed(t, FeedEntry{Kind: "created", ObjectType: "task", ObjectID: x.ID, PlanID: x.PlanID, Title: x.Title})
	return x
}

func (c *call) updateTask(t tx, id string, b map[string]any) *Task {
	x := mustTask(t, id)
	before := len(x.Activity)
	c.applyTask(t, x, b, false)
	x.UpdatedAt = c.Now
	putTask(t, x)
	for _, a := range x.Activity[before:] {
		c.feed(t, FeedEntry{Kind: a.Kind, ObjectType: "task", ObjectID: x.ID, PlanID: x.PlanID, Title: x.Title, From: a.From, To: a.To})
	}
	return x
}

func deref(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

func union(a, b []string) []string {
	out := slices.Clone(a)
	for _, x := range b {
		if !slices.Contains(out, x) {
			out = append(out, x)
		}
	}
	return out
}

func (s *Service) listTasks(c *call) {
	q := c.R.URL.Query()
	where := map[string]string{}
	for param, col := range map[string]string{"plan": "plan_id", "schedule": "schedule_id", "parent": "parent_id"} {
		if q.Has(param) {
			where[col] = q.Get(param)
		}
	}
	var out []*Task
	c.read(func(t tx) { out = allTasks(t, where) })
	matched := []*Task{}
	for _, x := range out {
		if taskMatches(x, q) {
			matched = append(matched, x)
		}
	}
	c.Reply(http.StatusOK, map[string]any{"tasks": matched})
}

func taskMatches(x *Task, q map[string][]string) bool {
	vals := func(k string) []string {
		var out []string
		for _, v := range q[k] {
			if v != "" {
				out = append(out, v)
			}
		}
		return out
	}
	in := func(k, v string) bool { vs := vals(k); return len(vs) == 0 || slices.Contains(vs, v) }
	anyOf := func(k string, have []string) bool {
		vs := vals(k)
		if len(vs) == 0 {
			return true
		}
		for _, h := range have {
			if slices.Contains(vs, h) {
				return true
			}
		}
		return false
	}
	first := func(k string) string {
		if v := q[k]; len(v) > 0 {
			return v[0]
		}
		return ""
	}
	if !in("status", x.Status) || !in("kind", x.Kind) || !in("priority", x.Priority) || !anyOf("assignee", x.Assignees) ||
		!anyOf("station", x.Stations) || !anyOf("site", x.Sites) || !anyOf("asset", x.Assets) {
		return false
	}
	if f := first("due_from"); f != "" && (x.Due == nil || *x.Due < f) {
		return false
	}
	if f := first("due_to"); f != "" && (x.Due == nil || *x.Due > f) {
		return false
	}
	if needle := strings.ToLower(first("q")); needle != "" {
		hay := strings.ToLower(x.Title + " " + x.Description + " " + strings.Join(x.Stations, " "))
		if !strings.Contains(hay, needle) {
			return false
		}
	}
	return true
}

func (s *Service) getTask(c *call) {
	var x *Task
	c.read(func(t tx) { x = mustTask(t, c.Path("id")) })
	c.Reply(http.StatusOK, x)
}

func (s *Service) createTask(c *call) {
	b := c.Object(false)
	tplID, _ := b["template_id"].(string)
	delete(b, "template_id")
	c.checkRefs(b)
	var x *Task
	c.write(func(t tx) {
		if tplID != "" {
			b = withTemplate(t, tplID, b)
		}
		x = c.insertTask(t, b)
	})
	c.Audit("task created", nameOf("planner_task", x.ID), "title", x.Title)
	c.Reply(http.StatusCreated, x)
}

func (s *Service) patchTask(c *call) {
	b := c.Object(false)
	c.checkRefs(b)
	var x *Task
	c.write(func(t tx) { x = c.updateTask(t, c.Path("id"), b) })
	c.Audit("task updated", nameOf("planner_task", x.ID), "fields", keys(b))
	c.recordInRegistry()
	c.Reply(http.StatusOK, x)
}

func keys(b map[string]any) string {
	out := make([]string, 0, len(b))
	for k := range b {
		out = append(out, k)
	}
	slices.Sort(out)
	return strings.Join(out, ",")
}

func (s *Service) bulkTasks(c *call) {
	b := c.Object(false)
	ids, ok := stringList(b, "ids")
	if !ok {
		api.Required("ids")
	}
	if len(ids) == 0 || len(ids) > 200 {
		api.BadField("ids", "ids must name 1 to 200 tasks")
	}
	patch := asBody(b["patch"])
	for k := range patch {
		if !slices.Contains(bulkFields, k) {
			api.BadField(k, "bulk edit cannot change %s", k)
		}
	}
	// All or nothing: a refusal for one task rolls back the transaction, so none changes.
	var out []*Task
	c.write(func(t tx) {
		for _, id := range ids {
			out = append(out, c.updateTask(t, id, patch))
		}
	})
	c.Audit("tasks updated", api.Platform, "tasks", strings.Join(ids, ","), "fields", keys(patch))
	c.recordInRegistry()
	c.Reply(http.StatusOK, map[string]any{"tasks": out})
}

func (s *Service) deleteTask(c *call) {
	id := c.Path("id")
	c.write(func(t tx) {
		x := mustTask(t, id)
		gone := []string{x.ID}
		for _, st := range allTasks(t, map[string]string{"parent_id": x.ID}) {
			gone = append(gone, st.ID)
		}
		c.forgetTasks(t, gone)
		c.feed(t, FeedEntry{Kind: "deleted", ObjectType: "task", ObjectID: x.ID, PlanID: x.PlanID, Title: x.Title})
	})
	c.Audit("task deleted", nameOf("planner_task", id))
	c.Reply(http.StatusNoContent, nil)
}

// forgetTasks deletes tasks: other tasks stop depending on them, and a schedule whose open task one was has none.
func (c *call) forgetTasks(t tx, gone []string) {
	t.Del(kTasks, gone...)
	for _, x := range allTasks(t, nil) {
		kept := slices.DeleteFunc(slices.Clone(x.DependsOn), func(d string) bool { return slices.Contains(gone, d) })
		if len(kept) != len(x.DependsOn) {
			x.DependsOn = kept
			putTask(t, x)
		}
	}
	for _, sch := range allSchedules(t) {
		if slices.Contains(gone, sch.OpenTaskID) {
			sch.OpenTaskID = ""
			putSchedule(t, sch)
		}
	}
}

var mentionRe = regexp.MustCompile(`(^|[^\w.])@([\w.+-]+(?:@[\w.-]+)?)`)

func handleOf(email string) string {
	local, _, _ := strings.Cut(email, "@")
	return strings.ToLower(local)
}

// mentionsIn returns the emails of the people a text mentions with @handle or @email.
func mentionsIn(text string, people []*Person, also ...string) []string {
	out := []string{}
	for _, m := range mentionRe.FindAllStringSubmatch(text, -1) {
		word := strings.TrimRight(strings.ToLower(m[2]), ".")
		match := func(email string) bool { return strings.ToLower(email) == word || handleOf(email) == word }
		for _, p := range people {
			if match(p.Email) && !slices.Contains(out, p.Email) {
				out = append(out, p.Email)
			}
		}
		for _, e := range also {
			if match(e) && !slices.Contains(out, e) {
				out = append(out, e)
			}
		}
	}
	return out
}

func (s *Service) commentTask(c *call) {
	b := c.Object(false)
	body, _ := text(b, "body", true, 4000)
	var x *Task
	c.write(func(t tx) {
		x = mustTask(t, c.Path("id"))
		mentions := mentionsIn(body, allPeople(t))
		x.Comments = append(x.Comments, Comment{ID: api.NewID("c"), By: c.Actor, At: c.Now, Body: body, Mentions: mentions})
		c.log(x, "comment", "", "")
		x.Watchers = union(x.Watchers, []string{c.Actor})
		c.notify(t, mentions, Notification{Kind: "mention", TaskID: x.ID, Title: x.Title})
		var others []string
		for _, w := range union(x.Watchers, x.Assignees) {
			if !slices.Contains(mentions, w) {
				others = append(others, w)
			}
		}
		c.notify(t, others, Notification{Kind: "comment", TaskID: x.ID, Title: x.Title})
		x.UpdatedAt = c.Now
		putTask(t, x)
		c.feed(t, FeedEntry{Kind: "comment", ObjectType: "task", ObjectID: x.ID, PlanID: x.PlanID, Title: x.Title, To: truncate(body, 140)})
	})
	c.Audit("task commented", nameOf("planner_task", x.ID))
	c.Reply(http.StatusCreated, x)
}

func truncate(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n-1]) + "…"
}

func (s *Service) logTime(c *call) {
	b := c.Object(false)
	hours, ok := number(b, "hours", 0.25, 24)
	if !ok {
		api.Required("hours")
	}
	d, _ := day(b, "day")
	dayV := c.today
	if d != nil {
		dayV = *d
	}
	if dayV > c.today {
		api.BadField("day", "time cannot be logged for a future day")
	}
	note, _ := text(b, "note", false, 500)
	var x *Task
	c.write(func(t tx) {
		x = mustTask(t, c.Path("id"))
		x.TimeEntries = append(x.TimeEntries, TimeEntry{ID: api.NewID("te"), By: c.Actor, At: c.Now, Day: dayV, Hours: hours, Note: note})
		x.LoggedHours = 0
		for _, e := range x.TimeEntries {
			x.LoggedHours += e.Hours
		}
		c.log(x, "time", "", strconv.FormatFloat(hours, 'f', -1, 64))
		x.UpdatedAt = c.Now
		putTask(t, x)
	})
	c.Audit("time logged", nameOf("planner_task", x.ID), "hours", hours)
	c.Reply(http.StatusCreated, x)
}

func (s *Service) listTaskTemplates(c *call) {
	var out []*TaskTemplate
	c.read(func(t tx) { t.List(kTaskTemplates, docstore.Query{}, &out) })
	slices.SortFunc(out, func(a, b *TaskTemplate) int { return compareText(strings.ToLower(a.Title), strings.ToLower(b.Title)) })
	if out == nil {
		out = []*TaskTemplate{}
	}
	c.Reply(http.StatusOK, map[string]any{"task_templates": out})
}

func (s *Service) createTaskTemplate(c *call) {
	b := c.Object(false)
	onlyFields(b, "title", "kind", "priority", "description", "checklist", "estimate_hours", "recurrence")
	title, _ := text(b, "title", true, 200)
	x := &TaskTemplate{ID: api.NewID("tt"), Title: title, Kind: "task", Priority: "normal", Checklist: []string{}, CreatedAt: c.Now, CreatedBy: c.Actor}
	if v, ok := oneOf(b, "kind", taskKinds); ok {
		x.Kind = v
	}
	if v, ok := oneOf(b, "priority", priorities); ok {
		x.Priority = v
	}
	x.Description, _ = text(b, "description", false, 10_000)
	if v, ok := stringList(b, "checklist"); ok {
		if len(v) > 100 {
			api.BadField("checklist", "checklist must be a list of at most 100 items")
		}
		x.Checklist = v
	}
	x.EstimateHours, _ = number(b, "estimate_hours", 0, 1000)
	if v, ok := b["recurrence"]; ok && v != nil {
		r := asBody(v)
		every, okE := number(r, "every", 1, 365)
		unit, okU := oneOf(r, "unit", intervalUnits)
		if !okE || !okU {
			api.BadField("recurrence", "recurrence needs every and unit")
		}
		x.Recurrence = &Recurrence{Every: int(every), Unit: unit}
	}
	c.write(func(t tx) {
		var all []*TaskTemplate
		t.List(kTaskTemplates, docstore.Query{}, &all)
		for _, o := range all {
			if strings.EqualFold(o.Title, x.Title) {
				api.Refuse(apierr.AlreadyExists, "a task template with that name already exists")
			}
		}
		if len(all) >= 200 {
			api.Bad("at most 200 task templates")
		}
		t.Put(kTaskTemplates, x.ID, x)
	})
	c.Audit("task template created", nameOf("task_template", x.ID), "title", x.Title)
	c.Reply(http.StatusCreated, x)
}

func (s *Service) deleteTaskTemplate(c *call) {
	id := c.Path("id")
	c.write(func(t tx) {
		var x TaskTemplate
		if !t.Get(kTaskTemplates, id, &x) {
			api.NotFound("task template")
		}
		t.Del(kTaskTemplates, id)
	})
	c.Audit("task template deleted", nameOf("task_template", id))
	c.Reply(http.StatusNoContent, nil)
}

// withTemplate fills the fields of a new task that the body leaves out from a task template.
func withTemplate(t tx, id string, b map[string]any) map[string]any {
	var tpl TaskTemplate
	if !t.Get(kTaskTemplates, id, &tpl) {
		api.NotFound("task template")
	}
	out := map[string]any{"title": tpl.Title, "kind": tpl.Kind, "priority": tpl.Priority, "description": tpl.Description,
		"estimate_hours": tpl.EstimateHours}
	items := make([]any, len(tpl.Checklist))
	for i, txt := range tpl.Checklist {
		items[i] = map[string]any{"text": txt, "done": false}
	}
	out["checklist"] = items
	if tpl.Recurrence != nil {
		out["recurrence"] = map[string]any{"every": float64(tpl.Recurrence.Every), "unit": tpl.Recurrence.Unit}
	}
	for k, v := range b {
		out[k] = v
	}
	if out["recurrence"] != nil && out["due"] == nil {
		delete(out, "recurrence")
	}
	return out
}

func (s *Service) listActivity(c *call) {
	q := c.R.URL.Query()
	limit := 50
	if v, err := strconv.Atoi(q.Get("limit")); err == nil && v > 0 {
		limit = min(v, 200)
	}
	qq := docstore.Query{Limit: limit, Before: q.Get("before")}
	if p := q.Get("plan"); p != "" {
		qq.Where = map[string]string{"plan_id": p}
	}
	var out []*FeedEntry
	c.read(func(t tx) { t.List(kFeed, qq, &out) })
	if out == nil {
		out = []*FeedEntry{}
	}
	next := ""
	if len(out) == limit {
		next = feedKey(out[len(out)-1])
	}
	c.Reply(http.StatusOK, map[string]any{"activity": out, "next": next})
}
