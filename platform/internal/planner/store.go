package planner

import (
	"slices"

	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

type (
	tx = docstore.Tx
	// Store keeps the service's documents.
	Store = docstore.Store
)

func NewMemoryStore() Store { return docstore.NewMemory() }

var (
	kTasks = docstore.Kind{Table: "planner_tasks", Cols: []string{"plan_id", "schedule_id", "parent_id", "status"}, Index: func(v any) map[string]string {
		t := v.(*Task)
		return map[string]string{"plan_id": t.PlanID, "schedule_id": t.ScheduleID, "parent_id": t.ParentID, "status": t.Status}
	}}
	kPlans = docstore.Kind{Table: "planner_plans", Cols: []string{"status"}, Index: func(v any) map[string]string {
		return map[string]string{"status": v.(*Plan).Status}
	}}
	kSchedules = docstore.Kind{Table: "planner_schedules", Cols: []string{"site_id"}, Index: func(v any) map[string]string {
		return map[string]string{"site_id": v.(*Schedule).SiteID}
	}}
	kPeople = docstore.Kind{Table: "planner_people"}
	kViews  = docstore.Kind{Table: "planner_views", Cols: []string{"owner"}, Index: func(v any) map[string]string {
		return map[string]string{"owner": v.(*View).Owner}
	}}
	kNotifications = docstore.Kind{Table: "planner_notifications", Cols: []string{"recipient", "sort_at"}, Order: "sort_at", Index: func(v any) map[string]string {
		n := v.(*Notification)
		return map[string]string{"recipient": n.To, "sort_at": docstore.Stamp(n.At) + " " + n.ID}
	}}
	kDocs = docstore.Kind{Table: "planner_docs", Cols: []string{"plan_id"}, Index: func(v any) map[string]string {
		return map[string]string{"plan_id": v.(*Doc).PlanID}
	}}
	kTaskTemplates = docstore.Kind{Table: "planner_task_templates"}
	kFeed          = docstore.Kind{Table: "planner_feed", Cols: []string{"plan_id", "sort_at"}, Order: "sort_at", Index: func(v any) map[string]string {
		e := v.(*FeedEntry)
		return map[string]string{"plan_id": e.PlanID, "sort_at": feedKey(e)}
	}}
)

func feedKey(e *FeedEntry) string { return docstore.Stamp(e.At) + " " + e.ID }

// Typed access over a transaction.

func getTask(t tx, id string) (*Task, bool) { return docstore.Get[Task](t, kTasks, id) }

func allTasks(t tx, where map[string]string) []*Task {
	var out []*Task
	t.List(kTasks, docstore.Query{Where: where}, &out)
	slices.SortFunc(out, func(a, b *Task) int { return a.CreatedAt.Compare(b.CreatedAt) })
	return out
}

func putTask(t tx, x *Task) { t.Put(kTasks, x.ID, x) }

func getPlan(t tx, id string) (*Plan, bool) { return docstore.Get[Plan](t, kPlans, id) }

func allPlans(t tx) []*Plan {
	var out []*Plan
	t.List(kPlans, docstore.Query{}, &out)
	slices.SortFunc(out, func(a, b *Plan) int { return a.CreatedAt.Compare(b.CreatedAt) })
	return out
}

func putPlan(t tx, x *Plan) {
	x.Progress = nil
	t.Put(kPlans, x.ID, x)
}

func getSchedule(t tx, id string) (*Schedule, bool) { return docstore.Get[Schedule](t, kSchedules, id) }

func allSchedules(t tx) []*Schedule {
	var out []*Schedule
	t.List(kSchedules, docstore.Query{}, &out)
	slices.SortFunc(out, func(a, b *Schedule) int { return a.CreatedAt.Compare(b.CreatedAt) })
	return out
}

func putSchedule(t tx, x *Schedule) {
	x.NextDue, x.State = nil, ""
	t.Put(kSchedules, x.ID, x)
}

func getPerson(t tx, email string) (*Person, bool) { return docstore.Get[Person](t, kPeople, email) }

func allPeople(t tx) []*Person {
	var out []*Person
	t.List(kPeople, docstore.Query{}, &out)
	slices.SortFunc(out, func(a, b *Person) int { return compareText(a.DisplayName, b.DisplayName) })
	return out
}

func compareText(a, b string) int {
	switch {
	case a < b:
		return -1
	case a > b:
		return 1
	}
	return 0
}

func getDoc(t tx, id string) (*Doc, bool) { return docstore.Get[Doc](t, kDocs, id) }
