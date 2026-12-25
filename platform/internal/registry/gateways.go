package registry

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

var (
	gatewayIDPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,63}$`)
	screamIDPattern  = regexp.MustCompile(`^[A-Z0-9]{1,8}$`)
	slStationPattern = regexp.MustCompile(`^[A-Z0-9]{1,2}_[A-Z0-9]{1,5}$`)
	slSelectPattern  = regexp.MustCompile(`^!?[A-Z0-9?-]{1,5}(\.[A-Z?])?$`)
	seedCodePattern  = regexp.MustCompile(`^[A-Z0-9]{1,5}$`)
)

// GatewayPatch changes a gateway's own fields. A nil field is left as it is.
type GatewayPatch struct {
	DisplayName *string
	HostAssetID *string
	CanarySID   *string
	LinkIDs     *[]string
}

// CreateGateway adds a gateway. Its sources may be given now or set one by one with PutGatewaySource.
func (s *Store) CreateGateway(actor string, in wire.Gateway) (wire.Gateway, error) {
	g := cleanGateway(in)
	if !gatewayIDPattern.MatchString(g.ID) {
		return wire.Gateway{}, bad("a gateway id is its device id: lower-case letters, digits and hyphens, up to 64")
	}
	_, err := s.mutate(actor, "gateway", g.ID, "created", "", func(d *wire.NetworkDocument) (string, error) {
		if gatewayIndex(d, g.ID) >= 0 {
			return "", bad("gateway %s already exists", g.ID)
		}
		if err := checkGateway(d, g); err != nil {
			return "", bad("%s", err)
		}
		d.Gateways = append(d.Gateways, g)
		return fmt.Sprintf("Gateway added: %s (%d streams mapped)", g.DisplayName, mappedStreams(g)), nil
	})
	if err != nil {
		return wire.Gateway{}, err
	}
	return g, nil
}

// UpdateGateway applies a patch to a gateway's own fields.
func (s *Store) UpdateGateway(actor, id string, p GatewayPatch) (wire.Gateway, error) {
	var out wire.Gateway
	_, err := s.mutate(actor, "gateway", id, "updated", "", func(d *wire.NetworkDocument) (string, error) {
		i := gatewayIndex(d, id)
		if i < 0 {
			return "", ErrNotFound
		}
		g := d.Gateways[i]
		var changed []string
		set := func(dst *string, v *string, label string) {
			if v != nil && strings.TrimSpace(*v) != *dst {
				*dst = strings.TrimSpace(*v)
				changed = append(changed, label)
			}
		}
		set(&g.DisplayName, p.DisplayName, "name")
		set(&g.HostAssetID, p.HostAssetID, "host")
		set(&g.CanarySID, p.CanarySID, "canary")
		if p.LinkIDs != nil && strings.Join(cleanIDs(*p.LinkIDs), ",") != strings.Join(g.LinkIDs, ",") {
			g.LinkIDs = cleanIDs(*p.LinkIDs)
			if len(g.LinkIDs) == 0 {
				g.LinkIDs = nil
			}
			changed = append(changed, "links")
		}
		if err := checkGateway(d, g); err != nil {
			return "", bad("%s", err)
		}
		d.Gateways[i] = g
		out = g
		if len(changed) == 0 {
			return "No fields changed", nil
		}
		return fmt.Sprintf("Gateway %s updated: %s", g.DisplayName, strings.Join(changed, ", ")), nil
	})
	return out, err
}

// PutGatewaySource sets one source of a gateway, its kind and its whole stream mapping, adding the source when the
// gateway has none of that id. The gateway receives it through its desired state and applies it without a restart.
func (s *Store) PutGatewaySource(actor, id string, src wire.GatewaySource) (wire.Gateway, error) {
	src = cleanSource(src)
	var out wire.Gateway
	_, err := s.mutate(actor, "gateway", id, "updated", "", func(d *wire.NetworkDocument) (string, error) {
		i := gatewayIndex(d, id)
		if i < 0 {
			return "", ErrNotFound
		}
		g := d.Gateways[i]
		g.Sources = append([]wire.GatewaySource(nil), g.Sources...)
		before := 0
		j := sourceIndex(g, src.ID)
		if j < 0 {
			g.Sources = append(g.Sources, src)
		} else {
			before = len(g.Sources[j].Streams)
			g.Sources[j] = src
		}
		if err := checkGateway(d, g); err != nil {
			return "", bad("%s", err)
		}
		d.Gateways[i] = g
		out = g
		return fmt.Sprintf("Gateway %s, source %s: %d streams mapped (was %d)", g.DisplayName, src.ID, len(src.Streams), before), nil
	})
	return out, err
}

// DeleteGatewaySource removes a source from a gateway; the gateway stops mapping its streams.
func (s *Store) DeleteGatewaySource(actor, id, source string) (wire.Gateway, error) {
	var out wire.Gateway
	_, err := s.mutate(actor, "gateway", id, "updated", "", func(d *wire.NetworkDocument) (string, error) {
		i := gatewayIndex(d, id)
		if i < 0 {
			return "", ErrNotFound
		}
		g := d.Gateways[i]
		j := sourceIndex(g, source)
		if j < 0 {
			return "", ErrNotFound
		}
		g.Sources = append(append([]wire.GatewaySource(nil), g.Sources[:j]...), g.Sources[j+1:]...)
		d.Gateways[i] = g
		out = g
		return fmt.Sprintf("Gateway %s: source %s removed", g.DisplayName, source), nil
	})
	return out, err
}

// DeleteGateway removes a gateway. Its change log stays.
func (s *Store) DeleteGateway(actor, id, reason string) error {
	reason = strings.TrimSpace(reason)
	if reason == "" {
		return bad("say why the gateway is deleted")
	}
	_, err := s.mutate(actor, "gateway", id, "deleted", reason, func(d *wire.NetworkDocument) (string, error) {
		i := gatewayIndex(d, id)
		if i < 0 {
			return "", ErrNotFound
		}
		name := d.Gateways[i].DisplayName
		d.Gateways = append(d.Gateways[:i], d.Gateways[i+1:]...)
		return fmt.Sprintf("Gateway deleted: %s", name), nil
	})
	return err
}

// checkGateway applies every gateway rule: references exist, each source's streams are named once and each platform
// stream is written by one source stream only, since two writers would interleave their records.
func checkGateway(d *wire.NetworkDocument, g wire.Gateway) error {
	if strings.TrimSpace(g.DisplayName) == "" || len(g.DisplayName) > 120 {
		return fmt.Errorf("a gateway needs a name of up to 120 characters")
	}
	if g.HostAssetID != "" {
		host := findAsset(d, g.HostAssetID)
		if host == nil {
			return fmt.Errorf("host asset %q does not exist", g.HostAssetID)
		}
		if host.Kind != assetEdgeComputer {
			return fmt.Errorf("the host %s is a %s; a gateway runs on an %s", host.AssetTag, host.Kind, assetEdgeComputer)
		}
	}
	if g.CanarySID != "" {
		if _, err := mseed3.ParseSID(g.CanarySID); err != nil {
			return fmt.Errorf("canary: %v", err)
		}
	}
	seen := map[string]bool{}
	for _, id := range g.LinkIDs {
		if seen[id] {
			return fmt.Errorf("link %s is listed twice", id)
		}
		seen[id] = true
		if linkIndex(d, id) < 0 {
			return fmt.Errorf("link %s does not exist", id)
		}
	}
	sources := map[string]bool{}
	writer := map[string]string{} // sid -> source stream
	if g.CanarySID != "" {
		writer[g.CanarySID] = "the canary"
	}
	for _, src := range g.Sources {
		if !gatewayIDPattern.MatchString(src.ID) {
			return fmt.Errorf("a source id is lower-case letters, digits and hyphens, up to 64")
		}
		if sources[src.ID] {
			return fmt.Errorf("source %s is listed twice", src.ID)
		}
		sources[src.ID] = true
		if !contains(wire.GatewaySourceKinds, src.Kind) {
			return fmt.Errorf("source %s: kind is one of %s", src.ID, strings.Join(wire.GatewaySourceKinds, ", "))
		}
		if err := checkSeedLink(src); err != nil {
			return fmt.Errorf("source %s: %v", src.ID, err)
		}
		keys := map[string]bool{}
		for _, st := range src.Streams {
			key, err := streamKey(src.Kind, st)
			if err != nil {
				return fmt.Errorf("source %s: %v", src.ID, err)
			}
			if keys[key] {
				return fmt.Errorf("source %s: %s is mapped twice", src.ID, key)
			}
			keys[key] = true
			if _, err := mseed3.ParseSID(st.SID); err != nil {
				return fmt.Errorf("source %s, %s: %v", src.ID, key, err)
			}
			if prev, dup := writer[st.SID]; dup {
				return fmt.Errorf("%s is written by both %s and %s/%s", st.SID, prev, src.ID, key)
			}
			writer[st.SID] = src.ID + "/" + key
		}
	}
	return nil
}

// streamKey names a source stream by what identifies it for the kind.
func streamKey(kind string, st wire.GatewayStream) (string, error) {
	switch kind {
	case "scream":
		if !screamIDPattern.MatchString(st.SystemID) || !screamIDPattern.MatchString(st.StreamID) {
			return "", fmt.Errorf("a Scream! stream has a system ID and a stream ID of up to 8 letters and digits")
		}
		return st.SystemID + "/" + st.StreamID, nil
	case "seedlink":
		if len(st.Network) > 2 || !seedCodePattern.MatchString(st.Network) || !seedCodePattern.MatchString(st.Station) ||
			len(st.Location) > 2 || (st.Location != "" && !seedCodePattern.MatchString(st.Location)) ||
			len(st.Channel) != 3 || !seedCodePattern.MatchString(st.Channel) {
			return "", fmt.Errorf("a SeedLink stream has SEED codes: network up to 2, station up to 5, location up to 2 and channel 3 letters and digits")
		}
		return st.Network + "." + st.Station + "." + st.Location + "." + st.Channel, nil
	}
	return "", fmt.Errorf("unknown source kind %q", kind)
}

// checkSeedLink checks what a seedlink source asks its server for; other kinds have no such request.
func checkSeedLink(src wire.GatewaySource) error {
	sl := src.SeedLink
	if src.Kind != "seedlink" {
		if sl != nil {
			return fmt.Errorf("only a seedlink source has a SeedLink request")
		}
		return nil
	}
	if sl == nil || len(sl.Stations) == 0 {
		return fmt.Errorf("a seedlink source names at least one station")
	}
	seen := map[string]bool{}
	for _, st := range sl.Stations {
		if !slStationPattern.MatchString(st) {
			return fmt.Errorf("station %q is not NET_STA (network up to 2, station up to 5 letters and digits)", st)
		}
		if seen[st] {
			return fmt.Errorf("station %s is listed twice", st)
		}
		seen[st] = true
	}
	for _, sel := range sl.Select {
		if !slSelectPattern.MatchString(sel) {
			return fmt.Errorf("selector %q is not [LL]CCC[.T]", sel)
		}
	}
	if sl.Begin != "" {
		if _, err := time.Parse(time.RFC3339, sl.Begin); err != nil {
			return fmt.Errorf("begin is an RFC 3339 time")
		}
	}
	return nil
}

func cleanGateway(g wire.Gateway) wire.Gateway {
	g.ID = strings.TrimSpace(g.ID)
	g.DisplayName = strings.TrimSpace(g.DisplayName)
	g.HostAssetID = strings.TrimSpace(g.HostAssetID)
	g.CanarySID = strings.TrimSpace(g.CanarySID)
	g.LinkIDs = cleanIDs(g.LinkIDs)
	if len(g.LinkIDs) == 0 {
		g.LinkIDs = nil
	}
	srcs := make([]wire.GatewaySource, 0, len(g.Sources))
	for _, s := range g.Sources {
		srcs = append(srcs, cleanSource(s))
	}
	g.Sources = srcs
	return g
}

// cleanSource trims a source and sorts its streams, so the mapping reads the same however it was entered.
func cleanSource(s wire.GatewaySource) wire.GatewaySource {
	s.ID = strings.TrimSpace(s.ID)
	s.Kind = strings.TrimSpace(s.Kind)
	code := func(v string) string { return strings.ToUpper(strings.TrimSpace(v)) }
	streams := make([]wire.GatewayStream, 0, len(s.Streams))
	for _, st := range s.Streams {
		loc := code(st.Location)
		if loc == "--" {
			loc = ""
		}
		streams = append(streams, wire.GatewayStream{
			SystemID: code(st.SystemID), StreamID: code(st.StreamID),
			Network: code(st.Network), Station: code(st.Station), Location: loc, Channel: code(st.Channel),
			SID: strings.TrimSpace(st.SID),
		})
	}
	sortKey := func(st wire.GatewayStream) string {
		return strings.Join([]string{st.SystemID, st.StreamID, st.Network, st.Station, st.Location, st.Channel}, "\x00")
	}
	sort.Slice(streams, func(i, j int) bool { return sortKey(streams[i]) < sortKey(streams[j]) })
	s.Streams = streams
	if s.SeedLink != nil {
		sl := wire.GatewaySeedLink{Begin: strings.TrimSpace(s.SeedLink.Begin)}
		for _, st := range s.SeedLink.Stations {
			if st = code(st); st != "" {
				sl.Stations = append(sl.Stations, st)
			}
		}
		sort.Strings(sl.Stations)
		for _, sel := range s.SeedLink.Select {
			if sel = code(sel); sel != "" {
				sl.Select = append(sl.Select, sel)
			}
		}
		s.SeedLink = &sl
	}
	return s
}

func gatewayIndex(d *wire.NetworkDocument, id string) int {
	for i := range d.Gateways {
		if d.Gateways[i].ID == id {
			return i
		}
	}
	return -1
}

func sourceIndex(g wire.Gateway, id string) int {
	for i := range g.Sources {
		if g.Sources[i].ID == id {
			return i
		}
	}
	return -1
}

func mappedStreams(g wire.Gateway) int {
	n := 0
	for _, s := range g.Sources {
		n += len(s.Streams)
	}
	return n
}

// GatewayDesired builds a gateway's desired state from the network document: its sources with their mappings, its
// canary, and a probe for each of its links that has a probe address. ok is false for a gateway the document
// does not have.
func GatewayDesired(d *wire.NetworkDocument, id string) (wire.GatewayDesiredState, bool) {
	i := gatewayIndex(d, id)
	if i < 0 {
		return wire.GatewayDesiredState{}, false
	}
	g := d.Gateways[i]
	ds := wire.GatewayDesiredState{GatewayID: g.ID, CanarySID: g.CanarySID, Sources: g.Sources}
	if ds.Sources == nil {
		ds.Sources = []wire.GatewaySource{}
	}
	for _, lid := range g.LinkIDs {
		if j := linkIndex(d, lid); j >= 0 && d.Links[j].Probe != nil && d.Links[j].Probe.Target != "" {
			p := d.Links[j].Probe
			ds.Probes = append(ds.Probes, wire.GatewayProbe{LinkID: lid, Target: p.Target, SNMP: p.SNMP, OIDs: p.OIDs})
		}
	}
	body, _ := json.Marshal(ds)
	sum := sha256.Sum256(body)
	ds.Version = hex.EncodeToString(sum[:8])
	return ds, true
}
