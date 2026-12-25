package seedlink

import (
	"bufio"
	"context"
	"fmt"
	"log/slog"
	"net"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Server implements the SeedLink 3.1 commands that SeisComP, Swarm and ObsPy use:
//
//	HELLO                          identify the server (two lines)
//	CAT                            list stations, one "NET STA" line each, then END
//	STATION sta [net]              start a station in multi-station mode (answers OK or ERROR)
//	SELECT [pattern]               add a [LL]CCC[.T] selector for the current station; empty clears
//	DATA [seq [begin]]             stream from after seq, or from begin time, or from now
//	TIME begin [end]               stream packets whose start is at or after begin (and before end)
//	FETCH [seq [begin]]            like DATA, but stop with END once caught up
//	END                            finish multi-station negotiation and start sending
//	BYE                            close
//
// Without STATION, DATA, TIME and FETCH start uni-station mode at once and serve every station. Times use the
// SeedLink format YYYY,MM,DD,hh,mm,ss. Each data packet is "SL" + six hex digits of sequence + a 512-byte
// miniSEED 2.4 record. INFO requests are answered with ERROR; they are optional in the protocol.
//
// SeedLink 3 has no authentication, so the server listens on the observatory LAN only.
type Server struct {
	Ring         *Ring
	Software     string
	Organization string
	// IdleTimeout closes a connection that sends nothing during negotiation.
	IdleTimeout time.Duration
	// Authenticate, when set, enables "AUTH JWT <token>" (SeedLink 4). It returns which streams, by FDSN source
	// identifier, the token may read. canRead is asked for every packet and may change its answers over a session.
	Authenticate func(token string) (canRead func(sid string) bool, ok bool)
	// RequireAuth hides every stream until the client authenticates: streams it may not read behave as if they
	// did not exist (SeedLink 4 specification). Use it on listeners outside the observatory LAN. SeedLink 3 clients
	// cannot authenticate, so they see nothing on such a listener.
	RequireAuth bool
}

// visible reports whether a connection may see a stream.
func (s *Server) visible(canRead func(string) bool, sid string) bool {
	if canRead != nil {
		return canRead(sid)
	}
	return !s.RequireAuth
}

type stationReq struct {
	net, sta  string
	selectors []Selector
	seq       int64 // -1: none
	begin     time.Time
	end       time.Time
	hasTime   bool
	fetch     bool
}

func (r *stationReq) wants(p Packet) bool {
	if r.net != "" && !wild(r.net, p.Net) && r.net != "*" {
		return false
	}
	if r.sta != "" && !wild(r.sta, p.Sta) && r.sta != "*" {
		return false
	}
	if r.hasTime && (p.Start.Before(r.begin) || (!r.end.IsZero() && !p.Start.Before(r.end))) {
		return false
	}
	if len(r.selectors) == 0 {
		return true
	}
	// A packet passes when a positive selector matches and no negative one does.
	pos, anyPos := false, false
	for _, s := range r.selectors {
		if s.negate {
			if !s.Match(p.Loc, p.Cha) {
				return false
			}
			continue
		}
		anyPos = true
		if s.Match(p.Loc, p.Cha) {
			pos = true
		}
	}
	return pos || !anyPos
}

// Serve accepts connections until ctx is cancelled.
func (s *Server) Serve(ctx context.Context, ln net.Listener) error {
	go func() {
		<-ctx.Done()
		ln.Close()
	}()
	var wg sync.WaitGroup
	defer wg.Wait()
	for {
		c, err := ln.Accept()
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			return err
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			s.handle(ctx, c)
		}()
	}
}

func (s *Server) handle(ctx context.Context, c net.Conn) {
	defer c.Close()
	idle := s.IdleTimeout
	if idle <= 0 {
		idle = 5 * time.Minute
	}
	r := bufio.NewReader(c)
	w := bufio.NewWriter(c)
	reply := func(line string) bool {
		w.WriteString(line)
		w.WriteString("\r\n")
		return w.Flush() == nil
	}
	var stations []*stationReq
	var cur *stationReq
	for {
		_ = c.SetReadDeadline(time.Now().Add(idle))
		line, err := readCommand(r)
		if err != nil {
			return
		}
		f := strings.Fields(strings.TrimSpace(line))
		if len(f) == 0 {
			continue
		}
		cmd := strings.ToUpper(f[0])
		args := f[1:]
		switch cmd {
		case "HELLO":
			caps := v4Capabilities
			if s.Authenticate != nil {
				caps += " AUTH:JWT"
			}
			if !reply(fmt.Sprintf("SeedLink v4.0 (%s) :: %s", s.Software, caps)) || !reply(s.Organization) {
				return
			}
		case "SLPROTO":
			if len(args) == 1 && (args[0] == "4.0" || args[0] == "4") {
				reply("OK")
				s.handleV4(ctx, c, r, w, idle)
				return
			}
			if len(args) == 1 && strings.HasPrefix(args[0], "3.") {
				reply("OK")
				continue
			}
			reply("ERROR UNSUPPORTED protocol version")
		case "CAT":
			for _, st := range s.Ring.Stations() {
				if s.RequireAuth {
					continue
				}
				if !reply(fmt.Sprintf("%-2s %-5s", st[0], st[1])) {
					return
				}
			}
			if !reply("END") {
				return
			}
		case "STATION":
			if len(args) < 1 {
				reply("ERROR")
				continue
			}
			cur = &stationReq{sta: strings.ToUpper(args[0]), seq: -1}
			if len(args) > 1 {
				cur.net = strings.ToUpper(args[1])
			}
			stations = append(stations, cur)
			reply("OK")
		case "SELECT":
			req := cur
			if req == nil { // uni-station mode: selectors apply to every station
				if len(stations) == 0 {
					stations = append(stations, &stationReq{seq: -1})
				}
				req = stations[0]
			}
			if len(args) == 0 {
				req.selectors = nil
				reply("OK")
				continue
			}
			sel, ok := ParseSelector(strings.ToUpper(args[0]))
			if !ok {
				reply("ERROR")
				continue
			}
			req.selectors = append(req.selectors, sel)
			reply("OK")
		case "DATA", "FETCH", "TIME":
			req := cur
			uni := req == nil
			if uni {
				if len(stations) == 0 {
					stations = append(stations, &stationReq{seq: -1})
				}
				req = stations[0]
			}
			req.fetch = cmd == "FETCH"
			if err := parseDataArgs(req, cmd, args); err != nil {
				reply("ERROR")
				continue
			}
			if uni {
				s.stream(ctx, c, w, stations)
				return
			}
			reply("OK")
		case "END":
			if len(stations) == 0 {
				reply("ERROR")
				continue
			}
			s.stream(ctx, c, w, stations)
			return
		case "BYE":
			return
		case "INFO":
			reply("ERROR")
		default:
			reply("ERROR")
		}
	}
}

// readCommand reads one command line. SeedLink allows a command to end with CR alone (ObsPy sends that) or with
// CR LF (SeisComP, libslink); a bare LF is accepted too. The empty line left by CR LF is skipped by the caller.
func readCommand(r *bufio.Reader) (string, error) {
	var b strings.Builder
	for {
		c, err := r.ReadByte()
		if err != nil {
			return "", err
		}
		if c == '\r' || c == '\n' {
			return b.String(), nil
		}
		if b.Len() > 1024 {
			return "", fmt.Errorf("command too long")
		}
		b.WriteByte(c)
	}
}

func parseDataArgs(req *stationReq, cmd string, args []string) error {
	if cmd == "TIME" {
		if len(args) < 1 {
			return fmt.Errorf("TIME needs a begin time")
		}
		t, err := parseSLTime(args[0])
		if err != nil {
			return err
		}
		req.begin, req.hasTime = t, true
		if len(args) > 1 {
			if req.end, err = parseSLTime(args[1]); err != nil {
				return err
			}
		}
		return nil
	}
	if len(args) >= 1 {
		n, err := strconv.ParseInt(args[0], 16, 64)
		if err != nil || n < 0 || n >= SeqModulus {
			return fmt.Errorf("bad sequence %q", args[0])
		}
		req.seq = n
	}
	if len(args) >= 2 {
		t, err := parseSLTime(args[1])
		if err != nil {
			return err
		}
		req.begin, req.hasTime = t, true
	}
	return nil
}

func parseSLTime(v string) (time.Time, error) {
	p := strings.Split(v, ",")
	if len(p) < 6 {
		return time.Time{}, fmt.Errorf("time %q is not YYYY,MM,DD,hh,mm,ss", v)
	}
	n := make([]int, 6)
	for i := 0; i < 6; i++ {
		x, err := strconv.Atoi(p[i])
		if err != nil {
			return time.Time{}, fmt.Errorf("time %q", v)
		}
		n[i] = x
	}
	return time.Date(n[0], time.Month(n[1]), n[2], n[3], n[4], n[5], 0, time.UTC), nil
}

// stream sends matching packets: first what the ring holds after the requested point, then live packets.
func (s *Server) stream(ctx context.Context, c net.Conn, w *bufio.Writer, stations []*stationReq) {
	done := make(chan struct{})
	go func() {
		// The client may send BYE or close; either ends the stream.
		buf := make([]byte, 64)
		for {
			_ = c.SetReadDeadline(time.Time{})
			n, err := c.Read(buf)
			if err != nil || (n > 0 && strings.Contains(strings.ToUpper(string(buf[:n])), "BYE")) {
				close(done)
				return
			}
		}
	}()
	go func() {
		select {
		case <-ctx.Done():
			c.Close()
		case <-done:
		}
	}()

	// The reading position: the earliest any station asks for.
	var pos uint64
	first := true
	fetch := false
	// A closed time window (TIME begin end on every station) ends like FETCH: once the window is over and the
	// ring holds nothing newer, the server sends END, which is how clients know the request is complete.
	windowed := true
	var windowEnd time.Time
	for _, st := range stations {
		p := s.Ring.Start(st.seq, st.hasTime)
		if first || p < pos {
			pos, first = p, false
		}
		fetch = fetch || st.fetch
		if !st.hasTime || st.end.IsZero() {
			windowed = false
		} else if st.end.After(windowEnd) {
			windowEnd = st.end
		}
	}
	for {
		if (fetch || (windowed && time.Now().After(windowEnd))) && s.Ring.Caught(pos) {
			w.WriteString("END")
			w.Flush()
			return
		}
		pkt, next, lost, ok := s.Ring.Next(pos, done)
		if !ok {
			return
		}
		if lost > 0 {
			slog.Warn("seedlink: slow client skipped packets the ring no longer holds", "client", c.RemoteAddr(), "lost", lost)
		}
		pos = next
		for _, st := range stations {
			if st.seq >= 0 && pkt.Seq == uint32(st.seq) {
				continue
			}
			if s.visible(nil, pkt.SID) && st.wants(pkt) {
				_ = c.SetWriteDeadline(time.Now().Add(30 * time.Second))
				fmt.Fprintf(w, "SL%06X", pkt.Seq)
				w.Write(pkt.Record)
				if err := w.Flush(); err != nil {
					return
				}
				break
			}
		}
	}
}
