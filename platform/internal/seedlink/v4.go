package seedlink

import (
	"bufio"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"net"
	"path"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// SeedLink 4 (FDSN, docs.fdsn.org/projects/seedlink), entered with "SLPROTO 4.0". Differences from v3 that matter:
//
//   - Packets are "SE" + format + subformat + payload length (uint32 LE) + sequence (uint64 LE) + station ID
//     length (uint8) + station ID ("NET_STA") + payload. This server sends format 3 (miniSEED 3), subformat D:
//     the records exactly as stored, one packet per record. Sequence numbers are 64-bit and never reused.
//   - STATION takes a NET_STA pattern; SELECT takes [!]LOC_B_S_SS[.FS][:filter] patterns with * and ?, anchored.
//     The filters "native" and "3" both give miniSEED 3, which is the native format here.
//   - DATA [seq|ALL [start [end]]] starts at seq itself (v3 starts after it). Times are ISO 8601 UTC.
//   - END starts streaming; ENDFETCH sends what is held, then "END".
//   - INFO answers with one JSON packet (format J, subformat I), during handshake and during streaming.
//   - Errors are "ERROR CODE description" with the codes of the specification.
//
// AUTH JWT is offered only when Server.Authenticate is set.

const v4Capabilities = "SLPROTO:3.1 SLPROTO:4.0 CAP EXTREPLY NSWILDCARD TIME SEQWILDCARD"

type v4Select struct {
	neg    bool
	stream string
	format string
}

type v4Station struct {
	pattern string
	selects []v4Select
	seq     uint64
	hasSeq  bool
	all     bool
	start   time.Time
	end     time.Time
	hasTime bool
}

type v4Conn struct {
	s       *Server
	canRead func(sid string) bool // set by a successful AUTH
	c       net.Conn
	w       *bufio.Writer
	wmu     sync.Mutex
}

func (v *v4Conn) line(s string) bool {
	v.wmu.Lock()
	defer v.wmu.Unlock()
	v.w.WriteString(s)
	v.w.WriteString("\r\n")
	return v.w.Flush() == nil
}

func (v *v4Conn) errorf(code, format string, a ...any) bool {
	return v.line("ERROR " + code + " " + fmt.Sprintf(format, a...))
}

// packet writes one SE packet.
func (v *v4Conn) packet(format, sub byte, seq uint64, station string, payload []byte) error {
	v.wmu.Lock()
	defer v.wmu.Unlock()
	h := make([]byte, 17)
	copy(h, "SE")
	h[2], h[3] = format, sub
	binary.LittleEndian.PutUint32(h[4:], uint32(len(payload)))
	binary.LittleEndian.PutUint64(h[8:], seq)
	h[16] = byte(len(station))
	_ = v.c.SetWriteDeadline(time.Now().Add(30 * time.Second))
	v.w.Write(h)
	v.w.WriteString(station)
	v.w.Write(payload)
	return v.w.Flush()
}

func stationID(p Packet) string { return p.Net + "_" + p.Sta }

func streamID(p Packet) string {
	c := p.Cha + "   "
	return p.Loc + "_" + c[0:1] + "_" + c[1:2] + "_" + c[2:3]
}

func glob(pat, s string) bool {
	ok, err := path.Match(pat, s)
	return err == nil && ok
}

func (st *v4Station) wants(p Packet) bool {
	if st.hasSeq && p.Abs < st.seq {
		return false
	}
	if st.hasTime && !(p.Start.Before(st.end) && p.End.After(st.start)) {
		return false
	}
	if len(st.selects) == 0 {
		return true
	}
	sid, pos, anyPos := streamID(p), false, false
	for _, s := range st.selects {
		m := glob(s.stream, sid) && (s.format == "" || strings.HasPrefix("3D", s.format) || glob(s.format+"*", "3D"))
		if s.neg {
			if m {
				return false
			}
			continue
		}
		anyPos = true
		pos = pos || m
	}
	return pos || !anyPos
}

// handleV4 runs the SeedLink 4 handshake after SLPROTO 4.0 was accepted.
func (s *Server) handleV4(ctx context.Context, c net.Conn, r *bufio.Reader, w *bufio.Writer, idle time.Duration) {
	v := &v4Conn{s: s, c: c, w: w}
	var stations []*v4Station
	var cur *v4Station
	for {
		_ = c.SetReadDeadline(time.Now().Add(idle))
		raw, err := readCommand(r)
		if err != nil {
			return
		}
		f := strings.Fields(raw)
		if len(f) == 0 {
			continue
		}
		cmd, args := strings.ToUpper(f[0]), f[1:]
		switch cmd {
		case "HELLO":
			caps := v4Capabilities
			if s.Authenticate != nil {
				caps += " AUTH:JWT"
			}
			v.line(fmt.Sprintf("SeedLink v4.0 (%s) :: %s", s.Software, caps))
			v.line(s.Organization)
		case "SLPROTO":
			v.errorf("UNEXPECTED", "SLPROTO may be sent once")
		case "USERAGENT":
			v.line("OK")
		case "AUTH":
			if s.Authenticate == nil {
				v.errorf("UNSUPPORTED", "authentication is not offered by this server")
				continue
			}
			if len(args) != 2 || !strings.EqualFold(args[0], "JWT") {
				v.errorf("ARGUMENTS", "use AUTH JWT <token>")
				continue
			}
			canRead, ok := s.Authenticate(args[1])
			if !ok {
				v.errorf("AUTH", "authentication failed")
				continue
			}
			v.canRead = canRead
			v.line("OK")
		case "STATION":
			if len(args) != 1 {
				v.errorf("ARGUMENTS", "STATION takes one NET_STA pattern")
				continue
			}
			cur = &v4Station{pattern: strings.ToUpper(args[0])}
			stations = append(stations, cur)
			v.line("OK")
		case "SELECT":
			if cur == nil {
				v.errorf("UNEXPECTED", "SELECT before STATION")
				continue
			}
			if len(args) != 1 {
				v.errorf("ARGUMENTS", "empty SELECT is not allowed in v4")
				continue
			}
			sel, msg := parseV4Select(strings.ToUpper(args[0]))
			if msg != "" {
				v.errorf("ARGUMENTS", "%s", msg)
				continue
			}
			cur.selects = append(cur.selects, sel)
			v.line("OK")
		case "DATA":
			if cur == nil {
				v.errorf("UNEXPECTED", "DATA before STATION")
				continue
			}
			if msg := parseV4Data(cur, args); msg != "" {
				v.errorf("ARGUMENTS", "%s", msg)
				continue
			}
			v.line("OK")
		case "INFO":
			v.info(args)
		case "END", "ENDFETCH":
			if len(stations) == 0 {
				v.errorf("UNEXPECTED", "no STATION requested")
				continue
			}
			v.stream(ctx, r, stations, cmd == "ENDFETCH")
			return
		case "BYE":
			return
		default:
			v.errorf("UNSUPPORTED", "unknown command %s", cmd)
		}
	}
}

func parseV4Select(a string) (v4Select, string) {
	var s v4Select
	if strings.HasPrefix(a, "!") {
		s.neg, a = true, a[1:]
	}
	if i := strings.IndexByte(a, ':'); i >= 0 {
		filter := a[i+1:]
		a = a[:i]
		if s.neg {
			return s, "a filter cannot be combined with !"
		}
		if filter != "NATIVE" && filter != "3" {
			return s, "unknown filter " + filter + " (native and 3 are offered)"
		}
	}
	if i := strings.IndexByte(a, '.'); i >= 0 {
		s.format = a[i+1:]
		a = a[:i]
		if len(s.format) > 2 {
			return s, "format pattern is at most 2 characters"
		}
	}
	if a == "" {
		return s, "empty stream pattern"
	}
	s.stream = a
	return s, ""
}

func parseV4Data(st *v4Station, args []string) string {
	if len(args) >= 1 {
		if strings.EqualFold(args[0], "ALL") {
			st.all = true
		} else {
			n, err := strconv.ParseUint(args[0], 10, 64)
			if err != nil {
				return "sequence must be a decimal number or ALL"
			}
			st.seq, st.hasSeq = n, true
		}
	}
	if len(args) >= 2 {
		t, err := time.Parse(time.RFC3339Nano, args[1])
		if err != nil {
			return "start time must be YYYY-MM-DDThh:mm:ss[.f]Z"
		}
		st.start, st.hasTime = t.UTC(), true
		st.end = time.Date(9999, 1, 1, 0, 0, 0, 0, time.UTC)
	}
	if len(args) >= 3 {
		t, err := time.Parse(time.RFC3339Nano, args[2])
		if err != nil {
			return "end time must be YYYY-MM-DDThh:mm:ss[.f]Z"
		}
		st.end = t.UTC()
	}
	if len(args) > 3 {
		return "DATA takes at most a sequence, a start and an end"
	}
	return ""
}

// owner returns the first STATION entry whose pattern matches a station: later patterns do not take stations an
// earlier one already matched.
func owner(stations []*v4Station, id string) *v4Station {
	for _, st := range stations {
		if glob(st.pattern, id) {
			return st
		}
	}
	return nil
}

func (v *v4Conn) stream(ctx context.Context, r *bufio.Reader, stations []*v4Station, fetch bool) {
	done := make(chan struct{})
	var once sync.Once
	stop := func() { once.Do(func() { close(done) }) }
	go func() {
		// During streaming only INFO and BYE are accepted.
		for {
			_ = v.c.SetReadDeadline(time.Time{})
			raw, err := readCommand(r)
			if err != nil {
				stop()
				return
			}
			f := strings.Fields(raw)
			if len(f) == 0 {
				continue
			}
			switch strings.ToUpper(f[0]) {
			case "BYE":
				stop()
				return
			case "INFO":
				v.info(f[1:])
			}
		}
	}()
	go func() {
		select {
		case <-ctx.Done():
			v.c.Close()
		case <-done:
		}
	}()

	first, next := v.s.Ring.Bounds()
	pos := next
	windowed, windowEnd := true, time.Time{}
	for _, st := range stations {
		p := next
		switch {
		case st.all:
			p = first
		case st.hasSeq:
			p = v.s.Ring.StartAt(st.seq)
		case st.hasTime:
			p = first
		}
		if p < pos {
			pos = p
		}
		if !st.hasTime || st.end.Year() == 9999 {
			windowed = false
		} else if st.end.After(windowEnd) {
			windowEnd = st.end
		}
	}
	for {
		if (fetch || (windowed && time.Now().After(windowEnd))) && v.s.Ring.Caught(pos) {
			v.wmu.Lock()
			v.w.WriteString("END")
			v.w.Flush()
			v.wmu.Unlock()
			return
		}
		pkt, nxt, _, ok := v.s.Ring.Next(pos, done)
		if !ok {
			return
		}
		pos = nxt
		if pkt.V3 == nil {
			continue
		}
		id := stationID(pkt)
		if !v.s.visible(v.canRead, pkt.SID) {
			continue
		}
		if st := owner(stations, id); st != nil && st.wants(pkt) {
			if err := v.packet('3', 'D', pkt.Abs, id, pkt.V3); err != nil {
				return
			}
		}
	}
}

// INFO JSON (SeedLink 4 Appendix B).
type infoDoc struct {
	Software     string                `json:"software"`
	Organization string                `json:"organization"`
	Capability   []string              `json:"capability,omitempty"`
	Format       map[string]infoFormat `json:"format,omitempty"`
	Filter       map[string]string     `json:"filter,omitempty"`
	Station      []infoStation         `json:"station,omitempty"`
	Error        *infoError            `json:"error,omitempty"`
}

type infoFormat struct {
	Mimetype  string            `json:"mimetype"`
	Subformat map[string]string `json:"subformat"`
}

type infoStation struct {
	ID          string       `json:"id"`
	Description string       `json:"description"`
	StartSeq    uint64       `json:"start_seq"`
	EndSeq      uint64       `json:"end_seq"`
	Backfill    int          `json:"backfill"`
	Stream      []infoStream `json:"stream,omitempty"`
}

type infoStream struct {
	ID        string    `json:"id"`
	Format    string    `json:"format"`
	Subformat string    `json:"subformat"`
	StartTime time.Time `json:"start_time"`
	EndTime   time.Time `json:"end_time"`
	Origin    string    `json:"origin"`
}

type infoError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (v *v4Conn) info(args []string) {
	doc := infoDoc{Software: "SeedLink v4.0 (" + v.s.Software + ")", Organization: v.s.Organization}
	item := ""
	if len(args) > 0 {
		item = strings.ToUpper(args[0])
	}
	staPat, strPat := "*", "*"
	if len(args) > 1 {
		staPat = strings.ToUpper(args[1])
	}
	if len(args) > 2 {
		strPat = strings.ToUpper(strings.SplitN(args[2], ".", 2)[0])
	}
	formats := map[string]infoFormat{"3": {Mimetype: "application/vnd.fdsn.mseed3", Subformat: map[string]string{"D": "data"}}}
	filters := map[string]string{"native": "miniSEED 3 as stored", "3": "miniSEED 3"}
	switch item {
	case "ID":
	case "CAPABILITIES":
		doc.Capability = strings.Fields(v4Capabilities)
	case "FORMATS":
		doc.Format, doc.Filter = formats, filters
	case "STATIONS", "STREAMS":
		doc.Format, doc.Filter = formats, filters
		byID := map[string]*infoStation{}
		streams := map[string]map[string]*infoStream{}
		for _, p := range v.s.Ring.Snapshot() {
			if p.V3 == nil || !v.s.visible(v.canRead, p.SID) {
				continue
			}
			id := stationID(p)
			if !glob(staPat, id) {
				continue
			}
			st := byID[id]
			if st == nil {
				st = &infoStation{ID: id, Description: id, StartSeq: p.Abs, Backfill: -1}
				byID[id] = st
				streams[id] = map[string]*infoStream{}
			}
			st.EndSeq = p.Abs + 1
			if item == "STREAMS" && glob(strPat, streamID(p)) {
				sx := streams[id][streamID(p)]
				if sx == nil {
					sx = &infoStream{ID: streamID(p), Format: "3", Subformat: "D", StartTime: p.Start, Origin: "native"}
					streams[id][streamID(p)] = sx
				}
				sx.EndTime = p.End
			}
		}
		ids := make([]string, 0, len(byID))
		for id := range byID {
			ids = append(ids, id)
		}
		sort.Strings(ids)
		for _, id := range ids {
			st := byID[id]
			for _, sx := range streams[id] {
				st.Stream = append(st.Stream, *sx)
			}
			sort.Slice(st.Stream, func(i, j int) bool { return st.Stream[i].ID < st.Stream[j].ID })
			doc.Station = append(doc.Station, *st)
		}
	default:
		doc.Error = &infoError{Code: "ARGUMENTS", Message: "INFO item must be ID, CAPABILITIES, FORMATS, STATIONS or STREAMS"}
	}
	body, _ := json.Marshal(doc)
	sub := byte('I')
	if doc.Error != nil {
		sub = 'E'
	}
	_ = v.packet('J', sub, 0, "", body)
}
