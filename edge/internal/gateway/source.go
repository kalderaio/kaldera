package gateway

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

// Source kinds the gateway reads.
const (
	KindScream   = "scream"
	KindSeedLink = "seedlink"
)

// source is one data server the gateway reads. Every kind delivers through the same path: g.deliver maps a stream,
// stores its record durably or keeps the raw data of an unmapped stream, and the source advances its own state
// (sequence numbers) only after that.
type source interface {
	conf() Source
	health() *srcHealth
	// run acquires until ctx ends; it returns only a storage failure.
	run(ctx context.Context) error
	// recordOf decodes raw data kept while its stream was unmapped. The record has no SID yet.
	recordOf(raw []byte) (stream string, rec *mseed3.Record, ok bool)
	// configure takes the kind's part of the desired source; it was checked by checkDesired.
	configure(ds wire.GatewaySource)
	// fill adds the kind's own fields to the status; g.mu is held.
	fill(st *SourceStatus)
}

// SourceStatus is one source as the gateway runs it.
type SourceStatus struct {
	ID         string     `json:"id"`
	Kind       string     `json:"kind"`
	Addr       string     `json:"addr"`
	Mapped     int        `json:"mapped_streams"`
	Connected  bool       `json:"connected"`
	Since      time.Time  `json:"since"`
	Message    string     `json:"message,omitempty"`
	LastPacket *time.Time `json:"last_packet,omitempty"`
	// LagSec is how long after the end of its data the last packet arrived.
	LagSec  float64 `json:"lag_seconds"`
	Packets int64   `json:"packets"`
	// Gaps counts breaks in the server's sequence numbers; Lost the packets in them the server no longer held.
	Gaps int64 `json:"gaps"`
	Lost int64 `json:"lost"`

	Name            string `json:"name,omitempty"` // Scream!: the server's name
	LastSeq         *int64 `json:"last_seq,omitempty"`
	PendingRecovery int    `json:"pending_recovery,omitempty"`

	Server   string          `json:"server,omitempty"` // SeedLink: the server's greeting
	Stations []StationStatus `json:"stations,omitempty"`
}

// StationStatus is one station of a SeedLink source.
type StationStatus struct {
	Station    string     `json:"station"`
	Seq        *int64     `json:"seq,omitempty"`
	LastPacket *time.Time `json:"last_packet,omitempty"`
	Refused    bool       `json:"refused,omitempty"`
}

// srcHealth is what every source reports; guarded by g.mu.
type srcHealth struct {
	connected  bool
	since      time.Time
	reason     string
	message    string
	lastPacket time.Time
	lagSec     float64
	packets    int64
	gaps       int64
	lost       int64
}

// condType is the condition that sums up the connections of every source of a kind.
func condType(kind string) string {
	switch kind {
	case KindSeedLink:
		return "SeedLinkConnected"
	}
	return "ScreamConnected"
}

// checkSources checks the file's sources: each has an id unique in the file, a known kind and an address.
func checkSources(sources []Source) error {
	if len(sources) == 0 {
		return errors.New("gateway: the file names no source")
	}
	seen := map[string]bool{}
	for _, s := range sources {
		if s.ID == "" || s.Addr == "" || seen[s.ID] || len(s.ID) > 255 {
			return fmt.Errorf("gateway: every source needs a unique id and an address")
		}
		seen[s.ID] = true
		switch s.Kind {
		case KindScream, KindSeedLink:
		default:
			return fmt.Errorf("gateway: source %s: unknown kind %q", s.ID, s.Kind)
		}
	}
	return nil
}

func (g *Gateway) newSource(s Source) source {
	if s.Kind == KindSeedLink {
		return newSeedLinkSource(g, s)
	}
	return newScreamSource(g, s)
}

// streamKey names a mapped stream by what identifies it for the kind, as the source finds it in its data.
func streamKey(kind string, m wire.GatewayStream) string {
	if kind == KindSeedLink {
		loc := strings.ToUpper(m.Location)
		if loc == "--" {
			loc = ""
		}
		return seedKey(strings.ToUpper(m.Network), strings.ToUpper(m.Station), loc, strings.ToUpper(m.Channel))
	}
	return strings.ToUpper(m.SystemID) + "/" + strings.ToUpper(m.StreamID)
}

func seedKey(n, s, l, c string) string { return n + "." + s + "." + l + "." + c }

// checkDesired checks the kind's own part of a desired source.
func checkDesired(src wire.GatewaySource) error {
	if src.Kind != KindSeedLink {
		return nil
	}
	if src.SeedLink == nil || len(src.SeedLink.Stations) == 0 {
		return errors.New("a seedlink source names at least one station")
	}
	for _, st := range src.SeedLink.Stations {
		n, s, ok := strings.Cut(st, "_")
		if !ok || n == "" || s == "" || strings.ContainsAny(st, "?* ") {
			return fmt.Errorf("station %q is not NET_STA", st)
		}
	}
	if b := src.SeedLink.Begin; b != "" {
		if _, err := time.Parse(time.RFC3339, b); err != nil {
			return fmt.Errorf("begin: %w", err)
		}
	}
	return nil
}

// setConnected records a source's connection and updates its kind's condition, which names the first source of the
// kind that is down.
func (g *Gateway) setConnected(s source, ok bool, reason, msg string) {
	kind := s.conf().Kind
	g.mu.Lock()
	h := s.health()
	if h.connected != ok || h.since.IsZero() {
		h.since = time.Now().UTC()
	}
	h.connected, h.reason, h.message = ok, reason, msg
	var down source
	for _, o := range g.sources {
		if o.conf().Kind == kind && !o.health().connected {
			down = o
			break
		}
	}
	var dh srcHealth
	if down != nil {
		dh = *down.health()
	}
	g.mu.Unlock()
	if down == nil {
		g.setCond(condType(kind), true, "", "", "", "")
		return
	}
	g.setCond(condType(kind), false, dh.reason, "acquisitionServers/"+down.conf().Addr, "acquisition", dh.message)
}

// seen records a packet from a source whose data ends at end.
func (g *Gateway) seen(s source, end time.Time) {
	now := time.Now().UTC()
	g.mu.Lock()
	h := s.health()
	h.packets++
	h.lastPacket = now
	if !end.IsZero() {
		h.lagSec = now.Sub(end).Seconds()
	}
	g.mu.Unlock()
}

// unmappedEntry prefixes raw data with its source id, so a replay knows which source decodes it.
func unmappedEntry(src string, raw []byte) []byte {
	b := make([]byte, 0, 1+len(src)+len(raw))
	b = append(b, byte(len(src)))
	b = append(b, src...)
	return append(b, raw...)
}

func splitUnmapped(b []byte) (string, []byte, bool) {
	if len(b) < 1 || len(b) < 1+int(b[0]) {
		return "", nil, false
	}
	n := int(b[0])
	return string(b[1 : 1+n]), b[1+n:], true
}
