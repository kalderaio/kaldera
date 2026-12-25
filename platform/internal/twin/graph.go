package twin

import (
	"sort"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/contracts/go/wire"
)

const PlatformID = "platform"

func powerID(siteID string) string { return "power:" + siteID }
func gatewayID(id string) string   { return "gw:" + id }
func hostID(assetID string) string { return "host:" + assetID }

var placeKind = map[string]string{wire.SitePost: "post", wire.SiteOffice: "office", wire.SiteRepeater: "repeater"}

// GatewayInfo is what the graph needs of a gateway's report: the stations whose streams it carries.
type GatewayInfo struct {
	ID, Name string
	Stations []string
	Streams  []string
}

// stationOfSID turns FDSN:NET_STA_LOC_B_S_SS into STA.
func stationOfSID(sid string) string {
	parts := strings.Split(strings.TrimPrefix(sid, "FDSN:"), "_")
	if len(parts) < 2 {
		return ""
	}
	return parts[1]
}

func buildName(typ string, ids ...string) string {
	n, err := resname.Build(typ, ids...)
	if err != nil {
		return ""
	}
	return n
}

// BuildGraph makes the dependency graph from the registry and the gateways' reports. An edge from A to B means A
// needs B; edges of one node that share a group are alternatives (gateways carrying the same streams), edges of
// different groups are all needed.
func BuildGraph(doc *wire.NetworkDocument, gateways []GatewayInfo, devChannels map[string][]string, at time.Time) *Graph {
	g := &Graph{GeneratedAt: at.UTC(), Nodes: []Node{}, Edges: []Edge{}}
	add := func(n Node) { g.Nodes = append(g.Nodes, n) }
	dep := func(from, to, role, group string) {
		if group == "" {
			group = role
		}
		g.Edges = append(g.Edges, Edge{From: from, To: to, Role: role, Group: group})
	}

	rooms := map[string]string{}
	for _, s := range doc.Sites {
		if s.Kind == wire.SiteRoom {
			rooms[s.ID] = s.ParentID
		}
	}
	placeOf := func(siteID string) string {
		if p, ok := rooms[siteID]; ok && p != "" {
			return p
		}
		return siteID
	}
	var sites []wire.Site
	siteByID := map[string]wire.Site{}
	for _, s := range doc.Sites {
		if s.Kind == wire.SiteRoom || s.Kind == wire.SiteDepot || s.Retired() {
			continue
		}
		sites = append(sites, s)
		siteByID[s.ID] = s
	}
	siteNode := map[string]string{}
	volcano := "" // for a station that names no volcano it monitors
	if len(doc.Volcanoes) > 0 {
		volcano = doc.Volcanoes[0].ID
	}
	geo := func(s wire.Site, n *Node) {
		if s.Placement.Kind == wire.PlaceGeo && (s.Placement.Lon != 0 || s.Placement.Lat != 0) {
			n.Lon, n.Lat = fptr(s.Placement.Lon), fptr(s.Placement.Lat)
			n.Restricted = s.Classification == wire.ClassRestricted
		}
	}
	for _, s := range sites {
		var n Node
		if s.Kind == wire.SiteStation {
			code := s.Code
			if code == "" {
				code = s.ID
			}
			name := s.StationName
			if name == "" {
				v := volcano
				if len(s.Monitors) > 0 {
					v = s.Monitors[0]
				}
				name = buildName("station", v, code)
			}
			if name == "" {
				name = s.Name
			}
			n = Node{ID: code, Kind: "station", Label: code, Sub: s.DisplayName, SiteID: s.ID, Station: code, Name: name}
		} else {
			kind, ok := placeKind[s.Kind]
			if !ok {
				continue
			}
			n = Node{ID: s.ID, Kind: kind, Label: s.DisplayName, Sub: s.Kind, SiteID: s.ID, Name: s.Name}
		}
		geo(s, &n)
		siteNode[s.ID] = n.ID
		add(n)
		p := Node{ID: powerID(s.ID), Kind: "power", Label: s.DisplayName, Sub: "mains", SiteID: s.ID}
		if s.Kind == wire.SiteStation {
			p.Label, p.Sub = n.Label, "solar"
		}
		geo(s, &p)
		add(p)
		dep(n.ID, p.ID, "power", "")
	}

	var hub *wire.Site
	for _, want := range []bool{true, false} {
		for i := range sites {
			if hub == nil && sites[i].Kind == wire.SiteOffice && (!want || sites[i].HasRole(wire.RoleDataCentre)) {
				hub = &sites[i]
			}
		}
	}
	add(Node{ID: PlatformID, Kind: "platform", Label: "Platform", Sub: "ingest · archive"})
	for _, gw := range gateways {
		n := Node{ID: gatewayID(gw.ID), Kind: "gateway", Label: gw.ID, Name: gw.Name}
		if n.Name == "" {
			n.Name = buildName("gateway", gw.ID)
		}
		if hub != nil {
			n.Sub, n.SiteID = hub.DisplayName, hub.ID
		}
		add(n)
		if hub != nil {
			dep(n.ID, hub.ID, "host", "")
		}
		dep(n.ID, PlatformID, "platform", "")
	}

	// Each link hangs off the end nearer the hub: the far end needs the link, the link needs the near end.
	var links []wire.Link
	for _, l := range doc.Links {
		if _, a := siteNode[placeOf(l.FromSiteID)]; !a {
			continue
		}
		if _, b := siteNode[placeOf(l.ToSiteID)]; !b {
			continue
		}
		links = append(links, l)
	}
	hops := map[string]int{}
	if hub != nil {
		hops[hub.ID] = 0
		queue := []string{hub.ID}
		for len(queue) > 0 {
			here := queue[0]
			queue = queue[1:]
			for _, l := range links {
				a, b := placeOf(l.FromSiteID), placeOf(l.ToSiteID)
				next := ""
				if a == here {
					next = b
				} else if b == here {
					next = a
				}
				if _, seen := hops[next]; next != "" && !seen {
					hops[next] = hops[here] + 1
					queue = append(queue, next)
				}
			}
		}
	}
	hop := func(id string) int {
		if h, ok := hops[id]; ok {
			return h
		}
		return 99
	}
	for _, l := range links {
		a, b := placeOf(l.FromSiteID), placeOf(l.ToSiteID)
		far, near := a, b
		if hop(a) < hop(b) {
			far, near = b, a
		}
		name := l.Name
		if name == "" {
			name = buildName("link", l.ID)
		}
		add(Node{ID: l.ID, Kind: "link", Label: strings.TrimPrefix(l.ID, "link-"), Sub: l.Kind, LinkKind: l.Kind, Name: name})
		role := "uplink"
		if siteByID[far].Kind == wire.SiteStation {
			role = "telemetry"
		}
		dep(siteNode[far], l.ID, role, "")
		dep(l.ID, siteNode[near], "relay", "")
	}

	carried := map[string][]string{}
	for _, gw := range gateways {
		for _, st := range gw.Stations {
			carried[st] = append(carried[st], gw.ID)
		}
	}
	instrumentSite := map[string]string{}
	for _, in := range doc.Instruments {
		instrumentSite[in.ID] = in.SiteID
	}
	assets := map[string]wire.Asset{}
	for _, a := range doc.Assets {
		assets[a.ID] = a
	}
	hostsOf := map[string]map[string]bool{}
	var hostOrder []string
	for _, a := range doc.Acquisitions {
		if a.HostAssetID == "" || a.State == "retired" {
			continue
		}
		for _, ins := range a.InstrumentIDs {
			node, ok := siteNode[placeOf(instrumentSite[ins])]
			if !ok {
				continue
			}
			if hostsOf[node] == nil {
				hostsOf[node] = map[string]bool{}
				hostOrder = append(hostOrder, node)
			}
			hostsOf[node][a.HostAssetID] = true
		}
	}
	hostsAdded := map[string]bool{}
	for _, node := range hostOrder {
		hosts := keys(hostsOf[node])
		for _, h := range hosts {
			if !hostsAdded[h] {
				hostsAdded[h] = true
				asset := assets[h]
				where := ""
				if asset.SiteID != "" {
					where = placeOf(asset.SiteID)
				}
				label := asset.AssetTag
				if label == "" {
					label = h
				}
				name := asset.Name
				if name == "" {
					name = buildName("asset", h)
				}
				add(Node{ID: hostID(h), Kind: "host", Label: label, Sub: asset.Model, SiteID: where, Name: name})
				if _, ok := siteNode[where]; ok {
					dep(hostID(h), powerID(where), "power", "")
				}
			}
			dep(node, hostID(h), "acquisition", "")
		}
	}

	for i := range g.Nodes {
		n := &g.Nodes[i]
		if n.Kind != "station" {
			n.Channels = []string{}
			continue
		}
		for _, gw := range carried[n.Station] {
			dep(n.ID, gatewayID(gw), "gateway", "")
		}
		set := map[string]bool{}
		for _, gw := range gateways {
			for _, sid := range gw.Streams {
				if stationOfSID(sid) == n.Station && !strings.HasSuffix(sid, "_L_O_G") {
					set[sid] = true
				}
			}
		}
		for _, c := range devChannels[n.Station] {
			set[c] = true
		}
		n.Channels = keys(set)
	}
	return g
}

func keys[V any](m map[string]V) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// groups returns each node's dependencies by group: every group is needed, any member of a group is enough.
func (g *Graph) groups() map[string][][]string {
	idx := map[string]map[string]int{}
	out := map[string][][]string{}
	for _, e := range g.Edges {
		if idx[e.From] == nil {
			idx[e.From] = map[string]int{}
		}
		i, ok := idx[e.From][e.Group]
		if !ok {
			i = len(out[e.From])
			idx[e.From][e.Group] = i
			out[e.From] = append(out[e.From], nil)
		}
		out[e.From][i] = append(out[e.From][i], e.To)
	}
	return out
}

func (g *Graph) node(id string) (Node, bool) {
	for _, n := range g.Nodes {
		if n.ID == id {
			return n, true
		}
	}
	return Node{}, false
}

func (g *Graph) index() map[string]Node {
	m := make(map[string]Node, len(g.Nodes))
	for _, n := range g.Nodes {
		m[n.ID] = n
	}
	return m
}

// stationOf is the station a node belongs to: its own, or the one station it alone serves (its telemetry link, its
// power supply).
func (g *Graph) stationOf(id string) string {
	idx := g.index()
	n, ok := idx[id]
	if !ok {
		return ""
	}
	if n.Station != "" {
		return n.Station
	}
	var served []Node
	for _, e := range g.Edges {
		if e.To == id && (e.Role == "telemetry" || e.Role == "power") {
			served = append(served, idx[e.From])
		}
	}
	if len(served) == 1 && served[0].Kind == "station" {
		return served[0].Station
	}
	return ""
}

// Effect is what a failure does to a node, with the path from it to the failed node that causes it.
type Effect struct {
	Effect string
	Path   []string
}

// Propagate fails the given nodes. A node is down when it failed itself or when every member of one of its
// dependency groups is down; it is degraded when it lost part of a group but keeps another member. Degraded does not
// propagate: what still works keeps its dependents working.
func (g *Graph) Propagate(failed []string) map[string]Effect {
	groups := g.groups()
	down := map[string][]string{}
	for _, r := range failed {
		down[r] = []string{r}
	}
	for changed := true; changed; {
		changed = false
		for _, n := range g.Nodes {
			if _, ok := down[n.ID]; ok {
				continue
			}
			for _, deps := range groups[n.ID] {
				all := len(deps) > 0
				for _, d := range deps {
					if _, ok := down[d]; !ok {
						all = false
						break
					}
				}
				if all {
					down[n.ID] = append([]string{n.ID}, down[deps[0]]...)
					changed = true
					break
				}
			}
		}
	}
	out := map[string]Effect{}
	for id, path := range down {
		out[id] = Effect{Down, path}
	}
	for _, n := range g.Nodes {
		if _, ok := down[n.ID]; ok {
			continue
		}
	groups:
		for _, deps := range groups[n.ID] {
			for _, d := range deps {
				if p, ok := down[d]; ok {
					out[n.ID] = Effect{Degraded, append([]string{n.ID}, p...)}
					break groups
				}
			}
		}
	}
	return out
}
