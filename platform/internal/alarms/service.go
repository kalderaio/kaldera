// Package alarms is the platform's alarm system and on-call rota: alarms raised from the platform's services (or
// pushed as signals), deduplicated, routed by rules to the team on duty, escalated up a ladder through Broadcast pages
// when nobody acknowledges them, and closed with a timeline. contracts/openapi/alarms.yaml is its contract.
package alarms

import (
	"net/http"
	"strconv"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

type Service struct {
	Store Store
	Auth  *auth.Store
	Authz *authz.Authorizer
	Now   func() time.Time
	// Pager sends escalation pages; nil records them as not sent.
	Pager Pager
	// ConsoleURL is where a page links to, such as https://console.example.org.
	ConsoleURL string
	// FlapWindow: an alarm that clears and comes back within it is reopened, not raised anew.
	FlapWindow time.Duration
	// Criteria evaluates the volcanoes' multi-parameter rules; nil answers their routes with 503.
	Criteria *Criteria

	routes []Route
}

// Route is one operation, with the permission it needs.
type Route = api.Route

func (s *Service) now() time.Time { return api.Clock(s.Now) }

func (s *Service) server() api.Server {
	return api.Server{Name: "alarms", Title: "the alarm service", Auth: s.Auth, Authz: s.Authz, Now: s.Now, MaxBody: 4 << 20}
}

// handle registers an operation that needs permission on the platform.
func (s *Service) handle(mux *http.ServeMux, pattern, permission string, fn func(c *call)) {
	s.routes = append(s.routes, s.server().Handle(mux, pattern, permission, func(c *api.Call) { fn(&call{Call: c, s: s}) }))
}

type call struct {
	*api.Call
	s *Service
}

func (c *call) read(fn func(t tx)) { docstore.Run(c.Ctx(), c.s.Store.Read, fn) }

func (c *call) write(fn func(t tx)) { docstore.Run(c.Ctx(), c.s.Store.Write, fn) }

func fnum(f float64) string { return strconv.FormatFloat(f, 'f', -1, 64) }

func itoa(i int) string { return strconv.Itoa(i) }

// Routes registers every operation of the contract.
func (s *Service) Routes(mux *http.ServeMux) []Route {
	s.routes = nil
	s.alarmRoutes(mux)
	s.rotaRoutes(mux)
	s.ruleRoutes(mux)
	s.reportRoutes(mux)
	s.criteriaRoutes(mux)
	s.inboxRoutes(mux)
	s.drillRoutes(mux)
	return s.routes
}
