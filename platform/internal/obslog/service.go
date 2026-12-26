// Package obslog keeps the observation log (visual observations by shift observers at observation posts, frozen when
// the shift is signed) and the periodic reports drafted from the platform's data: the author completes the narrative,
// a second person signs, the signed report is immutable and is published through Broadcast. Corrections are new
// versions that name the report they correct. contracts/openapi/obslog.yaml is its contract.
package obslog

import (
	"net/http"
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
	// Sources are the owning services a report's data is read from, as the service's own principal.
	Sources Sources
	// Broadcast publishes signed reports. Nil: publishing fails with broadcast_unavailable and can be retried.
	Broadcast Broadcast
	Now       func() time.Time

	tzCache tzCache
	edits   editLog

	routes []Route
}

// Route is one operation, with the permission it needs.
type Route = api.Route

func (s *Service) now() time.Time { return api.Clock(s.Now) }

func (s *Service) server() api.Server {
	return api.Server{Name: "obslog", Title: "the obslog service", Auth: s.Auth, Authz: s.Authz, Now: s.Now}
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

// history adds a step to a report's append-only trail.
func (c *call) history(t tx, reportID, action, comment string) {
	id := api.NewID("h")
	t.Put(kHistory, id, &historyDoc{ID: id, ReportID: reportID, At: c.Now, By: c.Actor, Action: action, Comment: comment, Seq: time.Now().UnixNano()})
}

// Routes registers every operation of the contract.
func (s *Service) Routes(mux *http.ServeMux) []Route {
	s.routes = nil
	s.postRoutes(mux)
	s.logRoutes(mux)
	s.reportRoutes(mux)
	s.templateRoutes(mux)
	s.boardRoutes(mux)
	return s.routes
}
