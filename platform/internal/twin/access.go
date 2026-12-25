package twin

import (
	"context"
	"strings"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
)

// view is what one caller may see of the twin. A holder of the route's permission on the platform sees everything;
// anyone else sees the nodes they may read in the owning service: stations, places (and their power), links and
// computers, by the same relations the registry checks. Gateways, link probes, health incidents and the Planner's
// records are platform-wide in their services, so only the platform's readers see them. Events need the catalogue.
type view struct {
	all                            bool
	stations, sites, links, assets map[string]bool
	events                         bool
	// Coordinates of restricted places go to the registry's precise-location readers only.
	precise                       bool
	preciseStations, preciseSites map[string]bool
}

func (v view) locate(n Node) bool {
	return !n.Restricted || v.precise || n.Kind == "station" && v.preciseStations[n.Station] || v.preciseSites[n.SiteID]
}

func (v view) empty() bool {
	return !v.all && len(v.stations) == 0 && len(v.sites) == 0 && len(v.links) == 0 && len(v.assets) == 0
}

func (v view) node(n Node) bool {
	if v.all {
		return true
	}
	switch n.Kind {
	case "station":
		return v.stations[n.Station]
	case "post", "office", "repeater", "power":
		return v.sites[n.SiteID]
	case "link":
		return v.links[n.ID]
	case "host":
		return v.assets[strings.TrimPrefix(n.ID, "host:")]
	case "platform":
		return true
	}
	return false
}

// nodeID is node for an id that may not be in the graph any more: a station code or registry site id is judged by
// itself, anything else is the platform's.
func (v view) nodeID(g *Graph, id string) bool {
	if v.all {
		return true
	}
	if n, ok := g.node(id); ok {
		return v.node(n)
	}
	return v.stations[id] || v.sites[id] || v.links[id]
}

// The per-object permissions, by the kind of object they list.
var scopedPermissions = map[string]string{"station": "twin.stations.read", "site": "twin.sites.read", "link": "twin.links.read", "asset": "twin.assets.read"}

type cachedView struct {
	v  view
	at time.Time
}

type viewCache struct {
	mu sync.Mutex
	m  map[string]cachedView
}

// viewFor works out the caller's view for a read route. err is authz.ErrUnavailable when OpenFGA does not answer.
func (s *Service) viewFor(ctx context.Context, t auth.Token, permission string) (view, error) {
	key := t.Principal + "\x00" + t.Kind + "\x00" + t.Audience + "\x00" + permission
	s.views.mu.Lock()
	if c, ok := s.views.m[key]; ok && time.Since(c.at) < authz.CacheTTL {
		s.views.mu.Unlock()
		return c.v, nil
	}
	s.views.mu.Unlock()

	catalogue := resname.MustBuild("catalogue", s.catalogue())
	both, err := s.Authz.BatchCheckToken(ctx, t, []authz.Request{
		{Permission: permission, Resource: platformName},
		{Permission: "events.catalogues.get", Resource: catalogue},
		{Permission: "registry.network.readPreciseLocation", Resource: platformName},
	})
	if err != nil {
		return view{}, err
	}
	v := view{all: both[0], events: both[1], precise: both[2]}
	if !v.precise {
		if v.preciseStations, err = s.listSet(ctx, t, "registry.stations.readPreciseLocation"); err != nil {
			return view{}, err
		}
		if v.preciseSites, err = s.listSet(ctx, t, "registry.sites.readPreciseLocation"); err != nil {
			return view{}, err
		}
	}
	if !v.all {
		lists := map[string]map[string]bool{}
		for typ, perm := range scopedPermissions {
			if lists[typ], err = s.listSet(ctx, t, perm); err != nil {
				return view{}, err
			}
		}
		v.stations, v.sites, v.links, v.assets = lists["station"], lists["site"], lists["link"], lists["asset"]
	}
	s.views.mu.Lock()
	if s.views.m == nil || len(s.views.m) > 10000 {
		s.views.m = map[string]cachedView{}
	}
	s.views.m[key] = cachedView{v, time.Now()}
	s.views.mu.Unlock()
	return v, nil
}

func (s *Service) listSet(ctx context.Context, t auth.Token, permission string) (map[string]bool, error) {
	ids, err := s.Authz.ListObjectsToken(ctx, t, permission)
	if err != nil {
		return nil, err
	}
	set := make(map[string]bool, len(ids))
	for _, id := range ids {
		set[id] = true
	}
	return set, nil
}

func filterGraph(g *Graph, v view) *Graph {
	out := &Graph{GeneratedAt: g.GeneratedAt, Nodes: []Node{}, Edges: []Edge{}}
	keep := map[string]bool{}
	for _, n := range g.Nodes {
		if v.node(n) {
			keep[n.ID] = true
			if !v.locate(n) {
				n.Lon, n.Lat = nil, nil
			}
			out.Nodes = append(out.Nodes, n)
		}
	}
	for _, e := range g.Edges {
		if keep[e.From] && keep[e.To] {
			out.Edges = append(out.Edges, e)
		}
	}
	return out
}

// filterState hides what the caller may not read of a visible node: the gateway's probe of a link and reasons that
// name hidden nodes.
func filterState(g *Graph, st NodeState, v view) NodeState {
	if v.all {
		return st
	}
	if st.Metrics != nil {
		m := *st.Metrics
		m.RTTMs, m.LossPct = nil, nil
		st.Metrics = &m
	}
	reasons := []string{}
	for _, r := range st.Reasons {
		if ref, ok := strings.CutPrefix(r, "upstream:"); ok && !v.nodeID(g, ref) {
			r = "upstream"
		} else if ref, ok := strings.CutPrefix(r, "redundancy:"); ok && !v.nodeID(g, ref) {
			r = "redundancy"
		}
		reasons = append(reasons, r)
	}
	st.Reasons = reasons
	return st
}

// changeVisible: the twin's and the registry's and device's records follow their node; health and the Planner are
// platform-wide sources.
func changeVisible(g *Graph, c Change, v view) bool {
	if v.all {
		return true
	}
	if c.Source == "health" || c.Source == "planner" || c.NodeID == "" {
		return false
	}
	return v.nodeID(g, c.NodeID)
}
