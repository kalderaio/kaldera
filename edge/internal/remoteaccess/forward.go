package remoteaccess

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net"
	"os"
	"sync"
	"sync/atomic"
	"time"
)

// forward copies one connection to the station's SSH server and back until both sides finish, either side stays
// idle for IdleTimeout, or the session ends.
func (m *Manager) forward(ctx context.Context, c net.Conn) {
	from := c.RemoteAddr().String()
	started := time.Now()
	d := net.Dialer{Timeout: 10 * time.Second}
	up, err := d.DialContext(ctx, "tcp", m.o.SSHAddr)
	if err != nil {
		c.Close()
		slog.Warn("remote access: connection refused; the station's SSH server is not reachable", "from", from, "err", err)
		return
	}
	slog.Warn("remote access: connection opened", "from", from)
	var closeOnce sync.Once
	closeBoth := func() {
		closeOnce.Do(func() {
			c.Close()
			up.Close()
		})
	}
	stop := context.AfterFunc(ctx, closeBoth)
	defer stop()

	var last atomic.Int64
	last.Store(time.Now().UnixNano())
	var in, out int64
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		in = m.pipe(up, c, &last, closeBoth)
	}()
	go func() {
		defer wg.Done()
		out = m.pipe(c, up, &last, closeBoth)
	}()
	wg.Wait()
	closeBoth()
	slog.Warn("remote access: connection closed", "from", from, "bytes_in", in, "bytes_out", out,
		"duration", time.Since(started).Round(time.Millisecond))
}

// pipe copies src to dst. At the end of src it half-closes dst, so the other direction can finish; on an error or
// when the connection was idle for IdleTimeout it closes both.
func (m *Manager) pipe(dst, src net.Conn, last *atomic.Int64, closeBoth func()) int64 {
	buf := make([]byte, 32<<10)
	var n int64
	for {
		_ = src.SetReadDeadline(time.Now().Add(m.o.IdleTimeout))
		k, err := src.Read(buf)
		if k > 0 {
			last.Store(time.Now().UnixNano())
			_ = dst.SetWriteDeadline(time.Now().Add(m.o.IdleTimeout))
			if _, werr := dst.Write(buf[:k]); werr != nil {
				closeBoth()
				return n
			}
			n += int64(k)
		}
		switch {
		case err == nil:
		case errors.Is(err, os.ErrDeadlineExceeded) && time.Since(time.Unix(0, last.Load())) < m.o.IdleTimeout:
		case errors.Is(err, io.EOF):
			if cw, ok := dst.(interface{ CloseWrite() error }); ok && cw.CloseWrite() == nil {
				return n
			}
			closeBoth()
			return n
		default:
			closeBoth()
			return n
		}
	}
}
