package planner

import (
	"context"
	"net/http"
	"testing"
)

func (fx *fixture) schedule(body map[string]any) map[string]any {
	fx.t.Helper()
	return fx.must(http.StatusCreated, "POST", "/v1/maintenance", operatorTok, body)
}

func TestScheduleIsAtARegistryPlace(t *testing.T) {
	fx := newFixture(t)
	s := fx.schedule(map[string]any{"station": "ST01", "title": "Power check", "every": 1, "asset_id": "ins-batt"})
	if s["site_id"] != "site-st01" || s["asset_id"] != "ins-batt" || s["state"] != "never" || s["next_due"] != nil {
		t.Fatalf("%v", s)
	}
	p := fx.schedule(map[string]any{"site_id": "site-post", "title": "Lens cleaning", "every": 2, "unit": "week", "asset_id": "ast-cam"})
	if p["station"] != "" || p["name"] != "//planner.openkaldera.org/maintenance/"+p["id"].(string) {
		t.Errorf("%v", p)
	}
	st := fx.schedule(map[string]any{"site_id": "site-st02", "title": "Site clearing", "every": 3, "last_done": fx.day(-10)})
	if st["station"] != "ST02" || st["state"] != "ok" {
		t.Errorf("a station place takes its code: %v", st)
	}
	fx.refused(400, "station is required", "POST", "/v1/maintenance", operatorTok, map[string]any{"title": "x", "every": 1})
	fx.refused(400, "every is required", "POST", "/v1/maintenance", operatorTok, map[string]any{"station": "ST01", "title": "y"})
	fx.refused(400, "station: ST99 is not a station in the registry", "POST", "/v1/maintenance", operatorTok, map[string]any{"station": "ST99", "title": "x", "every": 1})
	fx.refused(400, "asset_id: ast-cam is not at this place", "POST", "/v1/maintenance", operatorTok, map[string]any{"station": "ST01", "title": "x", "every": 1, "asset_id": "ast-cam"})
	fx.refused(400, "station ST02 is not the station at site-st01", "POST", "/v1/maintenance", operatorTok, map[string]any{"station": "ST02", "site_id": "site-st01", "title": "x", "every": 1})
	fx.refused(409, "already has a schedule with that title", "POST", "/v1/maintenance", operatorTok, map[string]any{"site_id": "site-st01", "title": "power CHECK", "every": 1})
	fx.refused(400, "last_done cannot be in the future", "POST", "/v1/maintenance", operatorTok, map[string]any{"station": "ST01", "title": "z", "every": 1, "last_done": fx.day(1)})
	fx.must(http.StatusForbidden, "POST", "/v1/maintenance", analystTok, map[string]any{"station": "ST01", "title": "z", "every": 1})

	// Moving the work to an asset elsewhere is checked against the schedule's place.
	fx.refused(400, "not at this place", "PATCH", "/v1/maintenance/"+s["id"].(string), operatorTok, map[string]any{"asset_id": "ast-cam"})
	moved := fx.must(200, "PATCH", "/v1/maintenance/"+s["id"].(string), operatorTok, map[string]any{"asset_id": "ast-tilt", "every": 2, "unit": "month"})
	if moved["asset_id"] != "ast-tilt" || moved["every"] != 2.0 {
		t.Errorf("%v", moved)
	}
	var out struct{ Schedules []Schedule }
	fx.do("GET", "/v1/maintenance?asset=ast-cam", viewerTok, nil, &out)
	if len(out.Schedules) != 1 || out.Schedules[0].Title != "Lens cleaning" {
		t.Errorf("%+v", out)
	}
	fx.do("GET", "/v1/maintenance?station=ST01&station=ST02", viewerTok, nil, &out)
	if len(out.Schedules) != 2 {
		t.Errorf("%d", len(out.Schedules))
	}
	fx.do("GET", "/v1/maintenance?site=site-post", viewerTok, nil, &out)
	if len(out.Schedules) != 1 {
		t.Errorf("%d", len(out.Schedules))
	}
}

func TestMaintenanceStates(t *testing.T) {
	fx := newFixture(t)
	for _, c := range []struct {
		last, want string
	}{{fx.day(-40), "overdue"}, {fx.day(-20), "due_soon"}, {fx.day(-1), "ok"}} {
		s := fx.schedule(map[string]any{"station": "ST01", "title": "check " + c.last, "every": 1, "unit": "month", "last_done": c.last})
		if s["state"] != c.want || s["next_due"] != addMonths(c.last, 1) {
			t.Errorf("%s: %v %v", c.last, s["state"], s["next_due"])
		}
	}
}

func TestRecordVisitAndTheRegistry(t *testing.T) {
	fx := newFixture(t)
	s := fx.schedule(map[string]any{"station": "ST01", "title": "Power check", "every": 1, "unit": "month", "last_done": fx.day(-40),
		"checklist": []string{"Voltage", "Panel"}, "default_assignee": analyst, "estimate_hours": 2, "asset_id": "ins-batt", "work_type": "inspection"})
	path := "/v1/maintenance/" + s["id"].(string)
	fx.must(http.StatusForbidden, "POST", path+"/done", viewerTok, nil)
	task := fx.must(201, "POST", path+"/task", analystTok, nil)
	if task["priority"] != "high" || task["due"] != fx.today() || strs(task["assignees"])[0] != analyst || len(task["checklist"].([]any)) != 2 ||
		strs(task["assets"])[0] != "ins-batt" || task["title"] != "Power check (ST01)" {
		t.Errorf("an overdue visit's task: %v", task)
	}
	fx.refused(409, "already has an open task", "POST", path+"/task", analystTok, nil)
	fx.refused(400, "a visit cannot be recorded in the future", "POST", path+"/done", analystTok, map[string]any{"day": fx.day(1)})
	fx.refused(400, "a later visit is already recorded", "POST", path+"/done", analystTok, map[string]any{"day": fx.day(-41)})

	done := fx.must(200, "POST", path+"/done", analystTok, map[string]any{"notes": "Swapped a fuse", "results": []any{map[string]any{"text": "Voltage", "ok": true}}})
	entry := done["log"].([]any)[0].(map[string]any)
	if done["last_done"] != fx.today() || done["open_task_id"] != "" || entry["on_time"] != false || entry["due"] != addMonths(fx.day(-40), 1) ||
		entry["task_id"] != task["id"] || entry["by"] != analyst || entry["registry_status"] != "recorded" || entry["registry_event_id"] != "ev-1" {
		t.Fatalf("%v", done)
	}
	if got := fx.must(200, "GET", "/v1/tasks/"+task["id"].(string), viewerTok, nil)["status"]; got != "done" {
		t.Errorf("the open task was not closed: %v", got)
	}
	w := fx.reg.written[0]
	if w.objectType != "site" || w.objectID != "site-st01" || w.entry.Concerns != "ins-batt" || w.token != analystTok || w.entry.Summary != "Power check" ||
		w.entry.WorkType != "inspection" {
		t.Errorf("an instrument's work is recorded on its place: %+v", w)
	}

	// An asset's own record; the caller may not write there; or chose not to.
	a := fx.schedule(map[string]any{"site_id": "site-post", "title": "Lens", "every": 2, "unit": "week", "asset_id": "ast-cam"})
	fx.reg.refuse["asset/ast-cam"] = true
	r := fx.must(200, "POST", "/v1/maintenance/"+a["id"].(string)+"/done", analystTok, nil)
	if got := r["log"].([]any)[0].(map[string]any)["registry_status"]; got != "forbidden" {
		t.Errorf("%v", got)
	}
	delete(fx.reg.refuse, "asset/ast-cam")
	fx.clock = fx.clock.AddDate(0, 0, 1)
	r = fx.must(200, "POST", "/v1/maintenance/"+a["id"].(string)+"/done", analystTok, map[string]any{"record_in_registry": false})
	if got := r["log"].([]any)[0].(map[string]any)["registry_status"]; got != "skipped" || len(fx.reg.written) != 1 {
		t.Errorf("%v %d", got, len(fx.reg.written))
	}
	fx.reg.down = true
	fx.clock = fx.clock.AddDate(0, 0, 1)
	r = fx.must(200, "POST", "/v1/maintenance/"+a["id"].(string)+"/done", analystTok, nil)
	if got := r["log"].([]any)[0].(map[string]any)["registry_status"]; got != "unavailable" {
		t.Errorf("%v", got)
	}
}

func TestCompletingTheTaskRecordsTheVisit(t *testing.T) {
	fx := newFixture(t)
	s := fx.schedule(map[string]any{"station": "ST01", "title": "Tilt", "every": 2, "unit": "month", "asset_id": "ast-tilt", "checklist": []string{"Level"}})
	path := "/v1/maintenance/" + s["id"].(string)
	task := fx.must(201, "POST", path+"/task", analystTok, nil)
	if task["priority"] != "normal" {
		t.Errorf("a never-done schedule is not overdue: %v", task["priority"])
	}
	fx.must(200, "PATCH", "/v1/tasks/"+task["id"].(string), analystTok, map[string]any{"checklist": []any{map[string]any{"text": "Level", "done": true}}, "status": "done"})
	after := fx.must(200, "GET", path, viewerTok, nil)
	entry := after["log"].([]any)[0].(map[string]any)
	if after["last_done"] != fx.today() || after["open_task_id"] != "" || entry["task_id"] != task["id"] || entry["notes"] != "Done through task: Tilt (ST01)" ||
		entry["registry_status"] != "recorded" || entry["results"].([]any)[0].(map[string]any)["ok"] != true {
		t.Fatalf("%v", after)
	}
	if w := fx.reg.written[0]; w.objectType != "asset" || w.objectID != "ast-tilt" {
		t.Errorf("%+v", w)
	}

	// Deleting the schedule keeps its tasks, unlinked.
	fx.must(204, "DELETE", path, operatorTok, nil)
	if got := fx.must(200, "GET", "/v1/tasks/"+task["id"].(string), viewerTok, nil)["schedule_id"]; got != "" {
		t.Errorf("%v", got)
	}
	fx.must(404, "GET", path, viewerTok, nil)
}

func TestDeletingTheOpenTaskFreesTheSchedule(t *testing.T) {
	fx := newFixture(t)
	s := fx.schedule(map[string]any{"station": "ST02", "title": "Radio", "every": 6, "unit": "month"})
	path := "/v1/maintenance/" + s["id"].(string)
	task := fx.must(201, "POST", path+"/task", analystTok, nil)
	fx.must(204, "DELETE", "/v1/tasks/"+task["id"].(string), operatorTok, nil)
	if got := fx.must(200, "GET", path, viewerTok, nil)["open_task_id"]; got != "" {
		t.Errorf("%v", got)
	}
	fx.must(201, "POST", path+"/task", analystTok, nil)
}

func TestDueTasksOpenThemselves(t *testing.T) {
	fx := newFixture(t)
	fx.schedule(map[string]any{"station": "ST01", "title": "Soon", "every": 1, "unit": "month", "last_done": fx.day(-25), "auto_open_days": 7})
	fx.schedule(map[string]any{"station": "ST01", "title": "Later", "every": 1, "unit": "month", "last_done": fx.day(-5), "auto_open_days": 7})
	fx.schedule(map[string]any{"station": "ST01", "title": "Manual", "every": 1, "unit": "month", "last_done": fx.day(-40)})
	n, err := fx.svc.OpenDueTasks(context.Background())
	if err != nil || n != 1 {
		t.Fatalf("%d %v", n, err)
	}
	if n, _ := fx.svc.OpenDueTasks(context.Background()); n != 0 {
		t.Errorf("opened again: %d", n)
	}
	var list struct{ Tasks []Task }
	fx.do("GET", "/v1/tasks", viewerTok, nil, &list)
	if len(list.Tasks) != 1 || list.Tasks[0].Title != "Soon (ST01)" || list.Tasks[0].CreatedBy != "service:planner" {
		t.Errorf("%+v", list.Tasks)
	}
}
