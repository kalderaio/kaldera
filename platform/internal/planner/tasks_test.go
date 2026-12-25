package planner

import (
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
)

func TestTasksNeedTheirPermissions(t *testing.T) {
	fx := newFixture(t)
	if got := fx.do("GET", "/v1/tasks", "", nil, nil); got != http.StatusUnauthorized {
		t.Errorf("no token: %d", got)
	}
	fx.must(http.StatusForbidden, "GET", "/v1/tasks", outsiderTok, nil)
	fx.must(http.StatusOK, "GET", "/v1/tasks", viewerTok, nil)
	fx.must(http.StatusForbidden, "POST", "/v1/tasks", viewerTok, map[string]any{"title": "x"})
	x := fx.task(analystTok, map[string]any{"title": "Check the vault"})
	fx.must(http.StatusForbidden, "DELETE", "/v1/tasks/"+x["id"].(string), analystTok, nil)
	fx.must(http.StatusNoContent, "DELETE", "/v1/tasks/"+x["id"].(string), operatorTok, nil)
	// One's own views and notifications need only a sign-in.
	fx.must(http.StatusOK, "GET", "/v1/notifications", outsiderTok, nil)
}

func TestCreateTaskNamesItAndTheCallerIsItsAuthor(t *testing.T) {
	fx := newFixture(t)
	x := fx.task(analystTok, map[string]any{"title": "  Check the vault ", "assignees": []string{operator}, "stations": []string{"ST01"}})
	id := x["id"].(string)
	if x["name"] != "//planner.openkaldera.org/tasks/"+id || x["title"] != "Check the vault" || x["created_by"] != analyst {
		t.Fatalf("%v", x)
	}
	if w := strs(x["watchers"]); len(w) != 2 || w[0] != analyst || w[1] != operator {
		t.Errorf("watchers %v", w)
	}
	var n struct {
		Notifications []Notification
		Unread        int
	}
	fx.do("GET", "/v1/notifications", operatorTok, nil, &n)
	if n.Unread != 1 || n.Notifications[0].Kind != "assigned" || n.Notifications[0].By != analyst || n.Notifications[0].TaskID != id {
		t.Errorf("assignee not told: %+v", n)
	}
}

func TestTaskValidation(t *testing.T) {
	fx := newFixture(t)
	fx.refused(400, "title is required", "POST", "/v1/tasks", analystTok, map[string]any{})
	fx.refused(400, "unknown field owner", "POST", "/v1/tasks", analystTok, map[string]any{"title": "x", "owner": "me"})
	fx.refused(400, "the body must be a JSON object", "POST", "/v1/tasks", analystTok, "[1]")
	fx.refused(400, "kind must be one of", "POST", "/v1/tasks", analystTok, map[string]any{"title": "x", "kind": "party"})
	fx.refused(400, "start is after due", "POST", "/v1/tasks", analystTok, map[string]any{"title": "x", "start": fx.day(3), "due": fx.day(1)})
	fx.refused(400, "due must be a date", "POST", "/v1/tasks", analystTok, map[string]any{"title": "x", "due": "tomorrow"})
	fx.refused(400, "a recurring task needs a due date", "POST", "/v1/tasks", analystTok, map[string]any{"title": "x", "recurrence": map[string]any{"every": 1, "unit": "week"}})
	fx.refused(400, "is not in the people directory", "POST", "/v1/tasks", analystTok, map[string]any{"title": "x", "assignees": []string{"nobody@example.org"}})
	fx.refused(400, "estimate_hours must be a number from 0 to 1000", "POST", "/v1/tasks", analystTok, map[string]any{"title": "x", "estimate_hours": 2000})
	fx.refused(400, "a link must be an http or https URL", "POST", "/v1/tasks", analystTok, map[string]any{"title": "x", "links": []any{map[string]any{"url": "ftp://x"}}})
	fx.refused(404, "plan not found", "POST", "/v1/tasks", analystTok, map[string]any{"title": "x", "plan_id": "plan-nope"})
	fx.refused(404, "task not found", "PATCH", "/v1/tasks/t-nope", analystTok, map[string]any{"title": "x"})
	fx.refused(400, "stations: ST99 is not a station in the registry", "POST", "/v1/tasks", analystTok, map[string]any{"title": "x", "stations": []string{"ST99"}})
	fx.refused(400, "assets: ast-nope is not an asset", "POST", "/v1/tasks", analystTok, map[string]any{"title": "x", "assets": []string{"ast-nope"}})
	fx.reg.down = true
	fx.refused(503, "the registry cannot be reached", "POST", "/v1/tasks", analystTok, map[string]any{"title": "x", "sites": []string{"site-st01"}})
	fx.reg.down = false
	x := fx.task(analystTok, map[string]any{"title": "x", "stations": []string{"ST01"}, "sites": []string{"site-post"}, "assets": []string{"ast-tilt", "ins-batt"}})
	if len(strs(x["assets"])) != 2 || strs(x["sites"])[0] != "site-post" {
		t.Errorf("%v", x)
	}
	var list struct{ Tasks []Task }
	fx.do("GET", "/v1/tasks?asset=ins-batt", viewerTok, nil, &list)
	if len(list.Tasks) != 1 {
		t.Errorf("filter by asset: %d", len(list.Tasks))
	}
	fx.do("GET", "/v1/tasks?site=site-st02", viewerTok, nil, &list)
	if len(list.Tasks) != 0 {
		t.Errorf("filter by site: %d", len(list.Tasks))
	}
}

func TestDependenciesAndSubtasks(t *testing.T) {
	fx := newFixture(t)
	a := fx.task(analystTok, map[string]any{"title": "a"})["id"].(string)
	b := fx.task(analystTok, map[string]any{"title": "b", "depends_on": []string{a}})["id"].(string)
	fx.refused(409, "this dependency would make a cycle", "PATCH", "/v1/tasks/"+a, analystTok, map[string]any{"depends_on": []string{b}})
	fx.refused(400, "a task cannot depend on itself", "PATCH", "/v1/tasks/"+a, analystTok, map[string]any{"depends_on": []string{a}})
	fx.refused(409, "blocked by unfinished tasks: a", "PATCH", "/v1/tasks/"+b, analystTok, map[string]any{"status": "done"})

	sub := fx.task(analystTok, map[string]any{"title": "sub", "parent_id": b})["id"].(string)
	fx.refused(400, "subtasks cannot have subtasks", "POST", "/v1/tasks", analystTok, map[string]any{"title": "x", "parent_id": sub})
	fx.refused(400, "a task with subtasks cannot become a subtask", "PATCH", "/v1/tasks/"+b, analystTok, map[string]any{"parent_id": a})
	fx.must(200, "PATCH", "/v1/tasks/"+a, analystTok, map[string]any{"status": "done"})
	fx.refused(409, "1 subtask(s) are not done yet", "PATCH", "/v1/tasks/"+b, analystTok, map[string]any{"status": "done"})
	fx.must(200, "PATCH", "/v1/tasks/"+sub, analystTok, map[string]any{"status": "done"})
	done := fx.must(200, "PATCH", "/v1/tasks/"+b, analystTok, map[string]any{"status": "done"})
	if done["completed_at"] != fx.today() {
		t.Errorf("completed_at %v", done["completed_at"])
	}

	// Deleting a task deletes its subtasks, and others stop depending on it.
	c := fx.task(analystTok, map[string]any{"title": "c", "depends_on": []string{b}})["id"].(string)
	fx.must(204, "DELETE", "/v1/tasks/"+b, operatorTok, nil)
	fx.must(404, "GET", "/v1/tasks/"+sub, viewerTok, nil)
	if deps := fx.must(200, "GET", "/v1/tasks/"+c, viewerTok, nil)["depends_on"].([]any); len(deps) != 0 {
		t.Errorf("still depends on a deleted task: %v", deps)
	}
}

func TestStatusActivityAndBlockedReason(t *testing.T) {
	fx := newFixture(t)
	id := fx.task(analystTok, map[string]any{"title": "x"})["id"].(string)
	fx.must(200, "PATCH", "/v1/tasks/"+id, analystTok, map[string]any{"status": "blocked", "blocked_reason": "No road", "priority": "high", "due": fx.day(2)})
	x := fx.must(200, "PATCH", "/v1/tasks/"+id, operatorTok, map[string]any{"status": "in_progress", "title": "y"})
	if x["blocked_reason"] != "" {
		t.Errorf("leaving blocked kept the reason: %v", x["blocked_reason"])
	}
	var kinds []string
	for _, a := range x["activity"].([]any) {
		kinds = append(kinds, a.(map[string]any)["kind"].(string))
	}
	if got := strings.Join(kinds, ","); got != "created,priority,due,status,title,status" {
		t.Errorf("activity %s", got)
	}
}

func TestRecurringTaskOpensTheNextOccurrence(t *testing.T) {
	fx := newFixture(t)
	x := fx.task(analystTok, map[string]any{"title": "Weekly check", "start": fx.day(-1), "due": fx.day(1), "recurrence": map[string]any{"every": 1, "unit": "week"},
		"checklist": []any{map[string]any{"text": "One", "done": true}}})
	done := fx.must(200, "PATCH", "/v1/tasks/"+x["id"].(string), analystTok, map[string]any{"status": "done"})
	if done["recurrence"] != nil {
		t.Errorf("the done task still recurs")
	}
	var list struct{ Tasks []Task }
	fx.do("GET", "/v1/tasks?status=todo", viewerTok, nil, &list)
	if len(list.Tasks) != 1 {
		t.Fatalf("next occurrence: %d", len(list.Tasks))
	}
	next := list.Tasks[0]
	if *next.Due != fx.day(8) || *next.Start != fx.day(6) || next.Checklist[0].Done || next.Recurrence == nil || next.Activity[0].Kind != "recurred" {
		t.Errorf("%+v", next)
	}
}

func TestBulkIsAllOrNothing(t *testing.T) {
	fx := newFixture(t)
	a := fx.task(analystTok, map[string]any{"title": "a"})["id"].(string)
	b := fx.task(analystTok, map[string]any{"title": "b", "depends_on": []string{a}})["id"].(string)
	// a then b passes: b's dependency is done by the time b is changed. b then a is refused at b, and a, changed
	// after it in the same request, stays as it was.
	fx.refused(404, "task not found", "POST", "/v1/tasks/bulk", analystTok, map[string]any{"ids": []string{a, b, "t-nope"}, "patch": map[string]any{"priority": "high"}})
	fx.refused(409, "blocked by unfinished tasks", "POST", "/v1/tasks/bulk", analystTok, map[string]any{"ids": []string{b, a}, "patch": map[string]any{"status": "done"}})
	if got := fx.must(200, "GET", "/v1/tasks/"+a, viewerTok, nil); got["status"] != "todo" || got["priority"] != "normal" {
		t.Errorf("a changed though the bulk edit was refused: %v", got)
	}
	fx.refused(400, "bulk edit cannot change title", "POST", "/v1/tasks/bulk", analystTok, map[string]any{"ids": []string{a}, "patch": map[string]any{"title": "x"}})
	fx.refused(400, "ids must name 1 to 200 tasks", "POST", "/v1/tasks/bulk", analystTok, map[string]any{"ids": []string{}, "patch": map[string]any{}})
	out := fx.must(200, "POST", "/v1/tasks/bulk", analystTok, map[string]any{"ids": []string{a, b}, "patch": map[string]any{"priority": "urgent", "assignees": []string{viewer}}})
	if len(out["tasks"].([]any)) != 2 {
		t.Errorf("%v", out)
	}
}

func TestCommentsMentionAndTellWatchers(t *testing.T) {
	fx := newFixture(t)
	id := fx.task(analystTok, map[string]any{"title": "x", "assignees": []string{operator}})["id"].(string)
	fx.must(204, "POST", "/v1/notifications/read", operatorTok, nil)
	fx.clock = fx.clock.Add(time.Minute)
	x := fx.must(201, "POST", "/v1/tasks/"+id+"/comments", adminTok, map[string]any{"body": "Ask @rita.reviewer and @oscar.operator@example.org."})
	c := x["comments"].([]any)[0].(map[string]any)
	if c["by"] != admin || len(c["mentions"].([]any)) != 2 {
		t.Errorf("%v", c)
	}
	kindOf := func(tok string) string {
		var n struct{ Notifications []Notification }
		fx.do("GET", "/v1/notifications", tok, nil, &n)
		if len(n.Notifications) == 0 {
			return ""
		}
		return n.Notifications[0].Kind
	}
	if kindOf(reviewerTok) != "mention" || kindOf(operatorTok) != "mention" || kindOf(analystTok) != "comment" || kindOf(adminTok) != "" {
		t.Errorf("reviewer %s, operator %s, analyst %s, admin %s", kindOf(reviewerTok), kindOf(operatorTok), kindOf(analystTok), kindOf(adminTok))
	}
	if !strings.Contains(strings.Join(strs(x["watchers"]), ","), admin) {
		t.Errorf("the commenter does not watch")
	}
	fx.refused(400, "body is required", "POST", "/v1/tasks/"+id+"/comments", adminTok, map[string]any{"body": " "})
}

func TestTimeLog(t *testing.T) {
	fx := newFixture(t)
	id := fx.task(analystTok, map[string]any{"title": "x"})["id"].(string)
	fx.must(201, "POST", "/v1/tasks/"+id+"/time", analystTok, map[string]any{"hours": 2.5, "note": "bench"})
	x := fx.must(201, "POST", "/v1/tasks/"+id+"/time", analystTok, map[string]any{"hours": 1, "day": fx.day(-1)})
	if x["logged_hours"] != 3.5 {
		t.Errorf("logged %v", x["logged_hours"])
	}
	fx.refused(400, "time cannot be logged for a future day", "POST", "/v1/tasks/"+id+"/time", analystTok, map[string]any{"hours": 1, "day": fx.day(1)})
	fx.refused(400, "hours must be a number from 0.25 to 24", "POST", "/v1/tasks/"+id+"/time", analystTok, map[string]any{"hours": 30})
	fx.refused(400, "hours is required", "POST", "/v1/tasks/"+id+"/time", analystTok, map[string]any{})
}

func TestTaskFilters(t *testing.T) {
	fx := newFixture(t)
	fx.task(analystTok, map[string]any{"title": "Radio at ST01", "stations": []string{"ST01"}, "due": fx.day(1), "priority": "high"})
	fx.task(analystTok, map[string]any{"title": "Battery", "kind": "repair", "assignees": []string{operator}, "due": fx.day(5)})
	fx.task(analystTok, map[string]any{"title": "Report", "description": "monthly radio summary"})
	count := func(q string) int {
		var list struct{ Tasks []Task }
		fx.do("GET", "/v1/tasks?"+q, viewerTok, nil, &list)
		return len(list.Tasks)
	}
	for q, want := range map[string]int{"": 3, "q=radio": 2, "q=st01": 1, "kind=repair&kind=task": 3, "priority=high": 1, "assignee=" + operator: 1,
		"station=ST01": 1, "due_from=" + fx.day(2): 1, "due_to=" + fx.day(2): 1, "status=done": 0} {
		if got := count(q); got != want {
			t.Errorf("%q: %d, want %d", q, got, want)
		}
	}
}

func TestTaskTemplates(t *testing.T) {
	fx := newFixture(t)
	tpl := fx.must(201, "POST", "/v1/task-templates", analystTok, map[string]any{"title": "Battery swap", "kind": "repair", "priority": "high",
		"checklist": []string{"Isolate", "Swap"}, "estimate_hours": 3, "recurrence": map[string]any{"every": 6, "unit": "month"}})
	fx.refused(409, "already exists", "POST", "/v1/task-templates", analystTok, map[string]any{"title": "battery SWAP"})
	x := fx.task(analystTok, map[string]any{"template_id": tpl["id"], "title": "Battery swap at ST02", "due": fx.day(3)})
	if x["kind"] != "repair" || x["priority"] != "high" || len(x["checklist"].([]any)) != 2 || x["recurrence"] == nil || x["title"] != "Battery swap at ST02" {
		t.Errorf("%v", x)
	}
	// Without a due day the template's repetition is left out, rather than refusing the task.
	if y := fx.task(analystTok, map[string]any{"template_id": tpl["id"]}); y["recurrence"] != nil {
		t.Errorf("%v", y["recurrence"])
	}
	fx.refused(404, "task template not found", "POST", "/v1/tasks", analystTok, map[string]any{"template_id": "tt-nope"})
	fx.must(403, "DELETE", "/v1/task-templates/"+tpl["id"].(string), analystTok, nil)
	fx.must(204, "DELETE", "/v1/task-templates/"+tpl["id"].(string), operatorTok, nil)
	if l := fx.must(200, "GET", "/v1/task-templates", viewerTok, nil)["task_templates"].([]any); len(l) != 0 {
		t.Errorf("%v", l)
	}
}

func TestActivityFeed(t *testing.T) {
	fx := newFixture(t)
	id := fx.task(analystTok, map[string]any{"title": "x"})["id"].(string)
	fx.clock = fx.clock.Add(time.Second)
	fx.must(200, "PATCH", "/v1/tasks/"+id, operatorTok, map[string]any{"status": "in_progress"})
	fx.clock = fx.clock.Add(time.Second)
	fx.must(201, "POST", "/v1/tasks/"+id+"/comments", operatorTok, map[string]any{"body": "on my way"})
	var out struct {
		Activity []FeedEntry
		Next     string
	}
	fx.do("GET", "/v1/activity?limit=2", viewerTok, nil, &out)
	if len(out.Activity) != 2 || out.Activity[0].Kind != "comment" || out.Activity[0].By != operator || out.Activity[1].Kind != "status" || out.Next == "" {
		t.Fatalf("%+v", out)
	}
	fx.do("GET", "/v1/activity?before="+url.QueryEscape(out.Next), viewerTok, nil, &out)
	if len(out.Activity) != 1 || out.Activity[0].Kind != "created" {
		t.Errorf("%+v", out)
	}
}

// A token exchanged for an app reaches only what the app declared.
func TestAppTokensAreNarrowed(t *testing.T) {
	fx := newFixture(t)
	authztest.ExternalApps(fx.svc.Authz, map[string][]string{"reader": {"planner.tasks.list"}})
	tok := authztest.AppToken(t, fx.svc.Auth, admin, "reader")
	fx.must(200, "GET", "/v1/tasks", tok, nil)
	fx.must(403, "POST", "/v1/tasks", tok, map[string]any{"title": "x"})
}

func TestOperatorsAndAnalystsBothEditTasks(t *testing.T) {
	fx := newFixture(t)
	for _, tok := range []string{opsOnlyTok, analystTok} {
		task := fx.task(tok, map[string]any{"title": "Check the solar charger", "kind": "maintenance"})
		id := task["id"].(string)
		if got := fx.must(http.StatusOK, "PATCH", "/v1/tasks/"+id, tok, map[string]any{"status": "in_progress"}); got["status"] != "in_progress" {
			t.Fatalf("%s: status %v", tok, got["status"])
		}
		fx.must(http.StatusCreated, "POST", "/v1/tasks/"+id+"/comments", tok, map[string]any{"body": "On site."})
	}
	fx.must(http.StatusForbidden, "POST", "/v1/tasks", viewerTok, map[string]any{"title": "Not allowed", "kind": "task"})
}
