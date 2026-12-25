package gateway

import (
	"context"
	"errors"
	"log/slog"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/edge/internal/scream"
	"github.com/openkaldera/kaldera/shared/gcf"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

// screamState is a Scream! source's part of the state file.
type screamState struct {
	HasLast  bool     `json:"has_last"`
	LastLive uint16   `json:"last_live_seq"`
	Pending  []uint16 `json:"pending"`
	// Initial is set on the first live packet after a start with no state: blocks before InitialSeq that
	// Scream! still holds are queued for recovery once its oldest sequence number is known.
	Initial    bool   `json:"initial_backfill"`
	InitialSeq uint16 `json:"initial_seq"`
}

// screamSource reads a Scream! server: live blocks on one connection (0xf9), blocks missed between them
// recovered on a control connection (0xff). Its fields are guarded by g.mu.
type screamSource struct {
	g          *Gateway
	src        Source
	st         *screamState
	pendingSet map[uint16]bool
	lost       lostRun
	name       string
	h          srcHealth
}

func newScreamSource(g *Gateway, src Source) *screamSource {
	st := g.st.Scream[src.ID]
	if st == nil {
		st = &screamState{}
		g.st.Scream[src.ID] = st
	}
	s := &screamSource{g: g, src: src, st: st, pendingSet: map[uint16]bool{}}
	for _, q := range st.Pending {
		s.pendingSet[q] = true
	}
	return s
}

func (s *screamSource) conf() Source                 { return s.src }
func (s *screamSource) health() *srcHealth           { return &s.h }
func (s *screamSource) configure(wire.GatewaySource) {}
func (s *screamSource) recordOf(raw []byte) (string, *mseed3.Record, bool) {
	b, err := gcf.Decode(raw)
	if err != nil || b.Kind != gcf.KindData {
		return "", nil, false
	}
	return b.SystemID + "/" + b.StreamID, &mseed3.Record{Start: b.Start, SampleRate: b.SampleRate, Samples: b.Samples}, true
}

func (s *screamSource) fill(st *SourceStatus) {
	st.Name = s.name
	st.PendingRecovery = len(s.st.Pending)
	if s.st.HasLast {
		v := int64(s.st.LastLive)
		st.LastSeq = &v
	}
}

// lostRun gathers consecutive lost blocks into one warning; an outage can lose tens of thousands.
type lostRun struct {
	first, last uint16
	n           int
	since       time.Time
}

const lostReportEvery = 30 * time.Second

// flushLost logs the current run of lost blocks, if any; g.mu is held.
func (s *screamSource) flushLost() {
	r := s.lost
	if r.n == 0 {
		return
	}
	s.lost = lostRun{}
	if r.n == 1 {
		slog.Warn("gateway: block lost, Scream! no longer holds it", "source", s.src.ID, "seq", r.first)
		return
	}
	slog.Warn("gateway: blocks lost, Scream! no longer holds them", "source", s.src.ID, "blocks", r.n, "from", r.first, "to", r.last)
}

func (s *screamSource) run(ctx context.Context) error {
	errc := make(chan error, 2)
	for _, f := range []func(context.Context) error{s.liveLoop, s.recoveryLoop} {
		go func() { errc <- f(ctx) }()
	}
	err := <-errc
	if err2 := <-errc; err == nil || errors.Is(err, context.Canceled) {
		err = err2
	}
	return err
}

func (s *screamSource) liveLoop(ctx context.Context) error {
	g := s.g
	bo := newBackoff(500*time.Millisecond, 15*time.Second)
	for ctx.Err() == nil {
		live, err := scream.DialLive(ctx, s.src.Addr, g.cfg.IdleTimeout)
		if err != nil {
			g.setConnected(s, false, "ConnectFailed", err.Error())
			if !sleep(ctx, bo.next()) {
				return ctx.Err()
			}
			continue
		}
		g.setConnected(s, true, "", "")
		stop := context.AfterFunc(ctx, func() { live.Close() })
		for {
			p, err := live.Next()
			if err != nil {
				if ctx.Err() == nil {
					g.setConnected(s, false, "ConnectionLost", err.Error())
					g.count(func(c *Counters) { c.Reconnects++ })
				}
				break
			}
			bo.reset()
			if err := s.onLive(p); err != nil {
				stop()
				live.Close()
				return err
			}
		}
		stop()
		live.Close()
		if !sleep(ctx, bo.next()) {
			return ctx.Err()
		}
	}
	return ctx.Err()
}

func (s *screamSource) onLive(p scream.Packet) error {
	if p.Name != "" {
		s.g.mu.Lock()
		s.name = p.Name
		s.g.mu.Unlock()
	}
	if err := s.handleBlock(p.Block); err != nil {
		return err
	}
	s.g.count(func(c *Counters) { c.PacketsLive++ })
	if p.HasSeq {
		s.trackSeq(p.Seq)
	}
	return nil
}

// trackSeq records a live sequence number and queues any gap for recovery. Called after the block is durable.
func (s *screamSource) trackSeq(q uint16) {
	g := s.g
	g.mu.Lock()
	defer g.mu.Unlock()
	if !s.st.HasLast {
		s.st.HasLast, s.st.LastLive = true, q
		if !g.cfg.NoInitialBackfill {
			s.st.Initial, s.st.InitialSeq = true, q
		}
		return
	}
	d := scream.SeqAfter(s.st.LastLive, q)
	switch {
	case d == 0:
		g.counters.DuplicateLive++
		return
	case d < 32768:
		if d > 1 {
			missing := d - 1
			from := s.st.LastLive + 1
			if missing > g.cfg.MaxBackfill {
				g.counters.BlocksLost += int64(missing - g.cfg.MaxBackfill)
				s.h.lost += int64(missing - g.cfg.MaxBackfill)
				from = q - uint16(g.cfg.MaxBackfill)
				missing = g.cfg.MaxBackfill
			}
			g.counters.GapsDetected++
			s.h.gaps++
			for k := 0; k < missing; k++ {
				seq := from + uint16(k)
				if !s.pendingSet[seq] {
					s.pendingSet[seq] = true
					s.st.Pending = append(s.st.Pending, seq)
				}
			}
		}
		s.st.LastLive = q
	default:
		// The sequence went backwards by a large step: Scream! restarted and began numbering again.
		g.counters.SequenceResets++
		s.st.LastLive = q
		slog.Warn("gateway: Scream! sequence reset", "source", s.src.ID, "seq", q)
	}
}

func (s *screamSource) recoveryLoop(ctx context.Context) error {
	g := s.g
	ctl := scream.NewControl(s.src.Addr, 3*time.Second)
	defer ctl.Close()
	defer func() {
		g.mu.Lock()
		s.flushLost()
		g.mu.Unlock()
	}()
	attempts := map[uint16]int{}
	bo := newBackoff(200*time.Millisecond, 10*time.Second)
	for ctx.Err() == nil {
		g.mu.Lock()
		initial, initialSeq := s.st.Initial, s.st.InitialSeq
		g.mu.Unlock()
		if initial {
			oldest, err := ctl.Oldest(ctx)
			if err != nil {
				if !sleep(ctx, bo.next()) {
					return ctx.Err()
				}
				continue
			}
			s.queueInitial(oldest, initialSeq)
			continue
		}
		g.mu.Lock()
		if len(s.st.Pending) == 0 {
			g.mu.Unlock()
			if !sleep(ctx, 100*time.Millisecond) {
				return ctx.Err()
			}
			continue
		}
		seq := s.st.Pending[0]
		g.mu.Unlock()

		p, err := ctl.Resend(ctx, seq)
		switch {
		case err == nil:
			if err := s.handleBlock(p.Block); err != nil {
				return err
			}
			g.count(func(c *Counters) { c.PacketsRecovered++ })
			s.donePending(seq, false)
			delete(attempts, seq)
			bo.reset()
		case errors.Is(err, scream.ErrNotAvailable):
			s.donePending(seq, true)
			delete(attempts, seq)
		case errors.Is(err, scream.ErrTimeout):
			attempts[seq]++
			if attempts[seq] >= g.cfg.ResendAttempts {
				s.donePending(seq, true)
				delete(attempts, seq)
			}
		default:
			if ctx.Err() != nil {
				return ctx.Err()
			}
			slog.Warn("gateway: recovery connection", "source", s.src.ID, "err", err)
			if !sleep(ctx, bo.next()) {
				return ctx.Err()
			}
		}
	}
	return ctx.Err()
}

// queueInitial queues the blocks Scream! holds from oldest up to (not including) first, bounded by MaxBackfill.
func (s *screamSource) queueInitial(oldest, first uint16) {
	g := s.g
	g.mu.Lock()
	defer g.mu.Unlock()
	s.st.Initial = false
	n := scream.SeqAfter(oldest, first)
	if n <= 0 || n >= 32768 {
		return
	}
	if n > g.cfg.MaxBackfill {
		n = g.cfg.MaxBackfill
	}
	for k := n; k > 0; k-- {
		seq := first - uint16(k)
		if !s.pendingSet[seq] {
			s.pendingSet[seq] = true
			s.st.Pending = append(s.st.Pending, seq)
		}
	}
	slog.Info("gateway: collecting blocks Scream! held before the first connection", "source", s.src.ID, "blocks", n, "from", first-uint16(n))
}

func (s *screamSource) donePending(seq uint16, lost bool) {
	g := s.g
	g.mu.Lock()
	defer g.mu.Unlock()
	if len(s.st.Pending) > 0 && s.st.Pending[0] == seq {
		s.st.Pending = s.st.Pending[1:]
	}
	delete(s.pendingSet, seq)
	if !lost {
		s.flushLost()
		return
	}
	g.counters.BlocksLost++
	s.h.lost++
	if s.lost.n > 0 && (seq != s.lost.last+1 || time.Since(s.lost.since) >= lostReportEvery) {
		s.flushLost()
	}
	if s.lost.n == 0 {
		s.lost = lostRun{first: seq, since: time.Now()}
	}
	s.lost.last = seq
	s.lost.n++
	if len(s.st.Pending) == 0 {
		s.flushLost()
	}
}

// handleBlock decodes one GCF block and stores what it carries. Only a storage failure is returned.
func (s *screamSource) handleBlock(block []byte) error {
	g := s.g
	b, err := gcf.Decode(block)
	if err != nil {
		g.count(func(c *Counters) { c.DecodeErrors++ })
		slog.Warn("gateway: GCF block refused", "source", s.src.ID, "err", err)
		g.quarantine("gcf", block)
		return nil
	}
	stream := b.SystemID + "/" + b.StreamID
	sid, mapped := g.lookup(s.src.ID, stream)
	disc := Discovered{SystemID: b.SystemID, StreamID: b.StreamID, Kind: b.Kind.String(), SampleRate: b.SampleRate}
	switch b.Kind {
	case gcf.KindData:
	case gcf.KindStatus, gcf.KindUnifiedStatus:
		text := strings.TrimRight(string(b.Text), "\x00 ")
		g.mu.Lock()
		g.counters.StatusBlocks++
		g.statusText[b.SystemID] = text
		g.mu.Unlock()
		if !mapped {
			g.discover(s.src.ID, stream, disc, b.Start)
			return nil
		}
		if text == "" {
			return nil
		}
		rec := &mseed3.Record{SID: sid, Start: b.Start, Encoding: mseed3.EncodingText, Text: []byte(text)}
		return g.store(rec, 0)
	default:
		g.count(func(c *Counters) { c.OtherBlocks++ })
		return nil
	}
	end := b.Start.Add(mseed3.SampleOffset(len(b.Samples), b.SampleRate))
	g.seen(s, end)
	if !mapped {
		g.discover(s.src.ID, stream, disc, b.Start)
		return g.keep(s.src.ID, block)
	}
	return g.store(&mseed3.Record{SID: sid, Start: b.Start, SampleRate: b.SampleRate, Samples: b.Samples}, len(b.Samples))
}
