package alarms

import (
	"net/http"
	"slices"
	"sort"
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
	t.list(kRules, nil, &list)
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
		c.reply(200, map[string]any{"rules": out})
	})
	s.handle(mux, "POST /v1/rules", pSettings, func(c *call) {
		b := c.body(false)
		var r Rule
		c.write(func(t tx) {
			r = ruleInput(t, b, nil)
			r.ID, r.UpdatedAt, r.UpdatedBy = newID("ru"), c.now, c.actor
			t.put(kRules, r.ID, &r)
		})
		out := ruleView(r)
		c.audit("rule created", out.Name)
		c.reply(201, out)
	})
	s.handle(mux, "PUT /v1/rules/{id}", pSettings, func(c *call) {
		b := c.body(false)
		var r Rule
		c.write(func(t tx) {
			var cur Rule
			if !t.get(kRules, c.path("id"), &cur) {
				notFound("rule", c.path("id"))
			}
			r = ruleInput(t, b, &cur)
			r.UpdatedAt, r.UpdatedBy = c.now, c.actor
			t.put(kRules, r.ID, &r)
		})
		out := ruleView(r)
		c.audit("rule updated", out.Name)
		c.reply(200, out)
	})
	s.handle(mux, "DELETE /v1/rules/{id}", pSettings, func(c *call) {
		id := c.path("id")
		c.write(func(t tx) {
			var cur Rule
			if !t.get(kRules, id, &cur) {
				notFound("rule", id)
			}
			t.del(kRules, id)
		})
		c.audit("rule deleted", nameOf("alarm_rule", id))
		c.reply(204, nil)
	})
}

func ruleInput(t tx, b obj, cur *Rule) Rule {
	r := Rule{Enabled: true, Notify: true}
	if cur != nil {
		r = *cur
	}
	r.DisplayName = *b.text("display_name", 120, true)
	r.Order = int(*b.number("order", 0, 10000, true))
	r.Sources = b.strings("sources", len(sourceKinds))
	for _, x := range r.Sources {
		if !slices.Contains(sourceKinds, x) {
			bad("sources: unknown source %s", x)
		}
	}
	r.SubjectKinds = b.strings("subject_kinds", len(subjectKinds))
	for _, x := range r.SubjectKinds {
		if !slices.Contains(subjectKinds, x) {
			bad("subject_kinds: unknown kind %s", x)
		}
	}
	r.SubjectIDs = b.strings("subject_ids", 100)
	r.MinSeverity = *b.oneOf("min_severity", severities, true)
	r.TeamID = *b.text("team_id", 80, true)
	var tm Team
	if !t.get(kTeams, r.TeamID, &tm) {
		bad("team %s does not exist", r.TeamID)
	}
	r.Notify = b.boolean("notify", r.Notify)
	r.Enabled = b.boolean("enabled", r.Enabled)
	return r
}
