package planner

import (
	"context"
	"net/http"
	"testing"
	"time"
)

func (fx *fixture) plan(tok string, body map[string]any) map[string]any {
	fx.t.Helper()
	return fx.must(http.StatusCreated, "POST", "/v1/plans", tok, body)
}

func TestPlanFromTemplate(t *testing.T) {
	fx := newFixture(t)
	p := fx.plan(operatorTok, map[string]any{"title": "Campaign", "template_id": "tpl-gnss-campaign", "start": fx.day(10), "stations": []string{"ST01", "ST02"}})
	id := p["id"].(string)
	if p["name"] != "//planner.openkaldera.org/plans/"+id || p["end"] != fx.day(24) || p["kind"] != "gnss" || p["status"] != "draft" {
		t.Fatalf("%v", p)
	}
	if team := p["team"].([]any); len(team) != 1 || team[0].(map[string]any)["email"] != operator || team[0].(map[string]any)["role"] != "lead" {
		t.Errorf("team %v", team)
	}
	if len(p["equipment"].([]any)) != 5 || len(p["risks"].([]any)) != 3 || p["progress"].(map[string]any)["tasks"] != 5.0 {
		t.Errorf("%v", p)
	}
	var list struct{ Tasks []Task }
	fx.do("GET", "/v1/tasks?plan="+id, viewerTok, nil, &list)
	byTitle := map[string]Task{}
	for _, x := range list.Tasks {
		byTitle[x.Title] = x
	}
	occupy := byTitle["Occupy benchmarks (two 8 h sessions each)"]
	report := byTitle["Campaign report"]
	if len(occupy.DependsOn) != 2 || *occupy.Start != fx.day(13) || len(occupy.Stations) != 2 || !report.Milestone || report.Start != nil || *report.Due != fx.day(24) {
		t.Errorf("occupy %+v report %+v", occupy, report)
	}
	fx.refused(404, "template not found", "POST", "/v1/plans", operatorTok, map[string]any{"title": "x", "template_id": "tpl-nope"})
	fx.refused(400, "end is before start", "POST", "/v1/plans", operatorTok, map[string]any{"title": "x", "start": fx.day(3), "end": fx.day(1)})
	fx.refused(400, "a plan spans at most a year", "POST", "/v1/plans", operatorTok, map[string]any{"title": "x", "start": fx.day(0), "end": fx.day(400)})
	fx.refused(400, "a person is in the team twice", "POST", "/v1/plans", operatorTok, map[string]any{"title": "x",
		"team": []any{map[string]any{"email": analyst, "role": "lead"}, map[string]any{"email": analyst, "role": "driver"}}})
	fx.refused(400, "unknown field template_id", "PATCH", "/v1/plans/"+id, operatorTok, map[string]any{"template_id": "x"})
	fx.must(http.StatusForbidden, "POST", "/v1/plans", analystTok, map[string]any{"title": "x"})
}

func TestPlanWorkflowAndFourEyes(t *testing.T) {
	fx := newFixture(t)
	id := fx.plan(adminTok, map[string]any{"title": "EDM lines", "start": fx.day(5), "end": fx.day(8)})["id"].(string)
	path := "/v1/plans/" + id
	fx.refused(409, "add objectives before submitting", "POST", path+"/submit", adminTok, nil)
	fx.must(200, "PATCH", path, adminTok, map[string]any{"objectives": "Remeasure six lines", "team": []any{map[string]any{"email": analyst, "role": "surveyor"}}})
	fx.refused(409, "name a lead before submitting", "POST", path+"/submit", adminTok, nil)
	fx.must(200, "PATCH", path, adminTok, map[string]any{"team": []any{map[string]any{"email": admin, "role": "lead"}}})
	fx.refused(409, "a draft plan cannot be approved", "POST", path+"/approve", reviewerTok, nil)
	fx.must(200, "POST", path+"/submit", adminTok, map[string]any{"comment": "ready"})

	// The reviewer is told; the person who submitted is not.
	var n struct{ Notifications []Notification }
	fx.do("GET", "/v1/notifications", reviewerTok, nil, &n)
	if len(n.Notifications) != 1 || n.Notifications[0].Kind != "plan_submitted" || n.Notifications[0].PlanID != id {
		t.Errorf("reviewer: %+v", n)
	}
	fx.do("GET", "/v1/notifications", analystTok, nil, &n)
	if len(n.Notifications) != 0 {
		t.Errorf("an analyst cannot approve but was told: %+v", n)
	}

	fx.must(http.StatusForbidden, "POST", path+"/approve", operatorTok, nil)
	fx.refused(http.StatusForbidden, "another reviewer must approve it", "POST", path+"/approve", adminTok, nil)
	fx.refused(400, "a reason is required", "POST", path+"/reject", reviewerTok, nil)
	fx.must(200, "POST", path+"/reject", reviewerTok, map[string]any{"comment": "add the reflector list"})
	fx.must(200, "POST", path+"/submit", adminTok, nil)
	fx.clock = fx.clock.Add(time.Minute)
	p := fx.must(200, "POST", path+"/approve", reviewerTok, nil)
	if p["approved_by"] != reviewer || p["approved_at"] != fx.today() || p["baseline_start"] != fx.day(5) || p["baseline_end"] != fx.day(8) {
		t.Fatalf("%v", p)
	}
	fx.do("GET", "/v1/notifications", adminTok, nil, &n)
	if n.Notifications[0].Kind != "plan_approve" {
		t.Errorf("the author was not told: %+v", n.Notifications[0])
	}
	// Later date changes keep the baseline.
	p = fx.must(200, "PATCH", path, adminTok, map[string]any{"end": fx.day(10)})
	if p["baseline_end"] != fx.day(8) || p["end"] != fx.day(10) {
		t.Errorf("%v", p)
	}
	fx.must(200, "POST", path+"/start", adminTok, nil)
	task := fx.task(analystTok, map[string]any{"title": "Measure", "plan_id": id})["id"].(string)
	fx.refused(409, "1 task(s) are still open", "POST", path+"/complete", adminTok, nil)
	p = fx.must(200, "POST", path+"/complete", adminTok, map[string]any{"force": true})
	if p["status"] != "done" || len(p["reviews"].([]any)) != 6 {
		t.Errorf("%v", p)
	}
	fx.refused(409, "a closed plan cannot be changed", "PATCH", path, adminTok, map[string]any{"title": "x"})
	fx.refused(409, "the plan is closed", "POST", "/v1/tasks", analystTok, map[string]any{"title": "x", "plan_id": id})
	fx.refused(409, "only a draft or cancelled plan can be deleted", "DELETE", path, adminTok, nil)
	fx.refused(409, "a done plan cannot be cancelled", "POST", path+"/cancel", adminTok, map[string]any{"comment": "x"})
	_ = task
}

func TestCancelReopenDelete(t *testing.T) {
	fx := newFixture(t)
	p := fx.plan(adminTok, map[string]any{"title": "Gas", "template_id": "tpl-gas-sampling", "start": fx.day(3)})
	path := "/v1/plans/" + p["id"].(string)
	fx.must(200, "POST", path+"/submit", adminTok, nil)
	fx.must(200, "POST", path+"/approve", reviewerTok, nil)
	fx.refused(400, "a reason is required", "POST", path+"/cancel", adminTok, nil)
	fx.must(200, "POST", path+"/cancel", adminTok, map[string]any{"comment": "the vent is too active"})
	r := fx.must(200, "POST", path+"/reopen", adminTok, nil)
	if r["status"] != "draft" || r["approved_by"] != "" || r["approved_at"] != nil {
		t.Errorf("%v", r)
	}
	fx.must(201, "POST", path+"/docs", analystTok, map[string]any{"title": "Notes"})
	fx.must(204, "DELETE", path, adminTok, nil)
	var list struct{ Tasks []Task }
	fx.do("GET", "/v1/tasks", viewerTok, nil, &list)
	if len(list.Tasks) != 0 {
		t.Errorf("the plan's tasks stayed: %d", len(list.Tasks))
	}
	fx.must(404, "GET", path, viewerTok, nil)
}

func TestReviewersComeFromTheAuthorizationModel(t *testing.T) {
	fx := newFixture(t)
	got := fx.svc.reviewers(context.Background())
	want := map[string]bool{admin: true, reviewer: true}
	if len(got) != len(want) {
		t.Fatalf("%v", got)
	}
	for _, e := range got {
		if !want[e] {
			t.Errorf("%s may not approve", e)
		}
	}
}

func TestListPlansAndTemplates(t *testing.T) {
	fx := newFixture(t)
	fx.plan(adminTok, map[string]any{"title": "A"})
	b := fx.plan(adminTok, map[string]any{"title": "B", "objectives": "x"})
	fx.must(200, "POST", "/v1/plans/"+b["id"].(string)+"/submit", adminTok, nil)
	var out struct{ Plans []Plan }
	fx.do("GET", "/v1/plans?status=proposed", viewerTok, nil, &out)
	if len(out.Plans) != 1 || out.Plans[0].Title != "B" || out.Plans[0].Progress == nil {
		t.Errorf("%+v", out)
	}
	tpl := fx.must(200, "GET", "/v1/templates", viewerTok, nil)["templates"].([]any)
	if len(tpl) != 3 || tpl[0].(map[string]any)["name"] != "//planner.openkaldera.org/templates/tpl-gnss-campaign" {
		t.Errorf("%v", tpl)
	}
}
