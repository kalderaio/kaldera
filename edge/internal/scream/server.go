package scream

import (
	"bufio"
	"encoding/binary"
	"io"
	"log/slog"
	"math/rand/v2"
	"net"
	"sync"
)

// Server is a Scream! GCF server for tests and the simulator. It keeps a ring of recent packets,
// pushes new ones to clients that sent 0xf9, and answers identify, oldest and resend.
type Server struct {
	Name     string
	RingSize int
	// SkipLive is the probability that a block is not pushed to live clients. It stays in the ring,
	// so a correct client recovers it with a resend. It simulates loss on the Scream! link.
	SkipLive float64

	mu      sync.Mutex
	ring    map[uint16][]byte
	order   []uint16
	next    uint16
	clients map[*serverConn]struct{}
	ln      net.Listener
	rng     *rand.Rand
}

type serverConn struct {
	c    net.Conn
	mu   sync.Mutex
	live bool
}

// NewServer returns a server whose first block gets sequence number startSeq.
func NewServer(name string, ringSize int, startSeq uint16) *Server {
	if ringSize <= 0 {
		ringSize = 4096
	}
	return &Server{
		Name:     name,
		RingSize: ringSize,
		ring:     make(map[uint16][]byte),
		next:     startSeq,
		clients:  make(map[*serverConn]struct{}),
		rng:      rand.New(rand.NewPCG(7, 11)),
	}
}

// Serve accepts connections until the listener is closed.
func (s *Server) Serve(ln net.Listener) error {
	s.mu.Lock()
	s.ln = ln
	s.mu.Unlock()
	for {
		c, err := ln.Accept()
		if err != nil {
			return err
		}
		sc := &serverConn{c: c}
		s.mu.Lock()
		s.clients[sc] = struct{}{}
		s.mu.Unlock()
		go s.handle(sc)
	}
}

// Publish stores a block in the ring, assigns its sequence number and pushes it to live clients.
func (s *Server) Publish(block []byte) (uint16, error) {
	s.mu.Lock()
	seq := s.next
	s.next++
	pkt, err := EncodeV40(block, seq, s.Name)
	if err != nil {
		s.mu.Unlock()
		return 0, err
	}
	s.ring[seq] = pkt
	s.order = append(s.order, seq)
	for len(s.order) > s.RingSize {
		delete(s.ring, s.order[0])
		s.order = s.order[1:]
	}
	skip := s.SkipLive > 0 && s.rng.Float64() < s.SkipLive
	var live []*serverConn
	if !skip {
		for c := range s.clients {
			if c.live {
				live = append(live, c)
			}
		}
	}
	s.mu.Unlock()
	for _, c := range live {
		c.write(pkt)
	}
	return seq, nil
}

// DropClients closes every connection, as a link failure would.
func (s *Server) DropClients() {
	s.mu.Lock()
	defer s.mu.Unlock()
	for c := range s.clients {
		c.c.Close()
	}
}

func (c *serverConn) write(b []byte) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if _, err := c.c.Write(b); err != nil {
		c.c.Close()
	}
}

func (s *Server) handle(c *serverConn) {
	defer func() {
		s.mu.Lock()
		delete(s.clients, c)
		s.mu.Unlock()
		c.c.Close()
	}()
	r := bufio.NewReader(c.c)
	for {
		cmd, err := r.ReadByte()
		if err != nil {
			return
		}
		switch cmd {
		case CmdStartXmit:
			s.mu.Lock()
			c.live = true
			s.mu.Unlock()
		case CmdIdentify:
			id := s.Name
			if len(id) > 255 {
				id = id[:255]
			}
			out := append([]byte{byte(len(id))}, id...)
			c.write(append(out, 0))
		case CmdOldest:
			s.mu.Lock()
			oldest := s.next
			if len(s.order) > 0 {
				oldest = s.order[0]
			}
			s.mu.Unlock()
			var b [2]byte
			binary.BigEndian.PutUint16(b[:], oldest)
			c.write(b[:])
		case CmdResend:
			var b [2]byte
			if _, err := io.ReadFull(r, b[:]); err != nil {
				return
			}
			s.mu.Lock()
			pkt, ok := s.ring[binary.BigEndian.Uint16(b[:])]
			s.mu.Unlock()
			if ok {
				c.write(pkt)
			} else {
				c.write([]byte{0xff, 0xff, 0xff, 0xff})
			}
		default:
			slog.Debug("scream server: ignoring command", "cmd", cmd)
		}
	}
}

// LiveClients is the number of connections that sent the start-transmission command.
func (s *Server) LiveClients() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := 0
	for c := range s.clients {
		if c.live {
			n++
		}
	}
	return n
}
