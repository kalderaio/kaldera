package seedlink

import (
	"bufio"
	"fmt"
	"io"
	"net"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/shared/mseed3"
)

// Server is a SeedLink 3.1 server over in-memory rings, one per station, for the simulator and tests.
type Server struct {
	Name     string
	ringSize int

	mu       sync.Mutex
	stations map[string]*ring
	wake     chan struct{}
	conns    map[net.Conn]bool
	served   int
}

type stored struct {
	seq   uint32
	start time.Time
	loc   string
	cha   string
	rec   []byte
}

type ring struct {
	next uint32
	pkts []stored
}

// NewServer returns a server keeping the last ringSize packets of each station.
func NewServer(name string, ringSize int) *Server {
	return &Server{Name: name, ringSize: ringSize, stations: map[string]*ring{}, wake: make(chan struct{}), conns: map[net.Conn]bool{}}
}

func (s *Server) ring(key string) *ring {
	r := s.stations[key]
	if r == nil {
		r = &ring{}
		s.stations[key] = r
	}
	return r
}

// SetNext sets the sequence number the station's next packet gets.
func (s *Server) SetNext(network, station string, seq uint32) {
	s.mu.Lock()
	s.ring(network + "_" + station).next = seq % SeqModulus
	s.mu.Unlock()
}

// Skip spends n sequence numbers of a station without keeping packets, as a server that lost them would.
func (s *Server) Skip(network, station string, n int) {
	s.mu.Lock()
	r := s.ring(network + "_" + station)
	r.next = (r.next + uint32(n)) % SeqModulus
	s.mu.Unlock()
}

// Publish adds a 512-byte miniSEED 2.4 record to its station's ring and returns its sequence number.
func (s *Server) Publish(rec []byte) (uint32, error) {
	h, err := mseed3.ParseV2Header(rec)
	if err != nil {
		return 0, err
	}
	if len(rec) != RecordLen || h.RecordLength != RecordLen {
		return 0, fmt.Errorf("seedlink: records are %d bytes", RecordLen)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	r := s.ring(h.Network + "_" + h.Station)
	seq := r.next
	r.next = (r.next + 1) % SeqModulus
	r.pkts = append(r.pkts, stored{seq: seq, start: h.Start, loc: h.Location, cha: h.Channel, rec: append([]byte(nil), rec...)})
	if len(r.pkts) > s.ringSize {
		r.pkts = r.pkts[len(r.pkts)-s.ringSize:]
	}
	close(s.wake)
	s.wake = make(chan struct{})
	return seq, nil
}

// Clients is the number of connections streaming data.
func (s *Server) Clients() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.served
}

// DropClients closes every connection.
func (s *Server) DropClients() {
	s.mu.Lock()
	defer s.mu.Unlock()
	for c := range s.conns {
		c.Close()
	}
}

// Serve accepts connections until the listener is closed.
func (s *Server) Serve(ln net.Listener) error {
	for {
		c, err := ln.Accept()
		if err != nil {
			return err
		}
		s.mu.Lock()
		s.conns[c] = true
		s.mu.Unlock()
		go func() {
			s.handle(c)
			s.mu.Lock()
			delete(s.conns, c)
			s.mu.Unlock()
			c.Close()
		}()
	}
}

type request struct {
	key    string
	sel    []string
	start  int64 // -1: live
	begin  time.Time
	cursor uint32
}

func (s *Server) handle(c net.Conn) {
	r := bufio.NewReader(c)
	reply := func(l string) bool { _, err := io.WriteString(c, l+"\r\n"); return err == nil }
	var reqs []*request
	var cur *request
	for {
		_ = c.SetReadDeadline(time.Now().Add(5 * time.Minute))
		line, err := r.ReadString('\n')
		if err != nil {
			return
		}
		f := strings.Fields(strings.ToUpper(strings.TrimSpace(line)))
		if len(f) == 0 {
			continue
		}
		switch f[0] {
		case "HELLO":
			if !reply("SeedLink v3.1 ("+s.Name+") :: SLPROTO:3.1 CAP") || !reply(s.Name) {
				return
			}
		case "STATION":
			if len(f) < 3 {
				reply("ERROR")
				continue
			}
			cur = &request{key: f[2] + "_" + f[1], start: -1}
			reqs = append(reqs, cur)
			reply("OK")
		case "SELECT":
			if cur == nil || len(f) < 2 {
				reply("ERROR")
				continue
			}
			cur.sel = append(cur.sel, f[1])
			reply("OK")
		case "DATA":
			if cur == nil {
				reply("ERROR")
				continue
			}
			if len(f) > 1 {
				n, err := strconv.ParseInt(f[1], 16, 64)
				if err != nil || n < 0 || n >= SeqModulus {
					reply("ERROR")
					continue
				}
				cur.start = n
			}
			reply("OK")
		case "TIME":
			if cur == nil || len(f) < 2 {
				reply("ERROR")
				continue
			}
			t, err := time.Parse("2006,01,02,15,04,05", f[1])
			if err != nil {
				reply("ERROR")
				continue
			}
			cur.begin = t
			reply("OK")
		case "END":
			s.stream(c, r, reqs)
			return
		case "BYE":
			return
		default:
			reply("ERROR")
		}
	}
}

// position places a request in its station's ring: at its sequence number when the ring still holds it, at the
// oldest packet when it is older than the ring, at the next packet when it is newer (the server restarted).
func (s *Server) position(q *request) {
	rg := s.ring(q.key)
	q.cursor = rg.next
	switch {
	case q.start >= 0 && len(rg.pkts) > 0:
		start, oldest := uint32(q.start), rg.pkts[0].seq
		switch {
		case SeqAfter(oldest, start) <= SeqAfter(oldest, rg.next):
			q.cursor = start
		case SeqAfter(start, oldest) < SeqModulus/2:
			q.cursor = oldest
		}
	case !q.begin.IsZero():
		for _, p := range rg.pkts {
			if !p.start.Before(q.begin) {
				q.cursor = p.seq
				break
			}
		}
	}
}

func (s *Server) stream(c net.Conn, r *bufio.Reader, reqs []*request) {
	s.mu.Lock()
	for _, q := range reqs {
		s.position(q)
	}
	s.served++
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		s.served--
		s.mu.Unlock()
	}()

	info := make(chan struct{}, 1)
	gone := make(chan struct{})
	go func() {
		defer close(gone)
		for {
			_ = c.SetReadDeadline(time.Time{})
			l, err := r.ReadString('\n')
			if err != nil || strings.HasPrefix(strings.ToUpper(l), "BYE") {
				return
			}
			if strings.HasPrefix(strings.ToUpper(l), "INFO") {
				select {
				case info <- struct{}{}:
				default:
				}
			}
		}
	}()
	w := bufio.NewWriter(c)
	for {
		s.mu.Lock()
		var out []stored
		for _, q := range reqs {
			rg := s.ring(q.key)
			for _, p := range rg.pkts {
				if SeqAfter(q.cursor, p.seq) < SeqAfter(q.cursor, rg.next) && selected(q.sel, p.loc, p.cha) {
					out = append(out, p)
				}
			}
			q.cursor = rg.next
		}
		wake := s.wake
		s.mu.Unlock()
		for _, p := range out {
			fmt.Fprintf(w, "SL%06X", p.seq)
			w.Write(p.rec)
		}
		if err := w.Flush(); err != nil {
			return
		}
		select {
		case <-wake:
		case <-info:
			w.WriteString("SLINFO  ")
			w.Write(make([]byte, RecordLen))
		case <-gone:
			return
		}
	}
}

// selected applies SeedLink selectors ([LL]CCC[.T], ? wildcards, ! to exclude) to a location and channel.
func selected(sel []string, loc, cha string) bool {
	pos, anyPos := false, false
	for _, s := range sel {
		neg := strings.HasPrefix(s, "!")
		s = strings.TrimPrefix(s, "!")
		if i := strings.IndexByte(s, '.'); i >= 0 {
			s = s[:i]
		}
		var m bool
		if len(s) <= 3 {
			m = wild(s, cha[:min(len(s), len(cha))])
		} else {
			m = wild(s[:len(s)-3], fmt.Sprintf("%-2s", loc)[:len(s)-3]) && wild(s[len(s)-3:], cha)
		}
		if neg {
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

func wild(p, v string) bool {
	if len(p) != len(v) {
		return false
	}
	for i := range p {
		if p[i] != '?' && p[i] != v[i] {
			return false
		}
	}
	return true
}
