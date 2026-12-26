// Package twin is the digital twin of the monitoring network: every station, place, link, power supply, gateway and
// acquisition computer as one graph, assembled from the owning services; its condition over time, kept as a
// snapshot per day and the changes after it; what a failure would take down; and when a wearing condition will cross
// its limit. contracts/openapi/twin.yaml is its contract.
package twin

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/audittrail"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
)

var platformName = resname.MustBuild("platform")

type Service struct {
	Store   Store
	Sources Sources
	Auth    *auth.Store
	Authz   *authz.Authorizer
	// Leader reports whether this replica records history and runs the forecasts; nil means always.
	Leader func() bool
	// Retention is how long history is kept; default 30 days.
	Retention time.Duration
	// Catalogue is the event catalogue an impact is judged against; default main.
	Catalogue string
	Now       func() time.Time
	// Volcano reads the volcano twin's sources; nil means Sources, when it reads them too.
	Volcano VolcanoSources
	// DEM is the terrain the volcano scene is drawn on; nil draws it from the stations' heights.
	DEM *DEM

	pollMu    sync.Mutex
	last      *Poll
	world     *World
	lastPrune time.Time
	views     viewCache
	events    eventCache
	routes    []Route
	volcanoes sourceCache
}

type Route struct{ Method, Path, Permission string }

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now().UTC()
	}
	return time.Now().UTC()
}

func (s *Service) retention() time.Duration {
	if s.Retention > 0 {
		return s.Retention
	}
	return 30 * 24 * time.Hour
}

func (s *Service) catalogue() string {
	if s.Catalogue != "" {
		return s.Catalogue
	}
	return "main"
}

// current is the twin now; before the first poll, an empty graph.
func (s *Service) current() *World {
	s.pollMu.Lock()
	defer s.pollMu.Unlock()
	if s.world == nil {
		return &World{At: s.now(), Graph: &Graph{GeneratedAt: s.now(), Nodes: []Node{}, Edges: []Edge{}}, States: map[string]NodeState{}, Limits: DefaultLimits, Poll: &Poll{}}
	}
	return s.world
}

// Ready reports whether the twin has read the registry at least once.
func (s *Service) Ready(context.Context) error {
	s.pollMu.Lock()
	defer s.pollMu.Unlock()
	if s.last == nil || s.last.Doc == nil {
		return errors.New("the registry has not been read yet")
	}
	return nil
}

type apiError struct {
	code int
	msg  string
}

func (e *apiError) Error() string { return e.msg }

func fail(code int, format string, a ...any) *apiError {
	return &apiError{code, fmt.Sprintf(format, a...)}
}

type call struct {
	s     *Service
	w     http.ResponseWriter
	r     *http.Request
	token auth.Token
	view  view
}

func (c *call) ctx() context.Context { return c.r.Context() }

// handle registers a route. A scoped route answers a caller without the permission on the platform with what they may
// read per object (403 when that is nothing); any other route needs the permission on the platform.
func (s *Service) handle(mux *http.ServeMux, pattern, permission string, scoped bool, fn func(c *call) (int, any, error)) {
	method, path, _ := strings.Cut(pattern, " ")
	s.routes = append(s.routes, Route{method, path, permission})
	mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
		t, ok := s.Auth.Authenticate(r)
		if !ok {
			w.Header().Set("WWW-Authenticate", `Bearer realm="kaldera"`)
			writeError(w, http.StatusUnauthorized, "unauthorized")
			return
		}
		c := &call{s: s, w: w, r: r, token: t}
		if scoped {
			v, err := s.viewFor(r.Context(), t, permission)
			if err != nil {
				writeError(w, http.StatusServiceUnavailable, "authorization unavailable")
				return
			}
			if v.empty() {
				writeError(w, http.StatusForbidden, "forbidden")
				return
			}
			c.view = v
		} else {
			ok, err := s.Authz.CheckToken(r.Context(), t, permission, platformName)
			if errors.Is(err, authz.ErrUnavailable) {
				writeError(w, http.StatusServiceUnavailable, "authorization unavailable")
				return
			}
			if !ok || err != nil {
				writeError(w, http.StatusForbidden, "forbidden")
				return
			}
			c.view = view{all: true}
		}
		status, body, err := fn(c)
		var ae *apiError
		switch {
		case errors.As(err, &ae):
			writeError(w, ae.code, ae.msg)
		case err != nil:
			slog.Error("twin: storage", "err", err, "method", r.Method, "path", r.URL.Path)
			writeError(w, http.StatusServiceUnavailable, "the twin's storage is unavailable")
		default:
			writeJSON(w, status, body)
		}
	})
}

func (c *call) audit(action, name string, attrs ...any) {
	audittrail.Describe(c.r.Context(), name, attrs...)
	slog.Info("twin: "+action, append(append([]any{"audit", true, "name", name}, c.token.AuditWho()...), attrs...)...)
}

// actor is how people appear in the twin: by email; other principals keep their kind.
func (c *call) actor() string {
	if e, ok := strings.CutPrefix(c.token.Principal, "user:"); ok {
		return e
	}
	return c.token.Principal
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if status != http.StatusNoContent && v != nil {
		_ = json.NewEncoder(w).Encode(v)
	}
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func (c *call) decode(out any) error {
	b, err := io.ReadAll(http.MaxBytesReader(c.w, c.r.Body, 1<<20))
	if err != nil {
		return fail(400, "the body is too large")
	}
	if len(strings.TrimSpace(string(b))) == 0 {
		b = []byte("{}")
	}
	if err := json.Unmarshal(b, out); err != nil {
		return fail(400, "the body must be a JSON object")
	}
	return nil
}

func newID(prefix string) string {
	const alphabet = "abcdefghijkmnpqrstuvwxyz23456789"
	b := make([]byte, 10)
	_, _ = rand.Read(b)
	for i := range b {
		b[i] = alphabet[int(b[i])%len(alphabet)]
	}
	return prefix + "-" + string(b)
}

// Routes registers every operation of the contract.
func (s *Service) Routes(mux *http.ServeMux) []Route {
	s.routes = nil
	s.handle(mux, "GET /v1/graph", "twin.state.read", true, s.getGraph)
	s.handle(mux, "GET /v1/snapshot", "twin.state.read", true, s.getSnapshot)
	s.handle(mux, "GET /v1/timeline", "twin.state.read", true, s.getTimeline)
	s.handle(mux, "GET /v1/changes", "twin.state.read", true, s.getChanges)
	s.handle(mux, "GET /v1/summary", "twin.state.read", true, s.getSummary)
	s.handle(mux, "POST /v1/impact", "twin.impact.simulate", true, s.postImpact)
	s.handle(mux, "GET /v1/scenarios", "twin.scenarios.list", false, s.listScenarios)
	s.handle(mux, "POST /v1/scenarios", "twin.scenarios.update", false, s.createScenario)
	s.handle(mux, "GET /v1/scenarios/{id}", "twin.scenarios.list", false, s.getScenario)
	s.handle(mux, "PATCH /v1/scenarios/{id}", "twin.scenarios.update", false, s.patchScenario)
	s.handle(mux, "DELETE /v1/scenarios/{id}", "twin.scenarios.update", false, s.deleteScenario)
	s.handle(mux, "GET /v1/forecasts", "twin.forecasts.read", true, s.listForecasts)
	s.handle(mux, "GET /v1/predictions", "twin.forecasts.read", true, s.listPredictions)
	s.handle(mux, "GET /v1/predictions/{id}", "twin.forecasts.read", true, s.getPrediction)
	s.handle(mux, "POST /v1/predictions/{id}/dismiss", "twin.predictions.update", false, s.dismissPrediction)
	s.handle(mux, "POST /v1/predictions/{id}/restore", "twin.predictions.update", false, s.restorePrediction)
	s.handle(mux, "POST /v1/predictions/{id}/task", "twin.predictions.update", false, s.recordTask)
	s.volcanoRoutes(mux)
	return s.routes
}

// ---- state ------------------------------------------------------------------------------------------------------

func (s *Service) getGraph(c *call) (int, any, error) {
	return 200, filterGraph(s.current().Graph, c.view), nil
}

func parseTime(c *call, key string, fallback time.Time) (time.Time, error) {
	v := c.r.URL.Query().Get(key)
	if v == "" {
		return fallback, nil
	}
	t, err := time.Parse(time.RFC3339Nano, v)
	if err != nil {
		return time.Time{}, fail(400, "%s is not an RFC 3339 time", key)
	}
	return t.UTC(), nil
}

func (s *Service) asOf(c *call, raw string) (time.Time, error) {
	now := s.now()
	if raw == "" {
		return now, nil
	}
	t, err := time.Parse(time.RFC3339Nano, raw)
	if err != nil {
		return time.Time{}, fail(400, "at is not an RFC 3339 time")
	}
	if t.After(now.Add(time.Minute)) {
		return time.Time{}, fail(422, "at is in the future")
	}
	if t.Before(now.Add(-s.retention())) {
		return time.Time{}, fail(422, "history is kept for %d days", int(s.retention().Hours()/24))
	}
	return t.UTC(), nil
}

func (s *Service) window(c *call) (time.Time, time.Time, error) {
	now := s.now()
	to, err := parseTime(c, "to", now)
	if err != nil {
		return to, to, err
	}
	if to.After(now) {
		to = now
	}
	from, err := parseTime(c, "from", to.Add(-7*24*time.Hour))
	if err != nil {
		return from, to, err
	}
	if !from.Before(to) {
		return from, to, fail(400, "from must be before to")
	}
	if from.Before(now.Add(-s.retention() - 24*time.Hour)) {
		return from, to, fail(422, "history is kept for %d days", int(s.retention().Hours()/24))
	}
	if oldest := now.Add(-s.retention()); from.Before(oldest) {
		from = oldest
	}
	return from, to, nil
}

func (s *Service) getSnapshot(c *call) (int, any, error) {
	at, err := s.asOf(c, c.r.URL.Query().Get("at"))
	if err != nil {
		return 0, nil, err
	}
	snap, err := s.snapshotAt(c.ctx(), at)
	if err != nil {
		return 0, nil, err
	}
	return 200, s.filterSnapshot(snap, c.view), nil
}

func (s *Service) filterSnapshot(snap *Snapshot, v view) *Snapshot {
	g := s.current().Graph
	out := &Snapshot{At: snap.At, Live: snap.Live, Nodes: []NodeState{}}
	for _, n := range snap.Nodes {
		if v.nodeID(g, n.ID) {
			out.Nodes = append(out.Nodes, filterState(g, n, v))
		}
	}
	return out
}

func (s *Service) getTimeline(c *call) (int, any, error) {
	from, to, err := s.window(c)
	if err != nil {
		return 0, nil, err
	}
	step := 3600
	if v := c.r.URL.Query().Get("step_s"); v != "" {
		if _, err := fmt.Sscanf(v, "%d", &step); err != nil || step < 3600 || step%3600 != 0 {
			return 0, nil, fail(400, "step_s is a whole number of hours, at least 3600")
		}
	}
	if to.Sub(from)/(time.Duration(step)*time.Second) > 2000 {
		return 0, nil, fail(400, "at most 2000 steps")
	}
	tl, err := s.timeline(c.ctx(), from, to, step)
	if err != nil {
		return 0, nil, err
	}
	g := s.current().Graph
	for id := range tl.Nodes {
		if !c.view.nodeID(g, id) {
			delete(tl.Nodes, id)
		}
	}
	return 200, tl, nil
}

func (s *Service) getChanges(c *call) (int, any, error) {
	from, to, err := s.window(c)
	if err != nil {
		return 0, nil, err
	}
	node := c.r.URL.Query().Get("node")
	g := s.current().Graph
	if node != "" {
		if n, ok := g.node(node); !ok || !c.view.node(n) {
			return 0, nil, fail(404, "no such node")
		}
	}
	cs, err := s.changes(c.ctx(), from, to, node)
	if err != nil {
		return 0, nil, err
	}
	out := []Change{}
	for _, ch := range cs {
		if changeVisible(g, ch, c.view) {
			out = append(out, ch)
		}
	}
	return 200, map[string]any{"from": from, "to": to, "changes": out}, nil
}

func (s *Service) getSummary(c *call) (int, any, error) {
	at, err := s.asOf(c, c.r.URL.Query().Get("at"))
	if err != nil {
		return 0, nil, err
	}
	snap, err := s.snapshotAt(c.ctx(), at)
	if err != nil {
		return 0, nil, err
	}
	w := s.current()
	by := map[string]string{}
	for _, n := range snap.Nodes {
		by[n.ID] = n.Condition
	}
	count := func(kind string) Counts {
		var x Counts
		for _, n := range w.Graph.Nodes {
			if n.Kind != kind || !c.view.node(n) {
				continue
			}
			x.Total++
			switch by[n.ID] {
			case OK:
				x.OK++
			case Degraded:
				x.Degraded++
			case Down:
				x.Down++
			default:
				x.Unknown++
			}
		}
		return x
	}
	preds, err := s.visiblePredictions(c.ctx(), c.view)
	if err != nil {
		return 0, nil, err
	}
	now := s.now()
	in14, open := 0, 0
	for _, p := range preds {
		if p.State == PredOpen {
			open++
			if p.CrossesAt.Sub(now) <= 14*24*time.Hour {
				in14++
			}
		}
	}
	return 200, Summary{At: snap.At, Stations: count("station"), Links: count("link"), Gateways: count("gateway"), ForecastIssues14d: in14, OpenPredictions: open}, nil
}
