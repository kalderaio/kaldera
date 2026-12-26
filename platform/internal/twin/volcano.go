package twin

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
)

// The volcano twin: each volcano's state fused from the owning services (the catalogue, amplitude and spectral
// streams, deformation, activity levels), its scene as of a time, and forward models of a deformation source. The
// twin keeps none of their data: it reads them as its own principal, and shows each caller a part only when the
// caller may read that part's source.

// Part statuses: why a part of an answer is or is not there.
const (
	PartOK            = "ok"
	PartForbidden     = "forbidden"
	PartUnavailable   = "unavailable"
	PartNotConfigured = "not_configured"
	PartLater         = "later"
)

type Part struct {
	Status string `json:"status"`
}

func partFor(allowed bool, err error) Part {
	switch {
	case !allowed:
		return Part{PartForbidden}
	case errors.Is(err, ErrNoSource):
		return Part{PartNotConfigured}
	case err != nil:
		return Part{PartUnavailable}
	}
	return Part{PartOK}
}

type GeoPoint struct {
	Lat        float64 `json:"lat"`
	Lon        float64 `json:"lon"`
	ElevationM float64 `json:"elevation_m"`
}

type VolcanoInfo struct {
	ID          string     `json:"id"`
	Name        string     `json:"name"`
	DisplayName string     `json:"display_name"`
	Summit      *GeoPoint  `json:"summit"`
	Stations    int        `json:"stations"`
	Level       *string    `json:"level"`
	LevelSince  *time.Time `json:"level_since"`
}

// volcanoAccess is what one caller may read of the sources a volcano is fused from.
type volcanoAccess struct {
	catalogue, assessments, deformation, thermal bool
	streams                                      map[string]bool
	view                                         view
}

func (a volcanoAccess) stream(sid string) bool { return a.streams[strings.TrimPrefix(sid, "FDSN:")] }

func (s *Service) volcanoAccess(ctx context.Context, t auth.Token) (volcanoAccess, error) {
	catalogue := resname.MustBuild("catalogue", s.catalogue())
	ok, err := s.Authz.BatchCheckToken(ctx, t, []authz.Request{
		{Permission: "events.catalogues.get", Resource: catalogue},
		{Permission: "events.assessments.read", Resource: catalogue},
		{Permission: "deformation.solutions.read", Resource: platformName},
		{Permission: "thermal.data.read", Resource: platformName},
	})
	if err != nil {
		return volcanoAccess{}, err
	}
	a := volcanoAccess{catalogue: ok[0], assessments: ok[1], deformation: ok[2], thermal: ok[3]}
	if a.streams, err = s.listSet(ctx, t, "fdsnws.streams.read"); err != nil {
		return volcanoAccess{}, err
	}
	if a.view, err = s.viewFor(ctx, t, "twin.state.read"); err != nil {
		return volcanoAccess{}, err
	}
	return a, nil
}

type volcanoCall struct {
	*call
	volcano wire.Volcano
	access  volcanoAccess
}

// handleVolcano registers a route on one volcano: the permission is checked on the volcano (or on the platform for a
// permission of the platform), then the volcano must be in the registry.
func (s *Service) handleVolcano(mux *http.ServeMux, pattern, permission string, fn func(c *volcanoCall) (int, any, error)) {
	s.routes = append(s.routes, api.NewRoute(pattern, permission))
	mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
		t, ok := s.Auth.Authenticate(r)
		if !ok {
			w.Header().Set("WWW-Authenticate", `Bearer realm="kaldera"`)
			api.WriteError(w, http.StatusUnauthorized, "unauthorized")
			return
		}
		id := r.PathValue("id")
		resource := platformName
		if authz.Permissions[permission].Type == "volcano" {
			name, err := resname.Build("volcano", id)
			if err != nil {
				api.WriteError(w, http.StatusNotFound, "no such volcano")
				return
			}
			resource = name
		}
		v, found := s.volcano(id)
		check := permission
		if !found {
			// Only a reader of the whole platform learns that a volcano does not exist.
			check, resource = "twin.state.read", platformName
		}
		allowed, err := s.Authz.CheckToken(r.Context(), t, check, resource)
		if errors.Is(err, authz.ErrUnavailable) {
			api.WriteError(w, http.StatusServiceUnavailable, "authorization unavailable")
			return
		}
		if !allowed || err != nil {
			api.WriteError(w, http.StatusForbidden, "forbidden")
			return
		}
		if !found {
			api.WriteError(w, http.StatusNotFound, "no such volcano")
			return
		}
		acc, err := s.volcanoAccess(r.Context(), t)
		if err != nil {
			api.WriteError(w, http.StatusServiceUnavailable, "authorization unavailable")
			return
		}
		c := &volcanoCall{call: &call{s: s, w: w, r: r, token: t, view: acc.view}, volcano: v, access: acc}
		status, body, err := fn(c)
		var ae *apiError
		switch {
		case errors.As(err, &ae):
			api.WriteError(w, ae.code, ae.msg)
		case err != nil:
			slog.Error("twin: storage", "err", err, "method", r.Method, "path", r.URL.Path)
			api.WriteError(w, http.StatusServiceUnavailable, "the twin's storage is unavailable")
		default:
			api.WriteJSON(w, status, body)
		}
	})
}

func (s *Service) volcanoRoutes(mux *http.ServeMux) {
	s.handleList(mux)
	s.handleVolcano(mux, "GET /v1/volcanoes/{id}/state", "twin.volcanoes.read", s.getVolcanoState)
	s.handleVolcano(mux, "GET /v1/volcanoes/{id}/scene", "twin.volcanoes.read", s.getVolcanoScene)
	s.handleVolcano(mux, "GET /v1/volcanoes/{id}/terrain", "twin.volcanoes.read", s.getVolcanoTerrain)
	s.handleVolcano(mux, "POST /v1/volcanoes/{id}/forward", "twin.volcanoes.read", s.postForward)
	s.handleVolcano(mux, "GET /v1/volcanoes/{id}/runs", "twin.forwardRuns.list", s.listRuns)
	s.handleVolcano(mux, "POST /v1/volcanoes/{id}/runs", "twin.forwardRuns.update", s.createRun)
	s.handleVolcano(mux, "GET /v1/volcanoes/{id}/runs/{run}", "twin.forwardRuns.list", s.getRun)
	s.handleVolcano(mux, "PATCH /v1/volcanoes/{id}/runs/{run}", "twin.forwardRuns.update", s.patchRun)
	s.handleVolcano(mux, "DELETE /v1/volcanoes/{id}/runs/{run}", "twin.forwardRuns.update", s.deleteRun)
}

func (s *Service) doc() *wire.NetworkDocument {
	s.pollMu.Lock()
	defer s.pollMu.Unlock()
	if s.last == nil || s.last.Doc == nil {
		return &wire.NetworkDocument{}
	}
	return s.last.Doc
}

func (s *Service) volcano(id string) (wire.Volcano, bool) {
	for _, v := range s.doc().Volcanoes {
		if v.ID == id {
			return v, true
		}
	}
	return wire.Volcano{}, false
}

func summitOf(v wire.Volcano) *GeoPoint {
	if v.Placement.Kind != wire.PlaceGeo {
		return nil
	}
	return &GeoPoint{Lat: v.Placement.Lat, Lon: v.Placement.Lon, ElevationM: v.Placement.ElevationM}
}

// volcanoStations are the registry's station sites that monitor the volcano.
func volcanoStations(d *wire.NetworkDocument, volcano string) []wire.Site {
	var out []wire.Site
	for _, st := range d.Sites {
		if st.Kind == wire.SiteStation && st.Code != "" && st.RetiredAt == nil && slices.Contains(st.Monitors, volcano) {
			out = append(out, st)
		}
	}
	slices.SortFunc(out, func(a, b wire.Site) int { return strings.Compare(a.Code, b.Code) })
	return out
}

// handleList answers the volcanoes the caller may read, with the activity level where they may read it.
func (s *Service) handleList(mux *http.ServeMux) {
	const permission = "twin.volcanoes.read"
	s.routes = append(s.routes, api.NewRoute("GET /v1/volcanoes", permission))
	mux.HandleFunc("GET /v1/volcanoes", func(w http.ResponseWriter, r *http.Request) {
		t, ok := s.Auth.Authenticate(r)
		if !ok {
			w.Header().Set("WWW-Authenticate", `Bearer realm="kaldera"`)
			api.WriteError(w, http.StatusUnauthorized, "unauthorized")
			return
		}
		d := s.doc()
		reqs := make([]authz.Request, 0, len(d.Volcanoes))
		for _, v := range d.Volcanoes {
			name, err := resname.Build("volcano", v.ID)
			if err != nil {
				name = ""
			}
			reqs = append(reqs, authz.Request{Permission: permission, Resource: name})
		}
		allowed, err := s.Authz.BatchCheckToken(r.Context(), t, reqs)
		if err != nil {
			api.WriteError(w, http.StatusServiceUnavailable, "authorization unavailable")
			return
		}
		acc, err := s.volcanoAccess(r.Context(), t)
		if err != nil {
			api.WriteError(w, http.StatusServiceUnavailable, "authorization unavailable")
			return
		}
		out := []VolcanoInfo{}
		for i, v := range d.Volcanoes {
			if !allowed[i] {
				continue
			}
			out = append(out, s.volcanoInfo(r.Context(), d, v, acc))
		}
		if len(out) == 0 {
			api.WriteError(w, http.StatusForbidden, "forbidden")
			return
		}
		api.WriteJSON(w, http.StatusOK, map[string]any{"volcanoes": out})
	})
}

func (s *Service) volcanoInfo(ctx context.Context, d *wire.NetworkDocument, v wire.Volcano, acc volcanoAccess) VolcanoInfo {
	info := VolcanoInfo{ID: v.ID, Name: v.Name, DisplayName: v.DisplayName, Summit: summitOf(v)}
	if info.Name == "" {
		info.Name = resname.MustBuild("volcano", v.ID)
	}
	for _, st := range volcanoStations(d, v.ID) {
		if acc.view.all || acc.view.stations[st.Code] {
			info.Stations++
		}
	}
	if acc.assessments {
		if lv, err := s.levels(ctx, v.ID); err == nil && lv.Current != nil {
			info.Level, info.LevelSince = &lv.Current.Level, &lv.Current.Since
		}
	}
	return info
}

// ---- reading the sources, with a short cache shared by every caller ----------------------------------------------

type cached struct {
	at  time.Time
	v   any
	err error
}

type sourceCache struct {
	mu sync.Mutex
	m  map[string]cached
}

const sourceTTL = time.Minute

// fetch reads a source once per key and minute; failures are kept for a few seconds only.
func fetch[T any](s *Service, key string, fn func() (T, error)) (T, error) {
	c := &s.volcanoes
	c.mu.Lock()
	if e, ok := c.m[key]; ok && (time.Since(e.at) < sourceTTL && e.err == nil || time.Since(e.at) < 5*time.Second) {
		c.mu.Unlock()
		v, _ := e.v.(T)
		return v, e.err
	}
	c.mu.Unlock()
	v, err := fn()
	if err != nil && !errors.Is(err, ErrNoSource) {
		slog.Warn("twin: volcano source not read", "source", strings.SplitN(key, "\x00", 2)[0], "err", err)
	}
	c.mu.Lock()
	if c.m == nil || len(c.m) > 2000 {
		c.m = map[string]cached{}
	}
	c.m[key] = cached{time.Now(), v, err}
	c.mu.Unlock()
	return v, err
}

func (s *Service) vsrc() VolcanoSources {
	if s.Volcano != nil {
		return s.Volcano
	}
	if v, ok := s.Sources.(VolcanoSources); ok {
		return v
	}
	return noVolcanoSources{}
}

func key(parts ...any) string {
	b := strings.Builder{}
	for i, p := range parts {
		if i > 0 {
			b.WriteByte(0)
		}
		switch v := p.(type) {
		case time.Time:
			b.WriteString(v.UTC().Format(time.RFC3339))
		case string:
			b.WriteString(v)
		default:
			b.WriteString(fmt.Sprint(v))
		}
	}
	return b.String()
}

func (s *Service) levels(ctx context.Context, volcano string) (*ActivityLevels, error) {
	return fetch(s, key("levels", volcano), func() (*ActivityLevels, error) { return s.vsrc().ActivityLevels(ctx, volcano) })
}

func (s *Service) deformationNetwork(ctx context.Context, volcano string) (*DeformationNetwork, error) {
	return fetch(s, key("deformation-network", volcano), func() (*DeformationNetwork, error) { return s.vsrc().DeformationNetwork(ctx, volcano) })
}

func (s *Service) sourceModels(ctx context.Context, volcano string) ([]SourceModel, error) {
	return fetch(s, key("models", volcano), func() ([]SourceModel, error) { return s.vsrc().SourceModels(ctx, volcano) })
}

func (s *Service) velocities(ctx context.Context, volcano string, from, to time.Time) ([]Velocity, error) {
	return fetch(s, key("velocities", volcano, from, to), func() ([]Velocity, error) { return s.vsrc().Velocities(ctx, volcano, from, to) })
}

// deformationFor is the deformation service's network around this volcano.
func (s *Service) deformationFor(ctx context.Context, volcano string) (*DeformationNetwork, error) {
	n, err := s.deformationNetwork(ctx, volcano)
	if err != nil {
		return nil, err
	}
	if n.Volcano.ID != volcano {
		return nil, ErrNoSource
	}
	return n, nil
}

type noVolcanoSources struct{}

func (noVolcanoSources) Hypocentres(context.Context, string, string, time.Time, time.Time) ([]Hypocentre, error) {
	return nil, ErrNoSource
}
func (noVolcanoSources) Seismicity(context.Context, string, string, time.Time, time.Time) (*Seismicity, error) {
	return nil, ErrNoSource
}
func (noVolcanoSources) Statistics(context.Context, string, string, time.Time, time.Time) (*SeismicStats, error) {
	return nil, ErrNoSource
}
func (noVolcanoSources) ActivityLevels(context.Context, string) (*ActivityLevels, error) {
	return nil, ErrNoSource
}
func (noVolcanoSources) Series(context.Context, string, time.Time, time.Time, int) ([]SeriesPoint, error) {
	return nil, ErrNoSource
}
func (noVolcanoSources) DeformationNetwork(context.Context, string) (*DeformationNetwork, error) {
	return nil, ErrNoSource
}
func (noVolcanoSources) Velocities(context.Context, string, time.Time, time.Time) ([]Velocity, error) {
	return nil, ErrNoSource
}
func (noVolcanoSources) Solutions(context.Context, string, string, time.Time, time.Time) (*Solutions, error) {
	return nil, ErrNoSource
}
func (noVolcanoSources) SourceModels(context.Context, string) ([]SourceModel, error) {
	return nil, ErrNoSource
}
func (noVolcanoSources) TiltStations(context.Context, string) ([]TiltStation, error) {
	return nil, ErrNoSource
}

// ---- geometry -------------------------------------------------------------------------------------------------

const mPerDegLat, mPerDegLonEq = 110574.0, 111320.0

// toLocal is metres east and north of an origin: the deformation service's equirectangular frame.
func toLocal(lon, lat, lon0, lat0 float64) (float64, float64) {
	return (lon - lon0) * mPerDegLonEq * math.Cos(lat0*math.Pi/180), (lat - lat0) * mPerDegLat
}
