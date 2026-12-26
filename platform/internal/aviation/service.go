// Package aviation issues Volcano Observatory Notices for Aviation (VONA): drafts, the two-person rule, numbering,
// the text exactly as sent, delivery by email through Broadcast and by an AFTN gateway, the colour-code state each
// volcano's notices set, plume observations, recipients and settings. contracts/openapi/aviation.yaml is its contract.
package aviation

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
	// Broadcast sends the email. Nil: email deliveries fail with broadcast_unavailable and can be retried.
	Broadcast Broadcast
	Now       func() time.Time

	routes []Route
}

// Route is one operation, with the permission it needs.
type Route = api.Route

func (s *Service) now() time.Time { return api.Clock(s.Now) }

func (s *Service) server() api.Server {
	return api.Server{Name: "aviation", Title: "the aviation service", Auth: s.Auth, Authz: s.Authz, Now: s.Now, StepUp: stepUp}
}

// stepUp are the routes that need a person's recent second factor: issuing a VONA.
var stepUp = map[string]bool{"POST /v1/notices/{id}/send": true}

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

// history adds a step to a notice's append-only trail.
func (c *call) history(t tx, noticeID, action, comment string) {
	id := api.NewID("h")
	t.Put(kHistory, id, &historyDoc{ID: id, NoticeID: noticeID, At: c.Now, By: c.Actor, Action: action, Comment: comment, Seq: time.Now().UnixNano()})
}

// Routes registers every operation of the contract.
func (s *Service) Routes(mux *http.ServeMux) []Route {
	s.routes = nil
	s.noticeRoutes(mux)
	s.observationRoutes(mux)
	s.settingsRoutes(mux)
	return s.routes
}
