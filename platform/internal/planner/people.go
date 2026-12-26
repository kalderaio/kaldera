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

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/apierr"
	"github.com/openkaldera/kaldera/platform/internal/docstore"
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
	if strings.Contains(c.Actor, "@") && !slices.ContainsFunc(all, func(p *Person) bool { return p.Email == c.Actor }) {
		all = append(all, newPerson(c.Actor))
	}
	return all
}

func (c *call) mustPerson(t tx, email string) *Person {
	if p, ok := getPerson(t, email); ok {
		return p
	}
	if email == c.Actor && strings.Contains(email, "@") {
		return newPerson(email)
	}
	api.NotFound("person")
	return nil
}

func (s *Service) listPeople(c *call) {
	var out []*Person
	c.read(func(t tx) { out = c.people(t) })
	c.Reply(http.StatusOK, map[string]any{"people": out})
}

func (s *Service) patchPerson(c *call) {
	b := c.Object(false)
	onlyFields(b, "display_name", "team", "title", "capacity_hours")
	var p *Person
	c.write(func(t tx) {
		p = c.mustPerson(t, c.Path("email"))
		if v, ok := text(b, "display_name", false, 120); ok {
			if v == "" {
				api.Required("display_name")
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
		t.Put(kPeople, p.Email, p)
	})
	c.Audit("person updated", nameOf("planner_person", p.Email), "fields", keys(b))
	c.Reply(http.StatusOK, p)
}

func (s *Service) addAbsence(c *call) {
	b := c.Object(false)
	from, _ := day(b, "from")
	if from == nil {
		api.Required("from")
	}
	to, _ := day(b, "to")
	if to == nil {
		api.Required("to")
	}
	if *from > *to {
		api.BadField("to", "to is before from")
	}
	kind, ok := oneOf(b, "kind", absenceKinds)
	if !ok {
		api.Required("kind")
	}
	note, _ := text(b, "note", false, 300)
	var p *Person
	c.write(func(t tx) {
		p = c.mustPerson(t, c.Path("email"))
		p.Absences = append(p.Absences, Absence{ID: api.NewID("abs"), Kind: kind, From: *from, To: *to, Note: note})
		slices.SortStableFunc(p.Absences, func(a, b Absence) int { return compareText(a.From, b.From) })
		t.Put(kPeople, p.Email, p)
	})
	c.Audit("absence added", nameOf("planner_person", p.Email), "kind", kind, "from", *from, "to", *to)
	c.Reply(http.StatusCreated, p)
}

func (s *Service) removeAbsence(c *call) {
	email, id := c.Path("email"), c.Path("id")
	c.write(func(t tx) {
		p, ok := getPerson(t, email)
		if !ok {
			api.NotFound("person")
		}
		n := len(p.Absences)
		p.Absences = slices.DeleteFunc(p.Absences, func(a Absence) bool { return a.ID == id })
		if len(p.Absences) == n {
			api.NotFound("absence")
		}
		t.Put(kPeople, p.Email, p)
	})
	c.Audit("absence removed", nameOf("planner_person", email), "absence", id)
	c.Reply(http.StatusNoContent, nil)
}

// listViews returns the caller's own views and those others shared with everyone.
func (s *Service) listViews(c *call) {
	var all []*View
	c.read(func(t tx) { t.List(kViews, docstore.Query{}, &all) })
	out := []*View{}
	for _, v := range all {
		if v.Owner == c.Actor || v.Shared {
			out = append(out, v)
		}
	}
	slices.SortFunc(out, func(a, b *View) int { return a.CreatedAt.Compare(b.CreatedAt) })
	c.Reply(http.StatusOK, map[string]any{"views": out})
}

func (s *Service) saveView(c *call) {
	b := c.Object(false)
	title, _ := text(b, "title", true, 80)
	q, _ := text(b, "query", false, 2000)
	shared, _ := boolean(b, "shared")
	v := &View{ID: api.NewID("v"), Owner: c.Actor, Title: title, Query: q, Shared: shared, CreatedAt: c.Now}
	c.write(func(t tx) {
		var mine []*View
		t.List(kViews, docstore.Query{Where: map[string]string{"owner": c.Actor}}, &mine)
		for _, m := range mine {
			if strings.EqualFold(m.Title, title) {
				api.Refuse(apierr.AlreadyExists, "you already have a view with that name")
			}
		}
		if len(mine) >= 30 {
			api.Bad("at most 30 saved views")
		}
		t.Put(kViews, v.ID, v)
	})
	c.Audit("view saved", nameOf("planner_view", v.ID), "shared", shared)
	c.Reply(http.StatusCreated, v)
}

func (s *Service) deleteView(c *call) {
	id := c.Path("id")
	c.write(func(t tx) {
		var v View
		if !t.Get(kViews, id, &v) || v.Owner != c.Actor {
			api.NotFound("view")
		}
		t.Del(kViews, id)
	})
	c.Audit("view deleted", nameOf("planner_view", id))
	c.Reply(http.StatusNoContent, nil)
}

func (s *Service) listNotifications(c *call) {
	var mine []*Notification
	c.read(func(t tx) {
		t.List(kNotifications, docstore.Query{Where: map[string]string{"recipient": c.Actor}}, &mine)
	})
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
	c.Reply(http.StatusOK, map[string]any{"notifications": mine, "unread": unread})
}

func (s *Service) markRead(c *call) {
	b := c.Object(true)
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
		t.List(kNotifications, docstore.Query{Where: map[string]string{"recipient": c.Actor}}, &mine)
		for _, n := range mine {
			if !n.Read && (all || slices.Contains(ids, n.ID)) {
				n.Read = true
				n.To = c.Actor
				t.Put(kNotifications, n.ID, n)
			}
		}
	})
	c.Reply(http.StatusNoContent, nil)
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
	u := strings.TrimRight(d.URL, "/") + "/v1/bindings?resource=" + url.QueryEscape(api.Platform)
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
		if ok, err := s.Authz.Check(ctx, "user:"+e, "planner.plans.approve", api.Platform); ok && err == nil {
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
				t.Put(kPeople, e, newPerson(e))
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
