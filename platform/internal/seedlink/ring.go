// Package seedlink serves realtime waveforms over SeedLink 3.1.
//
// The ring holds the most recent packets in arrival order, each with a 24-bit sequence number. Clients read it by
// sequence, so a client that reconnects with its last sequence number resumes without gaps for as long as the ring
// still holds that sequence. Each packet is one 512-byte miniSEED 2.4 record, which is what SeedLink 3 carries.
package seedlink

import (
	"strings"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/shared/mseed3"
)

// SeqModulus is the SeedLink sequence space (six hex digits).
const SeqModulus = 1 << 24

type Packet struct {
	Seq      uint32 // SeedLink 3 sequence: Abs modulo SeqModulus
	Abs      uint64 // SeedLink 4 sequence: the absolute position, never reused
	SID      string
	V3       []byte // the stored miniSEED 3 record, on the first packet of each record only (SeedLink 4 payload)
	Net, Sta string
	Loc, Cha string
	Start    time.Time
	End      time.Time
	Record   []byte // 512-byte miniSEED 2.4
}

// Ring is a bounded, concurrency-safe packet buffer with waiting readers.
type Ring struct {
	mu      sync.Mutex
	cond    *sync.Cond
	buf     []Packet
	first   uint64 // absolute index of buf[0]
	next    uint64 // absolute index of the next packet
	max     int
	closed  bool
	lastEnd map[string]time.Time // per stream: the end of the newest record accepted
}

func NewRing(max int) *Ring {
	r := &Ring{max: max, lastEnd: map[string]time.Time{}}
	r.cond = sync.NewCond(&r.mu)
	return r
}

// AddRecord converts a miniSEED 3 record into SeedLink packets and appends them. Records are accepted per stream
// strictly forward in time: a record that starts at or before the end of the last accepted one is a duplicate
// (the second gateway, a retry) or late backfill, and is dropped. Backfill reaches clients through the archive.
// It returns how many packets were added.
func (r *Ring) AddRecord(raw []byte) (int, error) {
	rec, _, err := mseed3.Decode(raw)
	if err != nil {
		return 0, err
	}
	if rec.Encoding == mseed3.EncodingText {
		return 0, nil // log streams are not served in realtime
	}
	n, err := mseed3.ParseSID(rec.SID)
	if err != nil {
		return 0, err
	}
	r.mu.Lock()
	if last, ok := r.lastEnd[rec.SID]; ok && !rec.Start.After(last) {
		r.mu.Unlock()
		return 0, nil
	}
	seq := uint32(r.next % SeqModulus)
	r.mu.Unlock()

	v2, _, err := mseed3.EncodeV2(rec, mseed3.V2RecordLength, int(seq%999999)+1)
	if err != nil {
		return 0, err
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if last, ok := r.lastEnd[rec.SID]; ok && !rec.Start.After(last) {
		return 0, nil // a concurrent add of the same record won
	}
	r.lastEnd[rec.SID] = rec.End()
	for i, b := range v2 {
		start := rec.Start
		if i > 0 {
			start = recordStart(b)
		}
		p := Packet{Seq: uint32(r.next % SeqModulus), Abs: r.next, SID: rec.SID, Net: n.Network, Sta: n.Station,
			Loc: n.Location, Cha: n.Channel, Start: start, End: rec.End(), Record: b}
		if i == 0 {
			p.V3 = raw
		}
		r.buf = append(r.buf, p)
		r.next++
	}
	if over := len(r.buf) - r.max; over > 0 {
		r.buf = append([]Packet(nil), r.buf[over:]...)
		r.first += uint64(over)
	}
	r.cond.Broadcast()
	return len(v2), nil
}

// recordStart reads the BTIME of a 2.4 record EncodeV2 wrote.
func recordStart(b []byte) time.Time {
	y := int(b[20])<<8 | int(b[21])
	doy := int(b[22])<<8 | int(b[23])
	frac := int(b[28])<<8 | int(b[29])
	return time.Date(y, 1, 1, int(b[24]), int(b[25]), int(b[26]), frac*100000, time.UTC).AddDate(0, 0, doy-1)
}

// Close wakes every waiting reader; Next then returns false.
func (r *Ring) Close() {
	r.mu.Lock()
	r.closed = true
	r.cond.Broadcast()
	r.mu.Unlock()
}

// Start returns the absolute index a reader begins at: just after sequence seq if the ring still holds it,
// otherwise the oldest packet when oldest is true, else the next new packet.
func (r *Ring) Start(seq int64, oldest bool) uint64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	if seq >= 0 {
		for i := len(r.buf) - 1; i >= 0; i-- {
			if int64(r.buf[i].Seq) == seq {
				return r.first + uint64(i) + 1
			}
		}
	}
	if oldest {
		return r.first
	}
	return r.next
}

// StartAt returns the absolute index of sequence abs (SeedLink 4: DATA starts at that packet), or the oldest
// packet if abs was purged, or the next new packet if abs is in the future.
func (r *Ring) StartAt(abs uint64) uint64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	switch {
	case abs < r.first:
		return r.first
	case abs > r.next:
		return r.next
	}
	return abs
}

// Bounds returns the oldest held and the next absolute index.
func (r *Ring) Bounds() (uint64, uint64) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.first, r.next
}

// Snapshot returns a copy of the packets currently held, for INFO.
func (r *Ring) Snapshot() []Packet {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]Packet(nil), r.buf...)
}

// Next blocks until the packet at absolute index pos exists, or until done is closed. If the reader fell
// behind the ring it skips to the oldest packet and reports how many were lost.
func (r *Ring) Next(pos uint64, done <-chan struct{}) (Packet, uint64, uint64, bool) {
	stop := make(chan struct{})
	defer close(stop)
	go func() {
		select {
		case <-done:
			r.mu.Lock()
			r.cond.Broadcast()
			r.mu.Unlock()
		case <-stop:
		}
	}()
	r.mu.Lock()
	defer r.mu.Unlock()
	for {
		select {
		case <-done:
			return Packet{}, pos, 0, false
		default:
		}
		if r.closed {
			return Packet{}, pos, 0, false
		}
		var lost uint64
		if pos < r.first {
			lost = r.first - pos
			pos = r.first
		}
		if pos < r.next {
			return r.buf[pos-r.first], pos + 1, lost, true
		}
		r.cond.Wait()
	}
}

// Caught reports whether pos is at the newest packet (used by FETCH).
func (r *Ring) Caught(pos uint64) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return pos >= r.next
}

// Stations lists the network and station codes present in the ring.
func (r *Ring) Stations() [][2]string {
	r.mu.Lock()
	defer r.mu.Unlock()
	seen := map[[2]string]bool{}
	var out [][2]string
	for _, p := range r.buf {
		k := [2]string{p.Net, p.Sta}
		if !seen[k] {
			seen[k] = true
			out = append(out, k)
		}
	}
	return out
}

// Selector is a SeedLink SELECT pattern, [LL]CCC[.T], with ? wildcards. "-" in the location stands for a space
// (an empty location code).
type Selector struct {
	loc, cha string
	hasLoc   bool
	negate   bool
}

// ParseSelector parses one SELECT argument.
func ParseSelector(s string) (Selector, bool) {
	sel := Selector{}
	if strings.HasPrefix(s, "!") {
		sel.negate = true
		s = s[1:]
	}
	if i := strings.IndexByte(s, '.'); i >= 0 {
		if t := s[i+1:]; t != "D" && t != "?" {
			return sel, false // only data records are served
		}
		s = s[:i]
	}
	switch len(s) {
	case 3:
		sel.cha = s
	case 5:
		sel.loc, sel.cha, sel.hasLoc = strings.ReplaceAll(s[:2], "-", " "), s[2:], true
	default:
		return sel, false
	}
	return sel, true
}

func wild(pat, s string) bool {
	if len(pat) != len(s) {
		return false
	}
	for i := 0; i < len(pat); i++ {
		if pat[i] != '?' && pat[i] != s[i] {
			return false
		}
	}
	return true
}

// Match reports whether a packet's location and channel match the selector.
func (s Selector) Match(loc, cha string) bool {
	ok := wild(s.cha, cha)
	if ok && s.hasLoc {
		l := loc
		if len(l) < 2 {
			l = (l + "  ")[:2]
		}
		ok = wild(s.loc, l)
	}
	return ok != s.negate
}

// NextWait is Next with a limit: it returns got=false after wait with no new packet, so a caller can send a
// heartbeat. open is false when done closed or the ring closed.
func (r *Ring) NextWait(pos uint64, done <-chan struct{}, wait time.Duration) (pkt Packet, next, lost uint64, got, open bool) {
	expired := false
	timer := time.AfterFunc(wait, func() {
		r.mu.Lock()
		expired = true
		r.cond.Broadcast()
		r.mu.Unlock()
	})
	defer timer.Stop()
	stop := make(chan struct{})
	defer close(stop)
	go func() {
		select {
		case <-done:
			r.mu.Lock()
			r.cond.Broadcast()
			r.mu.Unlock()
		case <-stop:
		}
	}()
	r.mu.Lock()
	defer r.mu.Unlock()
	for {
		select {
		case <-done:
			return Packet{}, pos, 0, false, false
		default:
		}
		if r.closed {
			return Packet{}, pos, 0, false, false
		}
		if pos < r.first {
			lost = r.first - pos
			pos = r.first
		}
		if pos < r.next {
			return r.buf[pos-r.first], pos + 1, lost, true, true
		}
		if expired {
			return Packet{}, pos, lost, false, true
		}
		r.cond.Wait()
	}
}

// StartTime returns the absolute index of the oldest packet in the most recent run of packets that start at or
// after t. Packets are in arrival order, which follows time closely for realtime data; a live view starting from
// it gets about the last (now - t) of every stream.
func (r *Ring) StartTime(t time.Time) uint64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	i := len(r.buf)
	for i > 0 && !r.buf[i-1].Start.Before(t) {
		i--
	}
	return r.first + uint64(i)
}
