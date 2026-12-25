package health

import (
	"encoding/json"
	"sort"
)

// Topology is the part of the registry the rules need: which FDSN stations route through which
// telemetry hubs (posts, repeaters) on their way to the office.
type Topology struct {
	names      map[string]string   // site ID -> name
	behind     map[string][]string // hub site ID -> "NET.STA" of stations whose route passes through it
	linkBehind map[string][]string // link ID -> "NET.STA" of stations whose route uses it
	linkNames  map[string]string   // link ID -> "From – To"
}

type regDoc struct {
	Sites []struct {
		ID          string   `json:"id"`
		Name        string   `json:"display_name"`
		Kind        string   `json:"kind"`
		Roles       []string `json:"roles"`
		NetworkCode string   `json:"network_code"`
		Code        string   `json:"code"`
	} `json:"sites"`
	Links []struct {
		ID   string `json:"id"`
		From string `json:"from_site_id"`
		To   string `json:"to_site_id"`
	} `json:"links"`
}

// RegistryGateway is a gateway as the registry maps it: its device id and the canary stream it synthesises to prove
// the path from the field to the archive (empty for none).
type RegistryGateway struct {
	ID        string `json:"id"`
	CanarySID string `json:"canary_sid"`
}

// GatewaysFromRegistry lists the gateways of the registry's network document, by id.
func GatewaysFromRegistry(doc []byte) ([]RegistryGateway, error) {
	var d struct {
		Gateways []RegistryGateway `json:"gateways"`
	}
	if err := json.Unmarshal(doc, &d); err != nil {
		return nil, err
	}
	sort.Slice(d.Gateways, func(i, j int) bool { return d.Gateways[i].ID < d.Gateways[j].ID })
	return d.Gateways, nil
}

func hasRole(roles []string, want ...string) bool {
	for _, r := range roles {
		for _, w := range want {
			if r == w {
				return true
			}
		}
	}
	return false
}

// TopologyFromRegistry builds the topology from the registry's network document. A station's route is the
// shortest path over links to a site with the data-centre or operations-centre role; every site on that path with
// the telemetry-hub role, other than the station and the destination, is a hub the station depends on.
func TopologyFromRegistry(doc []byte) (*Topology, error) {
	var d regDoc
	if err := json.Unmarshal(doc, &d); err != nil {
		return nil, err
	}
	t := &Topology{names: map[string]string{}, behind: map[string][]string{}, linkBehind: map[string][]string{},
		linkNames: map[string]string{}}
	adj := map[string][]string{}
	linkOf := map[[2]string]string{}
	for _, l := range d.Links {
		adj[l.From] = append(adj[l.From], l.To)
		adj[l.To] = append(adj[l.To], l.From)
		linkOf[[2]string{l.From, l.To}], linkOf[[2]string{l.To, l.From}] = l.ID, l.ID
	}
	roles := map[string][]string{}
	for _, s := range d.Sites {
		t.names[s.ID] = s.Name
		roles[s.ID] = s.Roles
	}
	for _, l := range d.Links {
		t.linkNames[l.ID] = t.Name(l.From) + " – " + t.Name(l.To)
	}
	for _, s := range d.Sites {
		if s.Code == "" || s.NetworkCode == "" {
			continue // not an FDSN station
		}
		path := route(s.ID, adj, func(id string) bool { return hasRole(roles[id], "data-centre", "operations-centre") })
		station := s.NetworkCode + "." + s.Code
		for i := 1; i < len(path); i++ {
			if id := linkOf[[2]string{path[i-1], path[i]}]; id != "" {
				t.linkBehind[id] = append(t.linkBehind[id], station)
			}
		}
		for _, hop := range path {
			if hop != s.ID && !hasRole(roles[hop], "data-centre", "operations-centre") && hasRole(roles[hop], "telemetry-hub") {
				t.behind[hop] = append(t.behind[hop], station)
			}
		}
	}
	for k := range t.behind {
		sort.Strings(t.behind[k])
	}
	for k := range t.linkBehind {
		sort.Strings(t.linkBehind[k])
	}
	return t, nil
}

// route returns the shortest path from start to the first site where done is true (breadth first).
func route(start string, adj map[string][]string, done func(string) bool) []string {
	prev := map[string]string{start: ""}
	queue := []string{start}
	for len(queue) > 0 {
		cur := queue[0]
		queue = queue[1:]
		if done(cur) {
			var path []string
			for n := cur; n != ""; n = prev[n] {
				path = append([]string{n}, path...)
			}
			return path
		}
		next := append([]string(nil), adj[cur]...)
		sort.Strings(next)
		for _, n := range next {
			if _, seen := prev[n]; !seen {
				prev[n] = cur
				queue = append(queue, n)
			}
		}
	}
	return nil
}

// Hubs lists hub site IDs that have stations behind them.
func (t *Topology) Hubs() []string {
	out := make([]string, 0, len(t.behind))
	for k := range t.behind {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// StationsBehind lists the stations ("NET.STA") routed through a hub.
func (t *Topology) StationsBehind(hub string) []string { return t.behind[hub] }

func (t *Topology) Name(id string) string {
	if n := t.names[id]; n != "" {
		return n
	}
	return id
}

// StationsVia lists the stations ("NET.STA") whose route to the office uses a link.
func (t *Topology) StationsVia(link string) []string { return t.linkBehind[link] }

// LinkName is a link's display name ("From – To").
func (t *Topology) LinkName(id string) string {
	if n := t.linkNames[id]; n != "" {
		return n
	}
	return id
}
