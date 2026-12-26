// Package gas keeps a volcano's gas geochemistry: SO2 flux from scanning DOAS instruments and traverses, MultiGAS
// gas ratios with their quality, fumarole sampling campaigns with custody and lab results, gas trends beside the
// platform's seismicity, RSAM and deformation, and the gas alarm conditions the alarm system polls.
// contracts/openapi/gas.yaml is its contract.
package gas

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
	// Sources reads the other services' data for the trends; nil leaves those parts empty.
	Sources Sources

	routes []Route
}

// Route is one operation, with the permission it needs.
type Route = api.Route

func (s *Service) now() time.Time { return api.Clock(s.Now) }

func (s *Service) server() api.Server {
	return api.Server{Name: "gas", Title: "the gas service", Auth: s.Auth, Authz: s.Authz, Now: s.Now, MaxBody: 4 << 20}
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
	s.instrumentRoutes(mux)
	s.doasRoutes(mux)
	s.multigasRoutes(mux)
	s.sampleRoutes(mux)
	s.importRoutes(mux)
	s.alarmRoutes(mux)
	s.trendRoutes(mux)
	return s.routes
}
