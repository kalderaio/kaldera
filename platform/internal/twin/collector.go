package twin

import (
	"context"
	"fmt"
	"log/slog"
	"math"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

// Poll reads every source once and makes the twin's current state from it. A source that does not answer keeps its
// last good reading. The leader also records what changed, the day's snapshot, the hour's conditions and the
// sources' own records.
func (s *Service) Poll(ctx context.Context) error {
	now := s.now()
	s.pollMu.Lock()
	prev := s.last
	p := &Poll{At: now, Failed: map[string]string{}}
	if prev != nil {
		p.Doc, p.Gateways, p.Stations, p.QC = prev.Doc, prev.Gateways, prev.Stations, prev.QC
	}
	s.pollMu.Unlock()

	var wg sync.WaitGroup
	var mu sync.Mutex
	try := func(name string, fn func() error) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := fn(); err != nil {
				mu.Lock()
				p.Failed[name] = err.Error()
				mu.Unlock()
			}
		}()
	}
	try("registry", func() error {
		d, err := s.Sources.Network(ctx)
		if err == nil {
			mu.Lock()
			p.Doc = d
			mu.Unlock()
		}
		return err
	})
	try("gateways", func() error {
		g, err := s.Sources.Gateways(ctx)
		if err == nil {
			mu.Lock()
			p.Gateways = g
			mu.Unlock()
		}
		return err
	})
	try("stations", func() error {
		st, err := s.Sources.Stations(ctx)
		if err == nil {
			mu.Lock()
			p.Stations = st
			mu.Unlock()
		}
		return err
	})
	try("qc", func() error {
		q, err := s.Sources.QC(ctx)
		if err == nil {
			mu.Lock()
			p.QC = q
			mu.Unlock()
		}
		return err
	})
	wg.Wait()
	for name, e := range p.Failed {
		slog.Warn("twin: source did not answer; keeping its last reading", "source", name, "err", e)
	}

	w := NewWorld(p)
	s.pollMu.Lock()
	s.last = p
	s.world = w
	s.pollMu.Unlock()
	if p.Doc == nil || !s.leader() {
		return nil
	}
	return s.record(ctx, w)
}

func (s *Service) leader() bool { return s.Leader == nil || s.Leader() }

// RunPolls polls every interval until ctx ends.
func (s *Service) RunPolls(ctx context.Context, every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		if err := s.Poll(ctx); err != nil && ctx.Err() == nil {
			slog.Error("twin: recording failed", "err", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

func (s *Service) record(ctx context.Context, w *World) error {
	at := w.At
	cur, err := s.Store.Current(ctx)
	if err != nil {
		return err
	}
	var changed []NodeState
	var log []Change
	for _, n := range w.Graph.Nodes {
		next := w.States[n.ID]
		prev, had := cur[n.ID]
		if had && !significant(prev, next) {
			continue
		}
		changed = append(changed, next)
		if !had {
			continue
		}
		station := w.Graph.stationOf(n.ID)
		if prev.Condition != next.Condition {
			log = append(log, Change{ID: fmt.Sprintf("tw-%s-%d", n.ID, at.UnixMilli()), At: at, NodeID: n.ID, Station: station, Source: "twin",
				Kind: "condition", Summary: strings.Join(next.Reasons, " "), From: prev.Condition, To: next.Condition, Ref: n.Name})
		}
		log = append(log, configChanges(n, station, at, prev, next)...)
	}
	var removed []string
	for id := range cur {
		if _, ok := w.States[id]; !ok {
			removed = append(removed, id)
		}
	}
	if err := s.Store.Record(ctx, at, changed, removed); err != nil {
		return err
	}
	day := at.UTC().Truncate(24 * time.Hour)
	if ok, err := s.Store.HasSnapshot(ctx, day); err != nil {
		return err
	} else if !ok {
		all := make([]NodeState, 0, len(w.States))
		for _, n := range w.Graph.Nodes {
			all = append(all, w.States[n.ID])
		}
		if err := s.Store.PutSnapshot(ctx, day, at, all); err != nil {
			return err
		}
	}
	hours := map[string]byte{}
	var samples []MetricSample
	hour := at.UTC().Truncate(time.Hour)
	for id, st := range w.States {
		hours[id] = conditionChar[st.Condition]
		if st.Metrics != nil && st.Metrics.LossPct != nil {
			samples = append(samples, MetricSample{NodeID: id, Metric: "loss_pct", Hour: hour, V: *st.Metrics.LossPct})
		}
		if st.Metrics != nil && st.Metrics.StoragePct != nil {
			samples = append(samples, MetricSample{NodeID: id, Metric: "storage_pct", Hour: hour, V: *st.Metrics.StoragePct})
		}
	}
	if err := s.Store.PutHours(ctx, hour, hours); err != nil {
		return err
	}
	if err := s.Store.PutSamples(ctx, samples); err != nil {
		return err
	}
	log = append(log, s.sourceChanges(ctx, w)...)
	if err := s.Store.PutChanges(ctx, log); err != nil {
		return err
	}
	if s.lastPrune.IsZero() || at.Sub(s.lastPrune) > time.Hour {
		if err := s.Store.Prune(ctx, at.Add(-s.retention())); err != nil {
			return err
		}
		s.lastPrune = at
	}
	return nil
}

// significant reports whether a node's state moved enough to record: its condition, reasons or configuration, or a
// measure beyond its noise.
func significant(a, b NodeState) bool {
	if a.Condition != b.Condition || !slices.Equal(a.Reasons, b.Reasons) || !sameConfig(a.Reported, b.Reported) || !sameConfig(a.Desired, b.Desired) {
		return true
	}
	if (a.Metrics == nil) != (b.Metrics == nil) {
		return true
	}
	if a.Metrics == nil {
		return false
	}
	ma, mb := a.Metrics, b.Metrics
	moved := func(x, y *float64, abs, rel float64) bool {
		if (x == nil) != (y == nil) {
			return true
		}
		if x == nil {
			return false
		}
		d := math.Abs(*x - *y)
		return d >= abs && (rel == 0 || d >= rel*math.Max(math.Abs(*x), math.Abs(*y)))
	}
	return moved(ma.BatteryV, mb.BatteryV, 0.1, 0) || moved(ma.TemperatureC, mb.TemperatureC, 2, 0) ||
		moved(ma.LatencyS, mb.LatencyS, 2, 0.5) || moved(ma.CompletenessPct, mb.CompletenessPct, 5, 0) ||
		moved(ma.MassMaxPct, mb.MassMaxPct, 2, 0) || moved(ma.RTTMs, mb.RTTMs, 20, 0.5) ||
		moved(ma.LossPct, mb.LossPct, 5, 0) || moved(ma.StoragePct, mb.StoragePct, 2, 0) ||
		moved(ma.NoiseDB, mb.NoiseDB, 3, 0)
}

func sameConfig(a, b *StationConfig) bool {
	if a == nil || b == nil {
		return a == b
	}
	return a.AgentVersion == b.AgentVersion && a.ConfigVersion == b.ConfigVersion && a.SampleIntervalMs == b.SampleIntervalMs && slices.Equal(a.Channels, b.Channels)
}

func configChanges(n Node, station string, at time.Time, prev, next NodeState) []Change {
	var out []Change
	mk := func(source, kind, what, from, to string) {
		out = append(out, Change{ID: fmt.Sprintf("dv-%s-%s-%d", n.ID, what, at.UnixMilli()), At: at, NodeID: n.ID, Station: station, Source: source,
			Kind: kind, Summary: what, From: from, To: to, Ref: n.Name})
	}
	if prev.Desired != nil && next.Desired != nil {
		if prev.Desired.ConfigVersion != next.Desired.ConfigVersion {
			mk("device", "config", "desired-state", fmt.Sprint(prev.Desired.ConfigVersion), fmt.Sprint(next.Desired.ConfigVersion))
		}
		// The agent build a station should run is set by the fleet service's rollouts.
		if prev.Desired.AgentVersion != next.Desired.AgentVersion {
			mk("fleet", "firmware", "desired-agent", prev.Desired.AgentVersion, next.Desired.AgentVersion)
		}
	}
	if prev.Reported != nil && next.Reported != nil && prev.Reported.AgentVersion != next.Reported.AgentVersion {
		mk("device", "firmware", "agent", prev.Reported.AgentVersion, next.Reported.AgentVersion)
	}
	return out
}

// sourceChanges turns the sources' own records into change log entries: the registry's change log, health
// incidents, the Planner's maintenance visits and the status of tasks about the network.
func (s *Service) sourceChanges(ctx context.Context, w *World) []Change {
	g, doc, at := w.Graph, w.Poll.Doc, w.At
	idx := g.index()
	siteNode := map[string]string{}
	for _, n := range g.Nodes {
		if n.SiteID != "" && n.Kind != "power" && n.Kind != "gateway" && n.Kind != "host" {
			siteNode[n.SiteID] = n.ID
		}
	}
	rooms := map[string]string{}
	for _, st := range doc.Sites {
		if st.Kind == wire.SiteRoom {
			rooms[st.ID] = st.ParentID
		}
	}
	nodeOfSite := func(site string) string {
		if p, ok := rooms[site]; ok {
			site = p
		}
		return siteNode[site]
	}
	instrumentSite := map[string]string{}
	for _, in := range doc.Instruments {
		instrumentSite[in.ID] = in.SiteID
	}
	assetSite := map[string]string{}
	for _, a := range doc.Assets {
		assetSite[a.ID] = a.SiteID
	}
	known := func(id string) string {
		if _, ok := idx[id]; ok {
			return id
		}
		return ""
	}
	var out []Change
	add := func(c Change) {
		c.Station = g.stationOf(c.NodeID)
		out = append(out, c)
	}
	oldest := at.Add(-s.retention())

	since := oldest
	if v, _ := s.Store.Meta(ctx, "registry_since"); v != "" {
		if t, err := time.Parse(time.RFC3339Nano, v); err == nil && t.After(since) {
			since = t
		}
	}
	if evs, err := s.Sources.RegistryChanges(ctx, since); err != nil {
		slog.Warn("twin: registry change log not read", "err", err)
	} else {
		last := since
		for _, e := range evs {
			if e.At.After(last) {
				last = e.At
			}
			node := ""
			switch e.ObjectType {
			case "link":
				node = known(e.ObjectID)
			case "site":
				node = nodeOfSite(e.ObjectID)
			case "instrument":
				node = nodeOfSite(instrumentSite[e.ObjectID])
			case "asset":
				node = known(hostID(e.ObjectID))
				if node == "" {
					site := assetSite[e.ObjectID]
					if site == "" {
						site = e.SiteID
					}
					node = nodeOfSite(site)
				}
			default:
				node = nodeOfSite(e.SiteID)
			}
			kind := "structure"
			switch {
			case e.Kind == "maintenance" || e.Kind == "visit":
				kind = "visit"
			case e.Kind == "note":
				kind = "note"
			case e.ObjectType == "asset" || e.ObjectType == "instrument":
				kind = "equipment"
			}
			add(Change{ID: "rg-" + e.ID, At: e.At.UTC(), NodeID: node, Source: "registry", Kind: kind, Summary: e.Summary, To: e.Kind, Actor: e.Actor, Ref: e.ObjectName})
		}
		// The next poll asks again from the last entry seen, so entries written in the same instant are not lost.
		_ = s.Store.PutMeta(ctx, "registry_since", last.UTC().Format(time.RFC3339Nano))
	}

	if incs, err := s.Sources.Incidents(ctx); err != nil && err != ErrNoSource {
		slog.Warn("twin: health incidents not read", "err", err)
	} else {
		for _, inc := range incs {
			if inc.OpenedAt.Before(oldest) {
				continue
			}
			node := ""
			if inc.Root.Kind == "gateway" {
				node = known(gatewayID(inc.Root.ID))
			} else {
				node = known(inc.Root.ID)
				if node == "" {
					node = nodeOfSite(inc.Root.ID)
				}
			}
			state := "open"
			if inc.Resolved != nil && *inc.Resolved != "" {
				state = "resolved"
			}
			add(Change{ID: fmt.Sprintf("hl-%s-%d", inc.Key, inc.OpenedAt.Unix()), At: inc.OpenedAt.UTC(), NodeID: node, Source: "health", Kind: "incident",
				Summary: inc.Reason, From: inc.Root.Layer, To: state, Actor: inc.Owner, Ref: inc.Key})
		}
	}

	if scheds, err := s.Sources.Maintenance(ctx); err != nil && err != ErrNoSource {
		slog.Warn("twin: Planner maintenance not read", "err", err)
	} else {
		for _, sc := range scheds {
			node := known(sc.Station)
			if node == "" && sc.AssetID != "" {
				node = known(hostID(sc.AssetID))
			}
			if node == "" {
				node = nodeOfSite(sc.SiteID)
			}
			for _, l := range sc.Log {
				t, err := time.Parse("2006-01-02", l.Day)
				if err != nil {
					continue
				}
				t = t.Add(9 * time.Hour)
				if l.At != nil {
					t = l.At.UTC()
				}
				if t.Before(oldest) || t.After(at) {
					continue
				}
				add(Change{ID: "pl-" + l.ID, At: t, NodeID: node, Source: "planner", Kind: "visit", Summary: sc.Title, To: l.Notes, Actor: l.By, Ref: sc.Name})
			}
		}
	}

	if tasks, err := s.Sources.Tasks(ctx); err != nil && err != ErrNoSource {
		slog.Warn("twin: Planner tasks not read", "err", err)
	} else {
		for _, t := range tasks {
			node := ""
			for _, st := range t.Stations {
				if node = known(st); node != "" {
					break
				}
			}
			for _, a := range t.Assets {
				if node == "" {
					node = known(hostID(a))
					if node == "" {
						node = nodeOfSite(assetSite[a])
					}
				}
			}
			for _, site := range t.Sites {
				if node == "" {
					node = nodeOfSite(site)
				}
			}
			if node == "" {
				continue
			}
			for _, a := range t.Activity {
				if (a.Kind != "created" && a.Kind != "status") || a.At.Before(oldest) {
					continue
				}
				to := a.To
				if a.Kind == "created" {
					to = "created"
				}
				add(Change{ID: "pt-" + a.ID, At: a.At.UTC(), NodeID: node, Source: "planner", Kind: "note", Summary: t.Title, From: a.From, To: to, Actor: a.By, Ref: t.Name})
			}
		}
	}
	return out
}
