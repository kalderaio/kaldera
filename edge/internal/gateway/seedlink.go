package gateway

import (
	"context"
	"errors"
	"log/slog"
	"reflect"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/edge/internal/seedlink"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

// seedlinkSource reads a SeedLink 3.1 server: one connection for all the stations the desired state names. Each
// station resumes after the last sequence number whose record is durable. A station's numbers count all its
// packets, so without selectors a jump is data the server no longer holds, counted as lost. With selectors the
// packets not selected leave jumps too; then a gap is counted when a stream's data does not continue in time
// across a reconnect. Its fields are guarded by g.mu.
type seedlinkSource struct {
	g       *Gateway
	src     Source
	seqs    map[string]uint32 // NET_STA -> last sequence number stored; g.st.SeedLink[id]
	req     *wire.GatewaySeedLink
	changed chan struct{}
	server  string
	refused map[string]bool
	lastPkt map[string]time.Time
	ends    map[string]time.Time // stream -> end of its last record
	resumed map[string]bool      // streams not yet seen since the last connect
	h       srcHealth
}

func newSeedLinkSource(g *Gateway, src Source) *seedlinkSource {
	seqs := g.st.SeedLink[src.ID]
	if seqs == nil {
		seqs = map[string]uint32{}
		g.st.SeedLink[src.ID] = seqs
	}
	return &seedlinkSource{g: g, src: src, seqs: seqs, changed: make(chan struct{}, 1), refused: map[string]bool{}, lastPkt: map[string]time.Time{},
		ends: map[string]time.Time{}, resumed: map[string]bool{}}
}

func (s *seedlinkSource) conf() Source       { return s.src }
func (s *seedlinkSource) health() *srcHealth { return &s.h }

// configure takes the source's request; a changed request reconnects with it.
func (s *seedlinkSource) configure(ds wire.GatewaySource) {
	s.g.mu.Lock()
	same := reflect.DeepEqual(s.req, ds.SeedLink)
	if !same {
		r := *ds.SeedLink
		s.req = &r
	}
	s.g.mu.Unlock()
	if !same {
		select {
		case s.changed <- struct{}{}:
		default:
		}
	}
}

func (s *seedlinkSource) fill(st *SourceStatus) {
	st.Server = s.server
	if s.req == nil {
		return
	}
	for _, key := range s.req.Stations {
		ss := StationStatus{Station: key, Refused: s.refused[key]}
		if q, ok := s.seqs[key]; ok {
			v := int64(q)
			ss.Seq = &v
		}
		if t, ok := s.lastPkt[key]; ok {
			ss.LastPacket = &t
		}
		st.Stations = append(st.Stations, ss)
	}
}

// request builds the stations to ask for: each resumes after its last stored sequence number, or starts at the
// request's begin time the first time it is read.
func (s *seedlinkSource) request() []seedlink.Station {
	s.g.mu.Lock()
	defer s.g.mu.Unlock()
	if s.req == nil {
		return nil
	}
	var begin time.Time
	if s.req.Begin != "" {
		begin, _ = time.Parse(time.RFC3339, s.req.Begin)
	}
	out := make([]seedlink.Station, 0, len(s.req.Stations))
	for _, key := range s.req.Stations {
		n, sta, _ := strings.Cut(key, "_")
		st := seedlink.Station{Network: n, Station: sta, Select: s.req.Select, Next: -1, Begin: begin}
		if q, ok := s.seqs[key]; ok {
			st.Next = int64((q + 1) % seedlink.SeqModulus)
		}
		out = append(out, st)
	}
	return out
}

func (s *seedlinkSource) run(ctx context.Context) error {
	g := s.g
	bo := newBackoff(500*time.Millisecond, 30*time.Second)
	wait := func(d time.Duration) bool {
		t := time.NewTimer(d)
		defer t.Stop()
		select {
		case <-ctx.Done():
			return false
		case <-s.changed:
			bo.reset()
			return true
		case <-t.C:
			return true
		}
	}
	for ctx.Err() == nil {
		stations := s.request()
		if len(stations) == 0 {
			g.setConnected(s, false, "NotConfigured", "the registry names no station for this source yet")
			if !wait(time.Hour) {
				break
			}
			continue
		}
		conn, err := seedlink.Dial(ctx, s.src.Addr, stations, seedlink.Options{Timeout: g.cfg.SeedLinkTimeout})
		if err != nil {
			if ctx.Err() != nil {
				break
			}
			reason := "ConnectFailed"
			if errors.Is(err, seedlink.ErrRefused) {
				reason = "Refused"
			}
			g.setConnected(s, false, reason, err.Error())
			if !wait(bo.next()) {
				break
			}
			continue
		}
		g.mu.Lock()
		s.server = conn.Server
		s.refused = map[string]bool{}
		for _, k := range conn.Refused {
			s.refused[k] = true
		}
		for k := range s.ends {
			s.resumed[k] = true
		}
		g.mu.Unlock()
		if len(conn.Refused) > 0 {
			slog.Warn("gateway: the SeedLink server does not have these stations", "source", s.src.ID, "stations", conn.Refused)
		}
		g.setConnected(s, true, "", "")

		connCtx, cancel := context.WithCancel(ctx)
		stop := context.AfterFunc(connCtx, func() { conn.Close() })
		reconfigured := make(chan struct{})
		go func() {
			select {
			case <-s.changed:
				close(reconfigured)
				cancel()
			case <-connCtx.Done():
			}
		}()
		var ferr error
		for {
			p, err := conn.Next()
			if err != nil {
				select {
				case <-reconfigured:
					slog.Info("gateway: SeedLink request changed; reconnecting", "source", s.src.ID)
				default:
					if ctx.Err() == nil {
						g.setConnected(s, false, "ConnectionLost", err.Error())
						g.count(func(c *Counters) { c.Reconnects++ })
					}
				}
				break
			}
			bo.reset()
			if ferr = s.handle(p); ferr != nil {
				break
			}
		}
		stop()
		cancel()
		conn.Close()
		if ferr != nil {
			return ferr
		}
		select {
		case <-reconfigured:
			continue
		default:
		}
		if !wait(bo.next()) {
			break
		}
	}
	return ctx.Err()
}

// handle stores one packet's record (or keeps it while its stream is unmapped), then advances the station's
// sequence number. Only a storage failure is returned.
func (s *seedlinkSource) handle(p seedlink.Packet) error {
	g := s.g
	h, err := mseed3.ParseV2Header(p.Record)
	if err != nil {
		g.count(func(c *Counters) { c.DecodeErrors++ })
		slog.Warn("gateway: SeedLink record refused", "source", s.src.ID, "seq", p.Seq, "err", err)
		g.quarantine("mseed2", p.Record)
		return nil
	}
	key := h.Network + "_" + h.Station
	g.mu.Lock()
	last, has := s.seqs[key]
	g.mu.Unlock()
	if has && seedlink.SeqAfter(last, p.Seq) == 0 {
		g.count(func(c *Counters) { c.DuplicateLive++ })
		return nil
	}
	if err := s.store(h, p.Record); err != nil {
		return err
	}
	g.count(func(c *Counters) { c.PacketsLive++ })

	now := time.Now().UTC()
	stream := seedKey(h.Network, h.Station, h.Location, h.Channel)
	g.mu.Lock()
	defer g.mu.Unlock()
	selecting := s.req != nil && len(s.req.Select) > 0
	if d := seedlink.SeqAfter(last, p.Seq); has && d >= seedlink.SeqModulus/2 {
		g.counters.SequenceResets++
		slog.Warn("gateway: SeedLink sequence went back; the server restarted", "source", s.src.ID, "station", key, "from", last, "to", p.Seq)
	} else if has && d > 1 && !selecting {
		s.lostPackets(key, int64(d-1), last, p.Seq)
	}
	if end, ok := s.ends[stream]; ok && selecting && s.resumed[stream] && h.SampleRate > 0 &&
		h.Start.Sub(end) > time.Duration(1.5/h.SampleRate*float64(time.Second)) {
		s.lostPackets(key, 0, last, p.Seq)
	}
	delete(s.resumed, stream)
	if h.SampleRate > 0 {
		s.ends[stream] = h.Start.Add(mseed3.SampleOffset(h.NumSamples, h.SampleRate))
	}
	s.seqs[key] = p.Seq
	s.lastPkt[key] = now
	return nil
}

// lostPackets counts a gap of n packets (0 when unknown) the server no longer held; g.mu is held.
func (s *seedlinkSource) lostPackets(key string, n int64, last, next uint32) {
	g := s.g
	g.counters.GapsDetected++
	g.counters.BlocksLost += n
	s.h.gaps++
	s.h.lost += n
	slog.Warn("gateway: SeedLink data lost, the server no longer holds it", "source", s.src.ID, "station", key,
		"packets", n, "after", last, "next", next)
}

func (s *seedlinkSource) store(h mseed3.V2Header, raw []byte) error {
	g := s.g
	var end time.Time
	if h.SampleRate > 0 {
		end = h.Start.Add(mseed3.SampleOffset(h.NumSamples, h.SampleRate))
	}
	g.seen(s, end)
	if h.NumSamples == 0 {
		g.count(func(c *Counters) { c.OtherBlocks++ })
		return nil
	}
	stream := seedKey(h.Network, h.Station, h.Location, h.Channel)
	sid, mapped := g.lookup(s.src.ID, stream)
	if !mapped {
		kind := "data"
		if h.Encoding == mseed3.EncodingText {
			kind = "log"
		}
		g.discover(s.src.ID, stream, Discovered{Network: h.Network, Station: h.Station, Location: h.Location, Channel: h.Channel,
			Kind: kind, SampleRate: h.SampleRate}, h.Start)
		return g.keep(s.src.ID, raw)
	}
	_, rec, ok := s.recordOf(raw)
	if !ok {
		g.count(func(c *Counters) { c.DecodeErrors++ })
		g.quarantine("mseed2", raw)
		return nil
	}
	rec.SID = sid
	return g.store(rec, len(rec.Samples))
}

func (s *seedlinkSource) recordOf(raw []byte) (string, *mseed3.Record, bool) {
	rec, _, err := mseed3.DecodeV2(raw)
	if err != nil {
		slog.Warn("gateway: SeedLink record not decoded", "source", s.src.ID, "err", err)
		return "", nil, false
	}
	h, _ := mseed3.ParseV2Header(raw)
	if rec.Encoding != mseed3.EncodingText {
		rec.Encoding = 0
	}
	return seedKey(h.Network, h.Station, h.Location, h.Channel), rec, true
}
