// Package seedlink speaks SeedLink 3.1 (multi-station mode): a client for the gateway and a small server for the
// simulator and tests. A connection asks for each station (STATION, SELECT, then DATA from a sequence number or
// TIME from a begin time) and closes the request with END. The server then sends packets: "SL" and a six-digit
// hexadecimal sequence number, then one 512-byte miniSEED 2.4 record. Sequence numbers count per station and wrap
// at 2^24. INFO packets ("SLINFO") answer the keepalive and are skipped.
//
// The handshake is the only part that depends on the protocol version, so SeedLink 4 adds a handshake and a packet
// reader beside these.
package seedlink

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"strconv"
	"strings"
	"time"
)

const (
	RecordLen  = 512
	SeqModulus = 1 << 24
	headerLen  = 8
)

var (
	// ErrEnd is the server ending the stream (END), as it does for a time window; the client reconnects.
	ErrEnd = errors.New("seedlink: the server ended the stream")
	// ErrRefused is a request the server refused: no station it was asked for, or a selector it does not take.
	ErrRefused = errors.New("seedlink: request refused")
)

// SeqAfter is how far b is after a, modulo 2^24.
func SeqAfter(a, b uint32) uint32 { return (b - a) & (SeqModulus - 1) }

// Station is one station of a request.
type Station struct {
	Network, Station string
	Select           []string
	// Next is the sequence number to resume from; negative for none.
	Next int64
	// Begin is where a station with no sequence number starts; zero for the live data only.
	Begin time.Time
}

// Key is the station's NET_STA code.
func (s Station) Key() string { return s.Network + "_" + s.Station }

// Packet is one data packet.
type Packet struct {
	Seq    uint32
	Record []byte
}

// Options tune a connection. Timeout is the longest silence before the connection counts as lost; a keepalive
// (INFO ID) is sent after Keepalive without data.
type Options struct {
	Timeout   time.Duration
	Keepalive time.Duration
}

// Conn is one open SeedLink connection.
type Conn struct {
	c        net.Conn
	r        *bufio.Reader
	o        Options
	last     time.Time
	pinged   time.Time
	Server   string   // the first line of the server's HELLO answer
	Refused  []string // stations the server does not have
	Protocol string   // "3.1"
}

// Dial connects and sends the request.
func Dial(ctx context.Context, addr string, stations []Station, o Options) (*Conn, error) {
	if o.Timeout <= 0 {
		o.Timeout = 150 * time.Second
	}
	if o.Keepalive <= 0 {
		o.Keepalive = 30 * time.Second
	}
	if len(stations) == 0 {
		return nil, fmt.Errorf("%w: no station", ErrRefused)
	}
	var d net.Dialer
	dctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	nc, err := d.DialContext(dctx, "tcp", addr)
	if err != nil {
		return nil, err
	}
	c := &Conn{c: nc, r: bufio.NewReaderSize(nc, 4*(headerLen+RecordLen)), o: o}
	stop := context.AfterFunc(ctx, func() { nc.Close() })
	defer stop()
	if err := c.handshake3(stations); err != nil {
		nc.Close()
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, err
	}
	c.last = time.Now()
	return c, nil
}

func (c *Conn) handshake3(stations []Station) error {
	if err := c.send("HELLO"); err != nil {
		return err
	}
	hello, err := c.line()
	if err != nil {
		return err
	}
	if _, err := c.line(); err != nil { // the organization
		return err
	}
	if !strings.HasPrefix(strings.ToLower(hello), "seedlink") {
		return fmt.Errorf("seedlink: not a SeedLink server: %q", hello)
	}
	c.Server, c.Protocol = hello, "3.1"
	accepted := 0
	for _, st := range stations {
		ok, err := c.command(fmt.Sprintf("STATION %s %s", st.Station, st.Network))
		if err != nil {
			return err
		}
		if !ok {
			c.Refused = append(c.Refused, st.Key())
			continue
		}
		for _, sel := range st.Select {
			ok, err := c.command("SELECT " + sel)
			if err != nil {
				return err
			}
			if !ok {
				return fmt.Errorf("%w: selector %s for %s", ErrRefused, sel, st.Key())
			}
		}
		cmd := "DATA"
		switch {
		case st.Next >= 0:
			cmd = fmt.Sprintf("DATA %06X", st.Next%SeqModulus)
		case !st.Begin.IsZero():
			cmd = "TIME " + st.Begin.UTC().Format("2006,01,02,15,04,05")
		}
		ok, err = c.command(cmd)
		if err != nil {
			return err
		}
		if !ok {
			return fmt.Errorf("%w: %s for %s", ErrRefused, cmd, st.Key())
		}
		accepted++
	}
	if accepted == 0 {
		return fmt.Errorf("%w: the server has none of the stations %s", ErrRefused, strings.Join(c.Refused, ", "))
	}
	return c.send("END")
}

func (c *Conn) send(cmd string) error {
	_ = c.c.SetWriteDeadline(time.Now().Add(c.o.Timeout))
	_, err := io.WriteString(c.c, cmd+"\r\n")
	return err
}

// command sends a command and reads its answer: true for OK, false for ERROR.
func (c *Conn) command(cmd string) (bool, error) {
	if err := c.send(cmd); err != nil {
		return false, err
	}
	l, err := c.line()
	if err != nil {
		return false, err
	}
	switch {
	case l == "OK":
		return true, nil
	case strings.HasPrefix(l, "ERROR"):
		return false, nil
	}
	return false, fmt.Errorf("seedlink: unexpected answer to %s: %q", cmd, l)
}

func (c *Conn) line() (string, error) {
	_ = c.c.SetReadDeadline(time.Now().Add(c.o.Timeout))
	var b strings.Builder
	for b.Len() < 512 {
		ch, err := c.r.ReadByte()
		if err != nil {
			return "", err
		}
		if ch == '\n' {
			return strings.TrimRight(b.String(), "\r"), nil
		}
		b.WriteByte(ch)
	}
	return "", errors.New("seedlink: answer too long")
}

// Next returns the next data packet, skipping INFO packets and sending the keepalive while the server is quiet.
func (c *Conn) Next() (Packet, error) {
	for {
		_ = c.c.SetReadDeadline(time.Now().Add(c.o.Keepalive))
		if _, err := c.r.Peek(1); err != nil {
			var ne net.Error
			if !errors.As(err, &ne) || !ne.Timeout() {
				return Packet{}, err
			}
			if time.Since(c.last) >= c.o.Timeout {
				return Packet{}, fmt.Errorf("seedlink: no data for %s", c.o.Timeout.Round(time.Second))
			}
			if time.Since(c.pinged) >= c.o.Keepalive {
				if err := c.send("INFO ID"); err != nil {
					return Packet{}, err
				}
				c.pinged = time.Now()
			}
			continue
		}
		_ = c.c.SetReadDeadline(time.Now().Add(c.o.Timeout))
		hdr, err := c.r.Peek(headerLen)
		if err != nil {
			if p, _ := c.r.Peek(c.r.Buffered()); strings.HasPrefix(string(p), "END") {
				return Packet{}, ErrEnd
			}
			return Packet{}, err
		}
		h := string(hdr)
		switch {
		case strings.HasPrefix(h, "END"):
			return Packet{}, ErrEnd
		case strings.HasPrefix(h, "ERROR"):
			return Packet{}, fmt.Errorf("%w: the server sent ERROR", ErrRefused)
		case strings.HasPrefix(h, "SLINFO"):
			if _, err := c.r.Discard(headerLen + RecordLen); err != nil {
				return Packet{}, err
			}
			c.last = time.Now()
			continue
		case strings.HasPrefix(h, "SL"):
		default:
			return Packet{}, fmt.Errorf("seedlink: bad packet header %q", h)
		}
		seq, err := strconv.ParseUint(h[2:8], 16, 32)
		if err != nil {
			return Packet{}, fmt.Errorf("seedlink: bad sequence number %q", h)
		}
		buf := make([]byte, headerLen+RecordLen)
		if _, err := io.ReadFull(c.r, buf); err != nil {
			return Packet{}, err
		}
		c.last = time.Now()
		return Packet{Seq: uint32(seq), Record: buf[headerLen:]}, nil
	}
}

// Close ends the connection.
func (c *Conn) Close() error {
	_ = c.c.SetWriteDeadline(time.Now().Add(time.Second))
	_, _ = io.WriteString(c.c, "BYE\r\n")
	return c.c.Close()
}
