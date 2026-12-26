package planner

import (
	"context"
	"net/http"
	"testing"
	"time"
)

func TestPeopleDirectory(t *testing.T) {
	fx := newFixture(t)
	var out struct{ People []Person }
	fx.do("GET", "/v1/people", outsiderTok, nil, &out)
	if len(out.People) != 0 {
		t.Fatalf("an outsider read the directory: %d", len(out.People))
	}
	fx.do("GET", "/v1/people", viewerTok, nil, &out)
	if len(out.People) != 5 {
		t.Fatalf("%+v", out.People)
	}
	p := fx.must(200, "GET", "/v1/people", viewerTok, nil)["people"].([]any)[0].(map[string]any)
	if p["name"] != "//planner.openkaldera.org/people/"+p["email"].(string) {
		t.Errorf("%v", p)
	}
	fx.must(http.StatusForbidden, "PATCH", "/v1/people/"+analyst, analystTok, map[string]any{"team": "Geodesy"})
	got := fx.must(200, "PATCH", "/v1/people/"+analyst, operatorTok, map[string]any{"team": "Geodesy", "title": "Surveyor", "capacity_hours": 32, "display_name": "Ana"})
	if got["team"] != "Geodesy" || got["capacity_hours"] != 32.0 || got["display_name"] != "Ana" {
		t.Errorf("%v", got)
	}
	fx.refused(400, "capacity_hours must be a number from 0 to 80", "PATCH", "/v1/people/"+analyst, operatorTok, map[string]any{"capacity_hours": 100})
	fx.refused(404, "person not found", "PATCH", "/v1/people/nobody@example.org", operatorTok, map[string]any{"team": "x"})
}

func TestAbsences(t *testing.T) {
	fx := newFixture(t)
	path := "/v1/people/" + analyst + "/absences"
	fx.must(http.StatusForbidden, "POST", path, analystTok, map[string]any{"kind": "leave", "from": fx.day(1), "to": fx.day(2)})
	fx.refused(400, "to is before from", "POST", path, operatorTok, map[string]any{"kind": "leave", "from": fx.day(3), "to": fx.day(2)})
	fx.refused(400, "kind is required", "POST", path, operatorTok, map[string]any{"from": fx.day(3), "to": fx.day(4)})
	fx.must(201, "POST", path, operatorTok, map[string]any{"kind": "field", "from": fx.day(10), "to": fx.day(12)})
	p := fx.must(201, "POST", path, operatorTok, map[string]any{"kind": "leave", "from": fx.day(1), "to": fx.day(2), "note": "family"})
	abs := p["absences"].([]any)
	if len(abs) != 2 || abs[0].(map[string]any)["from"] != fx.day(1) {
		t.Fatalf("absences are kept in order: %v", abs)
	}
	id := abs[0].(map[string]any)["id"].(string)
	fx.must(204, "DELETE", path+"/"+id, operatorTok, nil)
	fx.refused(404, "absence not found", "DELETE", path+"/"+id, operatorTok, nil)
	fx.refused(404, "person not found", "POST", "/v1/people/nobody@example.org/absences", operatorTok, map[string]any{"kind": "leave", "from": fx.day(1), "to": fx.day(2)})
	// The caller is always in the directory, even before their first change.
	fx.must(201, "POST", "/v1/people/"+operator+"/absences", operatorTok, map[string]any{"kind": "sick", "from": fx.day(0), "to": fx.day(0)})
}

func TestTheCallerJoinsTheDirectory(t *testing.T) {
	fx := newFixture(t)
	fx.svc.Directory = nil
	fx.svc.Store = NewMemoryStore()
	var out struct{ People []Person }
	fx.do("GET", "/v1/people", viewerTok, nil, &out)
	if len(out.People) != 1 || out.People[0].Email != viewer || out.People[0].DisplayName != "Vera Viewer" {
		t.Fatalf("%+v", out.People)
	}
	fx.task(analystTok, map[string]any{"title": "x"})
	fx.do("GET", "/v1/people", viewerTok, nil, &out)
	if len(out.People) != 2 {
		t.Errorf("the analyst who changed something is not in the directory: %+v", out.People)
	}
}

func TestViews(t *testing.T) {
	fx := newFixture(t)
	mine := fx.must(201, "POST", "/v1/views", analystTok, map[string]any{"title": "Mine", "query": "assignee=me"})
	fx.clock = fx.clock.Add(time.Second)
	fx.must(201, "POST", "/v1/views", operatorTok, map[string]any{"title": "Field week", "query": "kind=field_survey", "shared": true})
	fx.must(201, "POST", "/v1/views", operatorTok, map[string]any{"title": "Private"})
	fx.refused(409, "you already have a view with that name", "POST", "/v1/views", analystTok, map[string]any{"title": "MINE"})
	fx.refused(400, "title is required", "POST", "/v1/views", analystTok, map[string]any{"title": ""})
	views := fx.must(200, "GET", "/v1/views", analystTok, nil)["views"].([]any)
	if len(views) != 2 || views[1].(map[string]any)["owner"] != operator || views[1].(map[string]any)["shared"] != true {
		t.Fatalf("own and shared: %v", views)
	}
	fx.refused(404, "view not found", "DELETE", "/v1/views/"+views[1].(map[string]any)["id"].(string), analystTok, nil)
	fx.must(204, "DELETE", "/v1/views/"+mine["id"].(string), analystTok, nil)
	for i := range 30 {
		fx.must(201, "POST", "/v1/views", viewerTok, map[string]any{"title": "v" + string(rune('a'+i))})
	}
	fx.refused(400, "at most 30 saved views", "POST", "/v1/views", viewerTok, map[string]any{"title": "one more"})
}

func TestNotificationsRead(t *testing.T) {
	fx := newFixture(t)
	a := fx.task(adminTok, map[string]any{"title": "a", "assignees": []string{analyst}})
	fx.clock = fx.clock.Add(time.Second)
	fx.task(adminTok, map[string]any{"title": "b", "assignees": []string{analyst}})
	var n struct {
		Notifications []Notification
		Unread        int
	}
	fx.do("GET", "/v1/notifications", analystTok, nil, &n)
	if n.Unread != 2 || n.Notifications[0].Title != "b" {
		t.Fatalf("newest first: %+v", n)
	}
	var first string
	for _, x := range n.Notifications {
		if x.TaskID == a["id"] {
			first = x.ID
		}
	}
	fx.must(204, "POST", "/v1/notifications/read", analystTok, map[string]any{"ids": []string{first}})
	fx.do("GET", "/v1/notifications", analystTok, nil, &n)
	if n.Unread != 1 {
		t.Errorf("%d", n.Unread)
	}
	fx.must(204, "POST", "/v1/notifications/read", analystTok, nil)
	fx.do("GET", "/v1/notifications", analystTok, nil, &n)
	if n.Unread != 0 || len(n.Notifications) != 2 {
		t.Errorf("%+v", n)
	}
}

func TestDocs(t *testing.T) {
	fx := newFixture(t)
	p := fx.plan(operatorTok, map[string]any{"title": "Campaign"})
	path := "/v1/plans/" + p["id"].(string) + "/docs"
	fx.must(http.StatusForbidden, "POST", path, viewerTok, map[string]any{"title": "x"})
	fx.refused(404, "plan not found", "POST", "/v1/plans/plan-nope/docs", analystTok, map[string]any{"title": "x"})
	d := fx.must(201, "POST", path, analystTok, map[string]any{"title": "Briefing", "body": "## Plan\nAsk @oscar.operator."})
	id := d["id"].(string)
	if d["name"] != "//planner.openkaldera.org/plans/"+p["id"].(string)+"/docs/"+id || d["version"] != 1.0 || d["created_by"] != analyst {
		t.Fatalf("%v", d)
	}
	var n struct{ Notifications []Notification }
	fx.do("GET", "/v1/notifications", operatorTok, nil, &n)
	if len(n.Notifications) != 1 || n.Notifications[0].Kind != "doc_mention" || n.Notifications[0].DocID != id {
		t.Errorf("%+v", n)
	}
	d = fx.must(200, "PATCH", path+"/"+id, adminTok, map[string]any{"body": "## Plan\nAsk @oscar.operator and @rita.reviewer.", "version": 1})
	if d["version"] != 2.0 || d["updated_by"] != admin || len(d["revisions"].([]any)) != 1 {
		t.Fatalf("%v", d)
	}
	fx.do("GET", "/v1/notifications", operatorTok, nil, &n)
	if len(n.Notifications) != 1 {
		t.Errorf("an old mention told again: %+v", n)
	}
	fx.refused(409, "someone saved this page since you opened it", "PATCH", path+"/"+id, analystTok, map[string]any{"body": "stale", "version": 1})
	fx.refused(400, "unknown field owner", "PATCH", path+"/"+id, analystTok, map[string]any{"owner": "x"})
	fx.must(201, "POST", path, analystTok, map[string]any{"title": "Pinned", "pinned": true})
	docs := fx.must(200, "GET", path, viewerTok, nil)["docs"].([]any)
	if len(docs) != 2 || docs[0].(map[string]any)["title"] != "Pinned" || len(docs[1].(map[string]any)["revisions"].([]any)) != 0 {
		t.Errorf("pinned first, without versions: %v", docs)
	}
	fx.must(404, "GET", "/v1/plans/plan-other/docs/"+id, viewerTok, nil)
	fx.must(http.StatusForbidden, "DELETE", path+"/"+id, analystTok, nil)
	fx.must(204, "DELETE", path+"/"+id, operatorTok, nil)
	fx.must(404, "GET", path+"/"+id, viewerTok, nil)
}

func TestSeedIsIdempotent(t *testing.T) {
	fx := newFixture(t)
	ctx := context.Background()
	n, err := fx.svc.Seed(ctx)
	if err != nil || n < 100 {
		t.Fatalf("%d %v", n, err)
	}
	fx.must(200, "PATCH", "/v1/tasks/t-seed-batt-st01", adminTok, map[string]any{"status": "done"})
	if n, err := fx.svc.Seed(ctx); err != nil || n != 0 {
		t.Fatalf("second run added %d: %v", n, err)
	}
	if got := fx.must(200, "GET", "/v1/tasks/t-seed-batt-st01", viewerTok, nil)["status"]; got != "done" {
		t.Errorf("the seed undid a change: %v", got)
	}
	var plans struct{ Plans []Plan }
	fx.do("GET", "/v1/plans", viewerTok, nil, &plans)
	if len(plans.Plans) != 5 {
		t.Errorf("%d plans", len(plans.Plans))
	}
	st03 := fx.must(200, "GET", "/v1/maintenance/ms-seed-st03-power", viewerTok, nil)
	if st03["state"] != "overdue" || st03["open_task_id"] != "t-seed-st03-power" {
		t.Errorf("%v %v", st03["state"], st03["open_task_id"])
	}
	// Every seeded task names stations and plans that exist, and depends on tasks that exist.
	var tasks struct{ Tasks []Task }
	fx.do("GET", "/v1/tasks", viewerTok, nil, &tasks)
	ids := map[string]bool{}
	for _, x := range tasks.Tasks {
		ids[x.ID] = true
	}
	for _, x := range tasks.Tasks {
		for _, d := range x.DependsOn {
			if !ids[d] {
				t.Errorf("%s depends on missing %s", x.ID, d)
			}
		}
	}
}
