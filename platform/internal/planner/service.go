// Package planner is the observatory's work plan: tasks, field survey plans with their approval, recurring
// maintenance of the registry's stations and equipment, the people work goes to, plan pages, and each person's
// views and notifications. contracts/openapi/planner.yaml is its contract.
package planner

import (
	"net/http"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/apierr"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

type Service struct {
	Store Store
	Auth  *auth.Store
	Authz *authz.Authorizer
	// Registry checks the stations, places and equipment tasks and schedules name, and keeps the maintenance
	// record of visits. Nil: references are refused.
	Registry Registry
	// Directory lists the people who hold roles on the platform, for the people directory and for finding plan
	// reviewers. Nil: the directory is the planner's own.
	Directory Directory
	// Location is the time zone calendar days are counted in. Nil means UTC.
	Location *time.Location
	Now      func() time.Time

	routes []Route
}

// Route is one operation, with the permission it needs.
type Route = api.Route

func (s *Service) now() time.Time { return api.Clock(s.Now) }

func (s *Service) server() api.Server {
	return api.Server{Name: "planner", Title: "the planner", Auth: s.Auth, Authz: s.Authz, Now: s.Now}
}

// handle registers an operation that needs permission on the platform.
func (s *Service) handle(mux *http.ServeMux, pattern, permission string, fn func(c *call)) {
	s.routes = append(s.routes, s.server().Handle(mux, pattern, permission, func(c *api.Call) { fn(&call{Call: c, s: s, today: s.today()}) }))
}

type call struct {
	*api.Call
	s     *Service
	today string
	// pending are the visits this request recorded, to add to the registry once they are committed.
	pending []pendingVisit
}

func (c *call) read(fn func(t tx)) { docstore.Run(c.Ctx(), c.s.Store.Read, fn) }

func (c *call) write(fn func(t tx)) {
	docstore.Run(c.Ctx(), c.s.Store.Write, func(t tx) {
		c.enrol(t)
		fn(t)
	})
}

func (s *Service) today() string {
	loc := s.Location
	if loc == nil {
		loc = time.UTC
	}
	return dayOf(s.now().In(loc))
}

// enrol adds a person to the directory the first time they change something, so the people who use the planner
// can be given work.
func (c *call) enrol(t tx) {
	if !strings.Contains(c.Actor, "@") {
		return
	}
	if _, ok := getPerson(t, c.Actor); !ok {
		t.Put(kPeople, c.Actor, newPerson(c.Actor))
	}
}

func newPerson(email string) *Person {
	return &Person{Email: email, DisplayName: displayFromEmail(email), CapacityHours: 40, Absences: []Absence{}}
}

// displayFromEmail turns ana.putri@example.org into Ana Putri, until the person's name is known.
func displayFromEmail(email string) string {
	local, _, _ := strings.Cut(email, "@")
	words := strings.FieldsFunc(local, func(r rune) bool { return r == '.' || r == '_' || r == '-' })
	for i, w := range words {
		words[i] = strings.ToUpper(w[:1]) + w[1:]
	}
	return strings.Join(words, " ")
}

// feed records a change in the activity feed.
func (c *call) feed(t tx, e FeedEntry) {
	e.ID = api.NewID("f")
	e.At = c.Now
	e.By = c.Actor
	t.Put(kFeed, e.ID, &e)
}

func asBody(v any) map[string]any {
	m, ok := v.(map[string]any)
	if !ok {
		api.Refuse(apierr.InvalidBody, "the body must be a JSON object")
	}
	return m
}

// checkPeople refuses emails that are not in the directory; the caller always is.
func (c *call) checkPeople(t tx, emails []string, key string) {
	var unknown []string
	for _, e := range emails {
		if e == c.Actor {
			continue
		}
		if _, ok := getPerson(t, e); !ok {
			unknown = append(unknown, e)
		}
	}
	if len(unknown) > 0 {
		api.BadField(key, "%s: %s is not in the people directory", key, strings.Join(unknown, ", "))
	}
}

// notify tells people about a change, never the person who made it, and keeps each person's latest 500.
func (c *call) notify(t tx, to []string, n Notification) {
	seen := map[string]bool{}
	for _, email := range to {
		if email == "" || email == c.Actor || seen[email] {
			continue
		}
		seen[email] = true
		x := n
		x.ID, x.To, x.At, x.By, x.Read = api.NewID("n"), email, c.Now, c.Actor, false
		t.Put(kNotifications, x.ID, &x)
		var old []*Notification
		t.List(kNotifications, docstore.Query{Where: map[string]string{"recipient": email}}, &old)
		if len(old) > 500 {
			ids := make([]string, 0, len(old)-500)
			for _, o := range old[500:] {
				ids = append(ids, o.ID)
			}
			t.Del(kNotifications, ids...)
		}
	}
}

// Routes registers every operation of the contract.
func (s *Service) Routes(mux *http.ServeMux) []Route {
	s.routes = nil
	s.taskRoutes(mux)
	s.planRoutes(mux)
	s.maintenanceRoutes(mux)
	s.peopleRoutes(mux)
	s.docRoutes(mux)
	return s.routes
}
