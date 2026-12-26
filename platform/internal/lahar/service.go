// Package lahar watches the rivers that drain a volcano for lahars: rain over their catchments against
// thresholds, flow detectors along them, the alarm state of each river, flow detections and their review, and the
// log of past lahars. contracts/openapi/lahar.yaml is its contract.
package lahar

import (
	"math"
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
	// SeasonStartMonth is the month (1–12) a rainy season starts in; lahars are counted per season.
	SeasonStartMonth int

	routes []Route
}

// Route is one operation, with the permission it needs.
type Route = api.Route

func (s *Service) now() time.Time { return api.Clock(s.Now) }

func (s *Service) server() api.Server {
	return api.Server{Name: "lahar", Title: "the lahar service", Auth: s.Auth, Authz: s.Authz, Now: s.Now, MaxBody: 4 << 20}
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

func (s *Service) seasonStart() int {
	if s.SeasonStartMonth < 1 || s.SeasonStartMonth > 12 {
		return 1
	}
	return s.SeasonStartMonth
}

func fnum(f float64) string { return strconv.FormatFloat(f, 'f', -1, 64) }

func coords(b api.Object, key string, polygon bool) []Coord {
	v, ok := b[key]
	if !ok {
		return nil
	}
	msg := key + " must be a line of at least 2 [lon, lat] positions"
	minN := 2
	if polygon {
		msg = key + " must be a closed ring of at least 4 [lon, lat] positions"
		minN = 4
	}
	arr, ok := v.([]any)
	if !ok || len(arr) < minN || len(arr) > 5000 {
		api.BadField(key, "%s", msg)
	}
	out := make([]Coord, len(arr))
	for i, x := range arr {
		p, ok := x.([]any)
		if !ok || len(p) != 2 {
			api.BadField(key, "%s", msg)
		}
		lon, ok1 := p[0].(float64)
		lat, ok2 := p[1].(float64)
		if !ok1 || !ok2 || math.Abs(lon) > 180 || math.Abs(lat) > 90 {
			api.BadField(key, "%s", msg)
		}
		out[i] = Coord{lon, lat}
	}
	if polygon && out[0] != out[len(out)-1] {
		api.BadField(key, "%s must end where it starts", key)
	}
	return out
}

func itoa(i int) string { return strconv.Itoa(i) }

// Routes registers every operation of the contract.
func (s *Service) Routes(mux *http.ServeMux) []Route {
	s.routes = nil
	s.configRoutes(mux)
	s.dataRoutes(mux)
	s.alarmRoutes(mux)
	s.laharRoutes(mux)
	return s.routes
}
