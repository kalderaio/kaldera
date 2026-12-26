package alarms

import (
	"net/http"
	"slices"
	"sort"

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

const (
	pRead       = "alarms.alarms.read"
	pRespond    = "alarms.alarms.respond"
	pRaise      = "alarms.alarms.raise"
	pSignal     = "alarms.signals.write"
	pRotaRead   = "alarms.rota.read"
	pRotaUpdate = "alarms.rota.update"
	pSettings   = "alarms.settings.update"
	pInbox      = "alarms.inbox.manage"
	pDrills     = "alarms.drills.run"
)

func allRules(t tx) []Rule {
	var list []Rule
	t.List(kRules, docstore.Query{}, &list)
	sort.SliceStable(list, func(i, j int) bool {
		if list[i].Order != list[j].Order {
			return list[i].Order < list[j].Order
		}
		return list[i].ID < list[j].ID
	})
	return list
}

type ruleOut struct {
	Name string `json:"name"`
	*Rule
}

func ruleView(r Rule) ruleOut {
	r.Sources, r.SubjectKinds, r.SubjectIDs = nz(r.Sources), nz(r.SubjectKinds), nz(r.SubjectIDs)
	return ruleOut{Name: nameOf("alarm_rule", r.ID), Rule: &r}
}

func (s *Service) ruleRoutes(mux *http.ServeMux) {
	s.handle(mux, "GET /v1/rules", pRotaRead, func(c *call) {
		out := []ruleOut{}
		c.read(func(t tx) {
			for _, r := range allRules(t) {
				out = append(out, ruleView(r))
			}
		})
		c.Reply(200, map[string]any{"rules": out})
	})
	s.handle(mux, "POST /v1/rules", pSettings, func(c *call) {
		b := c.Object(false)
		var r Rule
		c.write(func(t tx) {
			r = ruleInput(t, b, nil)
			r.ID, r.UpdatedAt, r.UpdatedBy = api.NewID("ru"), c.Now, c.Actor
			t.Put(kRules, r.ID, &r)
		})
		out := ruleView(r)
		c.Audit("rule created", out.Name)
		c.Reply(201, out)
	})
	s.handle(mux, "PUT /v1/rules/{id}", pSettings, func(c *call) {
		b := c.Object(false)
		var r Rule
		c.write(func(t tx) {
			var cur Rule
			if !t.Get(kRules, c.Path("id"), &cur) {
				api.NotFound("rule", c.Path("id"))
			}
			r = ruleInput(t, b, &cur)
			r.UpdatedAt, r.UpdatedBy = c.Now, c.Actor
			t.Put(kRules, r.ID, &r)
		})
		out := ruleView(r)
		c.Audit("rule updated", out.Name)
		c.Reply(200, out)
	})
	s.handle(mux, "DELETE /v1/rules/{id}", pSettings, func(c *call) {
		id := c.Path("id")
		c.write(func(t tx) {
			var cur Rule
			if !t.Get(kRules, id, &cur) {
				api.NotFound("rule", id)
			}
			t.Del(kRules, id)
		})
		c.Audit("rule deleted", nameOf("alarm_rule", id))
		c.Reply(204, nil)
	})
}

func ruleInput(t tx, b api.Object, cur *Rule) Rule {
	r := Rule{Enabled: true, Notify: true}
	if cur != nil {
		r = *cur
	}
	r.DisplayName = *b.Text("display_name", 120, true)
	r.Order = int(*b.Number("order", 0, 10000, true))
	r.Sources = b.IDs("sources", len(sourceKinds))
	for _, x := range r.Sources {
		if !slices.Contains(sourceKinds, x) {
			api.BadField("sources", "sources: unknown source %s", x)
		}
	}
	r.SubjectKinds = b.IDs("subject_kinds", len(subjectKinds))
	for _, x := range r.SubjectKinds {
		if !slices.Contains(subjectKinds, x) {
			api.BadField("subject_kinds", "subject_kinds: unknown kind %s", x)
		}
	}
	r.SubjectIDs = b.IDs("subject_ids", 100)
	r.MinSeverity = *b.OneOf("min_severity", severities, true)
	r.TeamID = *b.Text("team_id", 80, true)
	var tm Team
	if !t.Get(kTeams, r.TeamID, &tm) {
		api.BadField("team_id", "team %s does not exist", r.TeamID)
	}
	r.Notify = b.Bool("notify", r.Notify)
	r.Enabled = b.Bool("enabled", r.Enabled)
	return r
}
