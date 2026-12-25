package scream

import (
	"bufio"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"time"
)

// DialTimeout bounds connection set-up.
const DialTimeout = 10 * time.Second

// Live is a connection that receives blocks as Scream! receives them.
type Live struct {
	conn net.Conn
	r    *bufio.Reader
	idle time.Duration
}

// DialLive connects and sends the start-transmission command. idle is how long a read may wait before
// the connection is considered dead; Scream! sends status blocks regularly, so a silent link is a fault.
func DialLive(ctx context.Context, addr string, idle time.Duration) (*Live, error) {
	d := net.Dialer{Timeout: DialTimeout, KeepAlive: 15 * time.Second}
	c, err := d.DialContext(ctx, "tcp", addr)
	if err != nil {
		return nil, err
	}
	if _, err := c.Write([]byte{CmdStartXmit}); err != nil {
		c.Close()
		return nil, err
	}
	return &Live{conn: c, r: bufio.NewReaderSize(c, 64<<10), idle: idle}, nil
}

// Next blocks until the next packet arrives.
func (l *Live) Next() (Packet, error) {
	if l.idle > 0 {
		_ = l.conn.SetReadDeadline(time.Now().Add(l.idle))
	}
	return ReadPacket(l.r)
}

// Close closes the connection.
func (l *Live) Close() error { return l.conn.Close() }

// Control is a connection for identify, oldest and resend requests. It never starts transmission,
// so replies cannot interleave with live packets.
type Control struct {
	addr    string
	timeout time.Duration
	conn    net.Conn
	r       *bufio.Reader
}

// NewControl returns a control client. It connects lazily and reconnects after an error.
func NewControl(addr string, timeout time.Duration) *Control {
	return &Control{addr: addr, timeout: timeout}
}

func (c *Control) ensure(ctx context.Context) error {
	if c.conn != nil {
		return nil
	}
	d := net.Dialer{Timeout: DialTimeout}
	conn, err := d.DialContext(ctx, "tcp", c.addr)
	if err != nil {
		return err
	}
	c.conn, c.r = conn, bufio.NewReaderSize(conn, 8<<10)
	return nil
}

func (c *Control) reset() {
	if c.conn != nil {
		c.conn.Close()
	}
	c.conn, c.r = nil, nil
}

// Close closes the control connection.
func (c *Control) Close() { c.reset() }

func (c *Control) send(ctx context.Context, b []byte) error {
	if err := c.ensure(ctx); err != nil {
		return err
	}
	_ = c.conn.SetDeadline(time.Now().Add(c.timeout))
	if _, err := c.conn.Write(b); err != nil {
		c.reset()
		return err
	}
	return nil
}

// Identify returns the server's identification string.
func (c *Control) Identify(ctx context.Context) (string, error) {
	if err := c.send(ctx, []byte{CmdIdentify}); err != nil {
		return "", err
	}
	n, err := c.r.ReadByte()
	if err != nil {
		c.reset()
		return "", err
	}
	buf := make([]byte, int(n)+1)
	if _, err := io.ReadFull(c.r, buf); err != nil {
		c.reset()
		return "", err
	}
	return string(buf[:n]), nil
}

// Oldest returns the sequence number of the oldest block the server holds.
func (c *Control) Oldest(ctx context.Context) (uint16, error) {
	if err := c.send(ctx, []byte{CmdOldest}); err != nil {
		return 0, err
	}
	var b [2]byte
	if _, err := io.ReadFull(c.r, b[:]); err != nil {
		c.reset()
		return 0, err
	}
	return binary.BigEndian.Uint16(b[:]), nil
}

// ErrTimeout means the server did not answer a request in time. The caller decides how often to retry.
var ErrTimeout = errors.New("scream: request timed out")

// Resend asks for one block by sequence number. It returns ErrNotAvailable when the server replies with
// four 0xff bytes, and ErrTimeout when it does not answer in time.
func (c *Control) Resend(ctx context.Context, seq uint16) (Packet, error) {
	req := []byte{CmdResend, 0, 0}
	binary.BigEndian.PutUint16(req[1:], seq)
	if err := c.send(ctx, req); err != nil {
		return Packet{}, err
	}
	buf := make([]byte, V40Len)
	if _, err := io.ReadFull(c.r, buf[:4]); err != nil {
		c.reset()
		var ne net.Error
		if errors.As(err, &ne) && ne.Timeout() {
			return Packet{}, fmt.Errorf("%w: no reply for %d", ErrTimeout, seq)
		}
		return Packet{}, err
	}
	if buf[0] == 0xff && buf[1] == 0xff && buf[2] == 0xff && buf[3] == 0xff {
		return Packet{}, fmt.Errorf("%w: %d", ErrNotAvailable, seq)
	}
	if _, err := io.ReadFull(c.r, buf[4:initialRead]); err != nil {
		c.reset()
		return Packet{}, err
	}
	p, err := readRest(c.r, buf)
	if err != nil {
		c.reset()
		return Packet{}, err
	}
	if p.HasSeq && p.Seq != seq {
		c.reset() // the stream is out of step; start a fresh connection
		return Packet{}, fmt.Errorf("scream: asked for %d, got %d", seq, p.Seq)
	}
	return p, nil
}
