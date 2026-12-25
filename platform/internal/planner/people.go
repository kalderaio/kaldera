package planner

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"
)

func (s *Service) peopleRoutes(mux *http.ServeMux) {
	s.handle(mux, "GET /v1/people", "planner.people.list", s.listPeople)
	s.handle(mux, "PATCH /v1/people/{email}", "planner.people.update", s.patchPerson)
	s.handle(mux, "POST /v1/people/{email}/absences", "planner.people.update", s.addAbsence)
	s.handle(mux, "DELETE /v1/people/{email}/absences/{id}", "planner.people.update", s.removeAbsence)
	s.handle(mux, "GET /v1/views", "planner.me.manage", s.listViews)
	s.handle(mux, "POST /v1/views", "planner.me.manage", s.saveView)
	s.handle(mux, "DELETE /v1/views/{id}", "planner.me.manage", s.deleteView)
	s.handle(mux, "GET /v1/notifications", "planner.me.manage", s.listNotifications)
	s.handle(mux, "POST /v1/notifications/read", "planner.me.manage", s.markRead)
}

// people is the directory with the caller in it.
func (c *call) people(t tx) []*Person {
	all := allPeople(t)
	if strings.Contains(c.actor, "@") && !slices.ContainsFunc(all, func(p *Person) bool { return p.Email == c.actor }) {
		all = append(all, newPerson(c.actor))
	}
	return all
}

func (c *call) mustPerson(t tx, email string) *Person {
	if p, ok := getPerson(t, email); ok {
		return p
	}
	if email == c.actor && strings.Contains(email, "@") {
		return newPerson(email)
	}
	notFound("person")
	return nil
}

func (s *Service) listPeople(c *call) {
	var out []*Person
	c.read(func(t tx) { out = c.people(t) })
	c.reply(http.StatusOK, map[string]any{"people": out})
}

func (s *Service) patchPerson(c *call) {
	b := c.decode(false)
	onlyFields(b, "display_name", "team", "title", "capacity_hours")
	var p *Person
	c.write(func(t tx) {
		p = c.mustPerson(t, c.path("email"))
		if v, ok := text(b, "display_name", false, 120); ok {
			if v == "" {
				bad("display_name is required")
			}
			p.DisplayName = v
		}
		if v, ok := text(b, "team", false, 120); ok {
			p.Team = v
		}
		if v, ok := text(b, "title", false, 120); ok {
			p.Title = v
		}
		if v, ok := number(b, "capacity_hours", 0, 80); ok {
			p.CapacityHours = v
		}
		t.put(kPeople, p.Email, p)
	})
	c.audit("person updated", nameOf("planner_person", p.Email), "fields", keys(b))
	c.reply(http.StatusOK, p)
}

func (s *Service) addAbsence(c *call) {
	b := c.decode(false)
	from, _ := day(b, "from")
	if from == nil {
		bad("from is required")
	}
	to, _ := day(b, "to")
	if to == nil {
		bad("to is required")
	}
	if *from > *to {
		bad("to is before from")
	}
	kind, ok := oneOf(b, "kind", absenceKinds)
	if !ok {
		bad("kind is required")
	}
	note, _ := text(b, "note", false, 300)
	var p *Person
	c.write(func(t tx) {
		p = c.mustPerson(t, c.path("email"))
		p.Absences = append(p.Absences, Absence{ID: newID("abs"), Kind: kind, From: *from, To: *to, Note: note})
		slices.SortStableFunc(p.Absences, func(a, b Absence) int { return compareText(a.From, b.From) })
		t.put(kPeople, p.Email, p)
	})
	c.audit("absence added", nameOf("planner_person", p.Email), "kind", kind, "from", *from, "to", *to)
	c.reply(http.StatusCreated, p)
}

func (s *Service) removeAbsence(c *call) {
	email, id := c.path("email"), c.path("id")
	c.write(func(t tx) {
		p, ok := getPerson(t, email)
		if !ok {
			notFound("person")
		}
		n := len(p.Absences)
		p.Absences = slices.DeleteFunc(p.Absences, func(a Absence) bool { return a.ID == id })
		if len(p.Absences) == n {
			notFound("absence")
		}
		t.put(kPeople, p.Email, p)
	})
	c.audit("absence removed", nameOf("planner_person", email), "absence", id)
	c.reply(http.StatusNoContent, nil)
}

// listViews returns the caller's own views and those others shared with everyone.
func (s *Service) listViews(c *call) {
	var all []*View
	c.read(func(t tx) { t.list(kViews, query{}, &all) })
	out := []*View{}
	for _, v := range all {
		if v.Owner == c.actor || v.Shared {
			out = append(out, v)
		}
	}
	slices.SortFunc(out, func(a, b *View) int { return a.CreatedAt.Compare(b.CreatedAt) })
	c.reply(http.StatusOK, map[string]any{"views": out})
}

func (s *Service) saveView(c *call) {
	b := c.decode(false)
	title, _ := text(b, "title", true, 80)
	q, _ := text(b, "query", false, 2000)
	shared, _ := boolean(b, "shared")
	v := &View{ID: newID("v"), Owner: c.actor, Title: title, Query: q, Shared: shared, CreatedAt: c.now}
	c.write(func(t tx) {
		var mine []*View
		t.list(kViews, query{where: map[string]string{"owner": c.actor}}, &mine)
		for _, m := range mine {
			if strings.EqualFold(m.Title, title) {
				bad("you already have a view with that name")
			}
		}
		if len(mine) >= 30 {
			bad("at most 30 saved views")
		}
		t.put(kViews, v.ID, v)
	})
	c.audit("view saved", nameOf("planner_view", v.ID), "shared", shared)
	c.reply(http.StatusCreated, v)
}

func (s *Service) deleteView(c *call) {
	id := c.path("id")
	c.write(func(t tx) {
		var v View
		if !t.get(kViews, id, &v) || v.Owner != c.actor {
			notFound("view")
		}
		t.del(kViews, id)
	})
	c.audit("view deleted", nameOf("planner_view", id))
	c.reply(http.StatusNoContent, nil)
}

func (s *Service) listNotifications(c *call) {
	var mine []*Notification
	c.read(func(t tx) { t.list(kNotifications, query{where: map[string]string{"recipient": c.actor}}, &mine) })
	unread := 0
	for _, n := range mine {
		if !n.Read {
			unread++
		}
	}
	if len(mine) > 100 {
		mine = mine[:100]
	}
	if mine == nil {
		mine = []*Notification{}
	}
	c.reply(http.StatusOK, map[string]any{"notifications": mine, "unread": unread})
}

func (s *Service) markRead(c *call) {
	b := c.decode(true)
	var ids []string
	all := true
	if v, ok := b["ids"].([]any); ok {
		all = false
		for _, x := range v {
			if s, ok := x.(string); ok {
				ids = append(ids, s)
			}
		}
	}
	c.write(func(t tx) {
		var mine []*Notification
		t.list(kNotifications, query{where: map[string]string{"recipient": c.actor}}, &mine)
		for _, n := range mine {
			if !n.Read && (all || slices.Contains(ids, n.ID)) {
				n.Read = true
				n.To = c.actor
				t.put(kNotifications, n.ID, n)
			}
		}
	})
	c.reply(http.StatusNoContent, nil)
}

// Directory lists the people who hold a role on the platform, directly or through a group.
type Directory interface {
	PlatformUsers(ctx context.Context) ([]string, error)
}

// IAMDirectory asks IAM who holds roles on the platform, with the planner's service token.
type IAMDirectory struct {
	URL       string
	TokenFile string
	HTTP      *http.Client
}

func (d *IAMDirectory) PlatformUsers(ctx context.Context) ([]string, error) {
	tok, err := readToken(d.TokenFile)
	if err != nil {
		return nil, err
	}
	u := strings.TrimRight(d.URL, "/") + "/v1/bindings?resource=" + url.QueryEscape(platformName)
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	hc := d.HTTP
	if hc == nil {
		hc = &http.Client{Timeout: 10 * time.Second}
	}
	res, err := hc.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("iam bindings: %s", res.Status)
	}
	var out struct {
		Grants []struct{ Principal string } `json:"grants"`
	}
	if err := json.NewDecoder(res.Body).Decode(&out); err != nil {
		return nil, err
	}
	var emails []string
	for _, g := range out.Grants {
		if e, ok := strings.CutPrefix(g.Principal, "user:"); ok && strings.Contains(e, "@") && !slices.Contains(emails, e) {
			emails = append(emails, e)
		}
	}
	return emails, nil
}

// reviewers are the people who may approve a plan: everyone IAM knows to hold a role on the platform, and everyone
// in the directory, who holds planner.plans.approve in the authorization model.
func (s *Service) reviewers(ctx context.Context) []string {
	var candidates []string
	if s.Directory != nil {
		users, err := s.Directory.PlatformUsers(ctx)
		if err != nil {
			slog.Warn("planner: IAM did not list the platform's people; reviewers come from the directory alone", "err", err)
		}
		candidates = users
	}
	_ = s.Store.Read(ctx, func(t tx) error {
		for _, p := range allPeople(t) {
			candidates = union(candidates, []string{p.Email})
		}
		return nil
	})
	var out []string
	for _, e := range candidates {
		if ok, err := s.Authz.Check(ctx, "user:"+e, "planner.plans.approve", platformName); ok && err == nil {
			out = append(out, e)
		}
	}
	return out
}

// SyncPeople adds the people IAM knows to hold roles on the platform to the directory, so work can be given to
// them before they first open the planner.
func (s *Service) SyncPeople(ctx context.Context) (added int, err error) {
	if s.Directory == nil {
		return 0, nil
	}
	users, err := s.Directory.PlatformUsers(ctx)
	if err != nil {
		return 0, err
	}
	err = s.Store.Write(ctx, func(t tx) error {
		for _, e := range users {
			if _, ok := getPerson(t, e); !ok {
				t.put(kPeople, e, newPerson(e))
				added++
			}
		}
		return nil
	})
	return added, err
}

// RunPeopleSync syncs the directory every interval until ctx ends.
func (s *Service) RunPeopleSync(ctx context.Context, every time.Duration) {
	for {
		if n, err := s.SyncPeople(ctx); err != nil {
			slog.Warn("planner: people not synced from IAM", "err", err)
		} else if n > 0 {
			slog.Info("planner: people added from IAM", "count", n)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(every):
		}
	}
}
