package twin

import (
	"context"
	"log/slog"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/api"
)

const coverageRadiusKm = 10

type eventCache struct {
	mu  sync.Mutex
	at  time.Time
	evs []eventInput
}

// recentEvents are the located events of the last 30 days in the catalogue, kept for two minutes.
func (s *Service) recentEvents(ctx context.Context, volcano string) []eventInput {
	s.events.mu.Lock()
	defer s.events.mu.Unlock()
	now := s.now()
	if !s.events.at.IsZero() && now.Sub(s.events.at) < 2*time.Minute {
		return s.events.evs
	}
	evs, err := s.Sources.Events(ctx, s.catalogue(), volcano, now.Add(-30*24*time.Hour), now)
	if err != nil {
		if err != ErrNoSource {
			slog.Warn("twin: events not read", "err", err)
		}
		return nil
	}
	s.events.at, s.events.evs = now, eventInputs(evs)
	return s.events.evs
}

// checkFailed validates a failure list against the caller's graph.
func checkFailed(g *Graph, v view, failed []string) ([]string, error) {
	if len(failed) == 0 {
		return nil, fail(400, "failed lists at least one node")
	}
	if len(failed) > 20 {
		return nil, fail(400, "failed lists at most 20 nodes")
	}
	var ids, unknown []string
	for _, id := range failed {
		id = strings.TrimSpace(id)
		if id == "" || slices.Contains(ids, id) {
			continue
		}
		ids = append(ids, id)
		if n, ok := g.node(id); !ok || !v.node(n) {
			unknown = append(unknown, id)
		}
	}
	if len(unknown) > 0 {
		return nil, fail(422, "unknown node: %s", strings.Join(unknown, ", "))
	}
	if slices.Contains(ids, PlatformID) {
		return nil, fail(422, "the platform itself cannot be failed here")
	}
	if len(ids) == 0 {
		return nil, fail(400, "failed lists at least one node")
	}
	return ids, nil
}

// impact works out what failing nodes takes down, against what is already down at the time. Propagation runs on
// the whole graph; the answer shows only what the caller may read.
func (s *Service) impact(ctx context.Context, failed []string, at time.Time, v view) (*Impact, error) {
	snap, err := s.snapshotAt(ctx, at)
	if err != nil {
		return nil, err
	}
	w := s.current()
	g := w.Graph
	var already []string
	for _, n := range snap.Nodes {
		if n.Condition == Down && (len(n.Reasons) == 0 || !strings.HasPrefix(n.Reasons[0], "upstream:")) {
			if _, ok := g.node(n.ID); ok {
				already = append(already, n.ID)
			}
		}
	}
	before := g.Propagate(already)
	after := g.Propagate(append(append([]string{}, already...), failed...))

	var stations []Node
	for _, n := range g.Nodes {
		if n.Kind == "station" && v.node(n) {
			stations = append(stations, n)
		}
	}
	isDown := func(fx map[string]Effect, id string) bool { return fx[id].Effect == Down }
	out := &Impact{At: snap.At, Failed: failed, Affected: []Affected{}, StationsLost: []string{}, StationsDegraded: []string{}, ChannelsLost: []string{}, Events: []EventEffect{}}
	var upBefore, upAfter []LonLat
	lost := map[string]bool{}
	coords := map[string]LonLat{}
	channelsTotal := 0
	for _, n := range stations {
		p := LonLat{}
		hasPos := n.Lon != nil && n.Lat != nil && v.locate(n)
		if hasPos {
			p = LonLat{*n.Lon, *n.Lat}
			coords[n.Station] = p
		}
		if !isDown(before, n.ID) {
			channelsTotal += len(n.Channels)
			if hasPos {
				upBefore = append(upBefore, p)
			}
			if isDown(after, n.ID) {
				lost[n.Station] = true
				out.StationsLost = append(out.StationsLost, n.ID)
				out.ChannelsLost = append(out.ChannelsLost, n.Channels...)
			}
		}
		if !isDown(after, n.ID) && hasPos {
			upAfter = append(upAfter, p)
		}
		if before[n.ID].Effect != Degraded && after[n.ID].Effect == Degraded {
			out.StationsDegraded = append(out.StationsDegraded, n.ID)
		}
	}

	// The failed nodes always show as failed, even those already down.
	for _, id := range failed {
		out.Affected = append(out.Affected, Affected{ID: id, Effect: Down, Path: []string{id}})
	}
	for _, id := range keys(after) {
		e := after[id]
		if slices.Contains(failed, id) {
			continue
		}
		if b, ok := before[id]; ok && (b.Effect == Down || b.Effect == e.Effect) {
			continue
		}
		n, ok := g.node(id)
		if !ok || !v.node(n) {
			continue
		}
		path := []string{}
		for _, p := range e.Path {
			if v.nodeID(g, p) {
				path = append(path, p)
			}
		}
		out.Affected = append(out.Affected, Affected{ID: id, Effect: e.Effect, Path: path})
	}

	var all []LonLat
	for _, p := range coords {
		all = append(all, p)
	}
	if len(all) == 0 {
		all = []LonLat{{0, 0}}
	}
	grid := gridAround(all, 6, 28)
	cb, ca := coverageCells(grid, upBefore, coverageRadiusKm), coverageCells(grid, upAfter, coverageRadiusKm)
	ab, aa := areaByQuality(grid, cb), areaByQuality(grid, ca)
	out.Coverage = Coverage{Grid: grid, Before: cb, After: ca, AreaKm2Before: ab, AreaKm2After: aa, RadiusKm: coverageRadiusKm}

	if v.events && w.Poll.Doc != nil {
		for _, vo := range w.Poll.Doc.Volcanoes {
			for _, e := range s.recentEvents(ctx, vo.ID) {
				out.Events = append(out.Events, eventEffect(e, coords, lost))
			}
		}
	}
	sort.Slice(out.Events, func(i, j int) bool { return out.Events[i].Time.After(out.Events[j].Time) })
	degraded, unlocatable := 0, 0
	for _, e := range out.Events {
		if len(e.LostStations) > 0 {
			degraded++
		}
		if e.LocatableBefore && !e.LocatableAfter {
			unlocatable++
		}
	}
	out.Summary = ImpactSummary{StationsTotal: len(stations), StationsLost: len(out.StationsLost), ChannelsTotal: channelsTotal,
		ChannelsLost: len(out.ChannelsLost), EventsChecked: len(out.Events), EventsDegraded: degraded, EventsUnlocatable: unlocatable,
		LocatableKm2Before: round(ab.Good+ab.Fair, 1), LocatableKm2After: round(aa.Good+aa.Fair, 1)}
	return out, nil
}

func (s *Service) postImpact(c *call) (int, any, error) {
	var b struct {
		Failed []string `json:"failed"`
		At     string   `json:"at"`
	}
	if err := c.decode(&b); err != nil {
		return 0, nil, err
	}
	at, err := s.asOf(c, b.At)
	if err != nil {
		return 0, nil, err
	}
	failed, err := checkFailed(s.current().Graph, c.view, b.Failed)
	if err != nil {
		return 0, nil, err
	}
	imp, err := s.impact(c.ctx(), failed, at, c.view)
	return 200, imp, err
}

// ---- scenarios --------------------------------------------------------------------------------------------------

type scenarioInput struct {
	Title       *string  `json:"title"`
	Description *string  `json:"description"`
	Failed      []string `json:"failed"`
	hasFailed   bool
}

func (s *Service) readScenario(c *call, partial bool) (scenarioInput, error) {
	var raw map[string]any
	if err := c.decode(&raw); err != nil {
		return scenarioInput{}, err
	}
	var in scenarioInput
	if v, ok := raw["title"]; ok {
		t, isStr := v.(string)
		if !isStr {
			return in, fail(400, "title must be a string")
		}
		t = strings.TrimSpace(t)
		in.Title = &t
	}
	if in.Title == nil && !partial || in.Title != nil && *in.Title == "" {
		return in, fail(400, "title is required")
	}
	if in.Title != nil && utf8.RuneCountInString(*in.Title) > 120 {
		return in, fail(400, "title is at most 120 characters")
	}
	if v, ok := raw["description"]; ok {
		d, isStr := v.(string)
		if !isStr {
			return in, fail(400, "description must be a string")
		}
		d = strings.TrimSpace(d)
		if utf8.RuneCountInString(d) > 2000 {
			return in, fail(400, "description is at most 2000 characters")
		}
		in.Description = &d
	}
	if v, ok := raw["failed"]; ok || !partial {
		arr, _ := v.([]any)
		for _, x := range arr {
			str, isStr := x.(string)
			if !isStr {
				return in, fail(400, "failed lists node ids")
			}
			in.Failed = append(in.Failed, str)
		}
		in.hasFailed = true
	}
	return in, nil
}

func (s *Service) listScenarios(c *call) (int, any, error) {
	list, err := s.Store.Scenarios(c.ctx())
	if err != nil {
		return 0, nil, err
	}
	sort.Slice(list, func(i, j int) bool { return list[i].UpdatedAt.After(list[j].UpdatedAt) })
	if list == nil {
		list = []Scenario{}
	}
	return 200, map[string]any{"scenarios": list}, nil
}

func (s *Service) getScenario(c *call) (int, any, error) {
	sc, ok, err := s.Store.Scenario(c.ctx(), c.r.PathValue("id"))
	if err != nil {
		return 0, nil, err
	}
	if !ok {
		return 0, nil, fail(404, "no such scenario")
	}
	return 200, sc, nil
}

func (s *Service) createScenario(c *call) (int, any, error) {
	in, err := s.readScenario(c, false)
	if err != nil {
		return 0, nil, err
	}
	failed, err := checkFailed(s.current().Graph, c.view, in.Failed)
	if err != nil {
		return 0, nil, err
	}
	imp, err := s.impact(c.ctx(), failed, s.now(), c.view)
	if err != nil {
		return 0, nil, err
	}
	now := s.now()
	id := api.NewID("sc")
	sc := Scenario{ID: id, Name: resname.MustBuild("twin_scenario", id), Title: *in.Title, Failed: failed, Summary: imp.Summary, CreatedAt: now, CreatedBy: c.actor(), UpdatedAt: now}
	if in.Description != nil {
		sc.Description = *in.Description
	}
	if err := s.Store.PutScenario(c.ctx(), sc); err != nil {
		return 0, nil, err
	}
	c.audit("scenario created", sc.Name, "failed", strings.Join(failed, ","))
	return 201, sc, nil
}

func (s *Service) patchScenario(c *call) (int, any, error) {
	sc, ok, err := s.Store.Scenario(c.ctx(), c.r.PathValue("id"))
	if err != nil {
		return 0, nil, err
	}
	if !ok {
		return 0, nil, fail(404, "no such scenario")
	}
	in, err := s.readScenario(c, true)
	if err != nil {
		return 0, nil, err
	}
	if in.Title != nil {
		sc.Title = *in.Title
	}
	if in.Description != nil {
		sc.Description = *in.Description
	}
	if in.hasFailed {
		if sc.Failed, err = checkFailed(s.current().Graph, c.view, in.Failed); err != nil {
			return 0, nil, err
		}
	}
	imp, err := s.impact(c.ctx(), sc.Failed, s.now(), c.view)
	if err != nil {
		return 0, nil, err
	}
	sc.Summary, sc.UpdatedAt = imp.Summary, s.now()
	if err := s.Store.PutScenario(c.ctx(), sc); err != nil {
		return 0, nil, err
	}
	c.audit("scenario updated", sc.Name)
	return 200, sc, nil
}

func (s *Service) deleteScenario(c *call) (int, any, error) {
	id := c.r.PathValue("id")
	ok, err := s.Store.DeleteScenario(c.ctx(), id)
	if err != nil {
		return 0, nil, err
	}
	if !ok {
		return 0, nil, fail(404, "no such scenario")
	}
	c.audit("scenario deleted", resname.MustBuild("twin_scenario", id))
	return 204, nil, nil
}
