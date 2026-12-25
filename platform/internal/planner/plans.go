package planner

import (
	"log/slog"
	"math"
	"net/http"
	"slices"
	"strings"
)

var planFields = []string{"title", "kind", "objectives", "start", "end", "team", "stations", "equipment", "logistics", "risks", "template_id"}

func (s *Service) planRoutes(mux *http.ServeMux) {
	s.handle(mux, "GET /v1/templates", "planner.plans.list", s.listTemplates)
	s.handle(mux, "GET /v1/plans", "planner.plans.list", s.listPlans)
	s.handle(mux, "POST /v1/plans", "planner.plans.create", s.createPlan)
	s.handle(mux, "GET /v1/plans/{id}", "planner.plans.list", s.getPlan)
	s.handle(mux, "PATCH /v1/plans/{id}", "planner.plans.update", s.patchPlan)
	s.handle(mux, "DELETE /v1/plans/{id}", "planner.plans.update", s.deletePlan)
	for _, a := range planActions {
		perm := "planner.plans.update"
		if a == "approve" || a == "reject" {
			perm = "planner.plans.approve"
		}
		s.handle(mux, "POST /v1/plans/{id}/"+a, perm, func(c *call) { s.planAction(c, a) })
	}
}

func isPlanEditable(status string) bool { return status != "done" && status != "cancelled" }

func (c *call) applyPlan(t tx, p *Plan, b map[string]any, isNew bool) {
	for k := range b {
		if !slices.Contains(planFields, k) || (!isNew && k == "template_id") {
			bad("unknown field %s", k)
		}
	}
	if title, ok := text(b, "title", isNew, 200); ok {
		if title == "" {
			bad("title is required")
		}
		p.Title = title
	}
	if v, ok := oneOf(b, "kind", planKinds); ok {
		p.Kind = v
	}
	if v, ok := text(b, "objectives", false, 10_000); ok {
		p.Objectives = v
	}
	if v, ok := text(b, "logistics", false, 10_000); ok {
		p.Logistics = v
	}
	if v, ok := day(b, "start"); ok {
		if v == nil {
			bad("start is required")
		}
		p.Start = *v
	}
	if v, ok := day(b, "end"); ok {
		if v == nil {
			bad("end is required")
		}
		p.End = *v
	}
	if p.Start == "" || p.End == "" {
		bad("start and end are required")
	}
	if p.Start > p.End {
		bad("end is before start")
	}
	if daysBetween(p.Start, p.End) > 366 {
		bad("a plan spans at most a year")
	}
	if v, ok := stringList(b, "stations"); ok {
		p.Stations = v
	}
	if v, ok := b["team"]; ok {
		arr, isArr := v.([]any)
		if !isArr {
			bad("team must be a list")
		}
		team := make([]TeamMember, len(arr))
		emails := make([]string, len(arr))
		for i, m := range arr {
			x := asBody(m)
			email, _ := text(x, "email", true, 0)
			role, okR := oneOf(x, "role", teamRoles)
			if !okR {
				bad("team role is required")
			}
			team[i] = TeamMember{Email: email, Role: role}
			emails[i] = email
		}
		c.checkPeople(t, emails, "team")
		if len(union(nil, emails)) != len(emails) {
			bad("a person is in the team twice")
		}
		p.Team = team
	}
	if items, ok := list(b, "equipment", 200, "items"); ok {
		p.Equipment = make([]Equipment, len(items))
		for i, x := range items {
			item, _ := text(x, "item", true, 200)
			q, okQ := number(x, "quantity", 1, 10_000)
			if !okQ {
				q = 1
			}
			packed, _ := x["packed"].(bool)
			p.Equipment[i] = Equipment{ID: idOr(x, "eq"), Item: item, Quantity: int(q), Packed: packed}
		}
	}
	if items, ok := list(b, "risks", 100, "risks"); ok {
		p.Risks = make([]Risk, len(items))
		for i, x := range items {
			owner, _ := text(x, "owner", false, 0)
			if owner != "" {
				c.checkPeople(t, []string{owner}, "risk owner")
			}
			title, _ := text(x, "title", true, 300)
			l, okL := number(x, "likelihood", 1, 5)
			if !okL {
				bad("likelihood is required")
			}
			im, okI := number(x, "impact", 1, 5)
			if !okI {
				bad("impact is required")
			}
			mitigation, _ := text(x, "mitigation", false, 2000)
			status, okS := oneOf(x, "status", riskStatuses)
			if !okS {
				status = "open"
			}
			p.Risks[i] = Risk{ID: idOr(x, "r"), Title: title, Likelihood: int(math.Round(l)), Impact: int(math.Round(im)),
				Mitigation: mitigation, Owner: owner, Status: status}
		}
	}
}

// planOut adds the progress over the plan's top-level tasks.
func (c *call) planOut(t tx, p *Plan) *Plan {
	pr := &PlanProgress{}
	for _, x := range allTasks(t, map[string]string{"plan_id": p.ID}) {
		if x.ParentID != "" {
			continue
		}
		pr.Tasks++
		if x.Status == "done" {
			pr.Done++
		} else if x.Due != nil && *x.Due < c.today {
			pr.Overdue++
		}
		pr.EstimateHours += x.EstimateHours
		pr.LoggedHours += x.LoggedHours
	}
	p.Progress = pr
	return p
}

func (s *Service) listTemplates(c *call) {
	c.reply(http.StatusOK, map[string]any{"templates": planTemplates})
}

func (s *Service) listPlans(c *call) {
	statuses := c.r.URL.Query()["status"]
	out := []*Plan{}
	c.read(func(t tx) {
		for _, p := range allPlans(t) {
			if len(statuses) == 0 || slices.Contains(statuses, p.Status) {
				out = append(out, c.planOut(t, p))
			}
		}
	})
	c.reply(http.StatusOK, map[string]any{"plans": out})
}

func (s *Service) getPlan(c *call) {
	var p *Plan
	c.read(func(t tx) { p = c.planOut(t, mustPlan(t, c.path("id"))) })
	c.reply(http.StatusOK, p)
}

func (s *Service) createPlan(c *call) {
	b := c.decode(false)
	c.checkRefs(map[string]any{"stations": b["stations"]})
	var p *Plan
	c.write(func(t tx) {
		var tpl *Template
		if id, _ := b["template_id"].(string); id != "" {
			for i := range planTemplates {
				if planTemplates[i].ID == id {
					tpl = &planTemplates[i]
				}
			}
			if tpl == nil {
				notFound("template")
			}
		}
		start := c.today
		if v, ok := b["start"].(string); ok {
			start = v
		}
		p = &Plan{ID: newID("plan"), Kind: "other", Status: "draft", Start: start, End: start, Team: []TeamMember{{Email: c.actor, Role: "lead"}},
			Stations: []string{}, Equipment: []Equipment{}, Risks: []Risk{}, Reviews: []Review{}, CreatedAt: c.now, CreatedBy: c.actor, UpdatedAt: c.now}
		if tpl != nil {
			p.Kind, p.Objectives, p.TemplateID = tpl.Kind, tpl.Description, tpl.ID
			if isDay(start) {
				p.End = addDays(start, tpl.DurationDays)
			}
			for _, item := range tpl.Equipment {
				p.Equipment = append(p.Equipment, Equipment{ID: newID("eq"), Item: item, Quantity: 1})
			}
			for _, r := range tpl.Risks {
				p.Risks = append(p.Risks, Risk{ID: newID("r"), Title: r, Likelihood: 3, Impact: 3, Status: "open"})
			}
		}
		c.applyPlan(t, p, b, true)
		putPlan(t, p)
		c.feed(t, FeedEntry{Kind: "created", ObjectType: "plan", ObjectID: p.ID, PlanID: p.ID, Title: p.Title})
		if tpl != nil {
			byKey := map[string]string{}
			for _, tt := range tpl.Tasks {
				due := addDays(p.Start, tt.OffsetDays+tt.DurationDays)
				if due > p.End {
					due = p.End
				}
				var start any
				if !tt.Milestone {
					start = addDays(p.Start, tt.OffsetDays)
				}
				deps := []any{}
				for _, k := range tt.DependsOn {
					if id, ok := byKey[k]; ok {
						deps = append(deps, id)
					}
				}
				stations := []any{}
				if tt.Kind == "field_survey" || tt.Kind == "maintenance" {
					for _, st := range p.Stations {
						stations = append(stations, st)
					}
				}
				x := c.insertTask(t, map[string]any{"title": tt.Title, "kind": tt.Kind, "plan_id": p.ID, "start": start, "due": due,
					"estimate_hours": tt.EstimateHours, "milestone": tt.Milestone, "depends_on": deps, "stations": stations})
				byKey[tt.Key] = x.ID
			}
		}
		p = c.planOut(t, p)
	})
	c.audit("plan created", nameOf("survey_plan", p.ID), "title", p.Title, "template", p.TemplateID)
	c.reply(http.StatusCreated, p)
}

func (s *Service) patchPlan(c *call) {
	b := c.decode(false)
	if _, ok := b["stations"]; ok {
		c.checkRefs(map[string]any{"stations": b["stations"]})
	}
	var p *Plan
	c.write(func(t tx) {
		p = mustPlan(t, c.path("id"))
		if !isPlanEditable(p.Status) {
			conflict("a closed plan cannot be changed: reopen it first")
		}
		c.applyPlan(t, p, b, false)
		p.UpdatedAt = c.now
		putPlan(t, p)
		c.feed(t, FeedEntry{Kind: "updated", ObjectType: "plan", ObjectID: p.ID, PlanID: p.ID, Title: p.Title, To: keys(b)})
		p = c.planOut(t, p)
	})
	c.audit("plan updated", nameOf("survey_plan", p.ID), "fields", keys(b))
	c.reply(http.StatusOK, p)
}

func (s *Service) deletePlan(c *call) {
	id := c.path("id")
	c.write(func(t tx) {
		p := mustPlan(t, id)
		if p.Status != "draft" && p.Status != "cancelled" {
			conflict("only a draft or cancelled plan can be deleted")
		}
		t.del(kPlans, p.ID)
		var gone []string
		for _, x := range allTasks(t, map[string]string{"plan_id": p.ID}) {
			gone = append(gone, x.ID)
			for _, st := range allTasks(t, map[string]string{"parent_id": x.ID}) {
				gone = append(gone, st.ID)
			}
		}
		if len(gone) > 0 {
			c.forgetTasks(t, gone)
		}
		var docs []*Doc
		t.list(kDocs, query{where: map[string]string{"plan_id": p.ID}}, &docs)
		for _, d := range docs {
			t.del(kDocs, d.ID)
		}
		c.feed(t, FeedEntry{Kind: "deleted", ObjectType: "plan", ObjectID: p.ID, Title: p.Title})
	})
	c.audit("plan deleted", nameOf("survey_plan", id))
	c.reply(http.StatusNoContent, nil)
}

func (s *Service) planAction(c *call, action string) {
	b := c.decode(true)
	var p *Plan
	var reviewers []string
	if action == "submit" {
		// Asked before the transaction: who may approve comes from IAM and the authorization model.
		reviewers = c.s.reviewers(c.ctx())
	}
	c.write(func(t tx) {
		p = mustPlan(t, c.path("id"))
		if !slices.Contains(planFlow[p.Status], action) {
			verb := action + "ed"
			switch action {
			case "submit":
				verb = "submitted"
			case "approve", "complete":
				verb = action + "d"
			case "cancel":
				verb = "cancelled"
			}
			conflict("a %s plan cannot be %s", strings.ReplaceAll(p.Status, "_", " "), verb)
		}
		comment, _ := text(b, "comment", false, 4000)
		if (action == "reject" || action == "cancel") && comment == "" {
			bad("a reason is required")
		}
		switch action {
		case "submit":
			if strings.TrimSpace(p.Objectives) == "" {
				conflict("add objectives before submitting")
			}
			if !slices.ContainsFunc(p.Team, func(m TeamMember) bool { return m.Role == "lead" }) {
				conflict("name a lead before submitting")
			}
		case "approve":
			for i := len(p.Reviews) - 1; i >= 0; i-- {
				if p.Reviews[i].Action == "submit" {
					if p.Reviews[i].By == c.actor {
						fail(http.StatusForbidden, "you submitted this plan: another reviewer must approve it")
					}
					break
				}
			}
			p.ApprovedBy, p.ApprovedAt = c.actor, ptr(c.today)
			p.BaselineStart, p.BaselineEnd = ptr(p.Start), ptr(p.End)
		case "complete":
			open := 0
			for _, x := range allTasks(t, map[string]string{"plan_id": p.ID}) {
				if x.ParentID == "" && x.Status != "done" {
					open++
				}
			}
			if force, _ := b["force"].(bool); open > 0 && !force {
				conflict("%d task(s) are still open: finish them or complete the plan anyway", open)
			}
		case "reopen":
			p.ApprovedBy, p.ApprovedAt = "", nil
		}
		to := planTarget[action]
		p.Reviews = append(p.Reviews, Review{ID: newID("rv"), At: c.now, By: c.actor, Action: action, From: p.Status, To: to, Comment: comment})
		p.Status = to
		p.UpdatedAt = c.now
		putPlan(t, p)
		var lead []string
		for _, m := range p.Team {
			if m.Role == "lead" {
				lead = append(lead, m.Email)
			}
		}
		if action == "submit" {
			c.notify(t, reviewers, Notification{Kind: "plan_submitted", PlanID: p.ID, Title: p.Title})
		} else {
			c.notify(t, append([]string{p.CreatedBy}, lead...), Notification{Kind: "plan_" + action, PlanID: p.ID, Title: p.Title})
		}
		c.feed(t, FeedEntry{Kind: "plan_" + action, ObjectType: "plan", ObjectID: p.ID, PlanID: p.ID, Title: p.Title, To: to})
		p = c.planOut(t, p)
	})
	c.audit("plan "+action, nameOf("survey_plan", p.ID), "status", p.Status)
	if action == "submit" && len(reviewers) == 0 {
		slog.Warn("planner: a plan was submitted but nobody else may approve it", "plan", p.ID)
	}
	c.reply(http.StatusOK, p)
}
