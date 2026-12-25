// Package sdi12 reads SDI-12 sensors: weather stations, soil and gas sensors on a logger bus. The
// station talks to the bus through an SDI-12 adapter, which handles the 1200-baud line, breaks and timing and
// passes the ASCII commands:
//
//	tcp://host:4002     an adapter behind a serial-to-Ethernet converter
//	serial:/dev/ttyUSB0 an adapter on a local serial port (line settings set by the systemd unit with stty)
//
// A measurement is aM! (or aC!, concurrent): the sensor answers atttn, the seconds it needs and how many values it
// will give; the driver waits that long, or less when the sensor sends its service request (a), then collects the
// values with aD0!, aD1!, ... until it has n. Values map to channels by their index.
package sdi12

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/edge/driver"
)

// Value maps one measured value to a channel.
type Value struct {
	Index   int     `json:"index"` // position in the sensor's answer, from 0
	Channel string  `json:"channel"`
	Unit    string  `json:"unit"`
	Scale   float64 `json:"scale"` // default 1
	Offset  float64 `json:"offset"`
}

// Sensor is one device on the bus.
type Sensor struct {
	Address string  `json:"address"` // one character, 0-9, a-z, A-Z
	Command string  `json:"command"` // "M" (default) or "C"
	Values  []Value `json:"values"`
}

// Config is the driver's configuration (driver.Config key "sdi12", as JSON).
type Config struct {
	Address string        `json:"address"`
	Timeout time.Duration `json:"timeout"` // for one answer line, default 2 s
	Sensors []Sensor      `json:"sensors"`
}

// Driver implements driver.Driver for SDI-12 buses.
type Driver struct {
	StationID string

	mu      sync.Mutex
	cfg     Config
	conn    io.ReadWriteCloser
	r       *bufio.Reader
	lastErr error
}

var _ driver.Driver = (*Driver)(nil)

func (d *Driver) Name() string { return "sdi12" }

func (d *Driver) Open(ctx context.Context, cfg driver.Config) error { return d.Configure(ctx, cfg) }

func (d *Driver) Configure(ctx context.Context, cfg driver.Config) error {
	var c Config
	if err := json.Unmarshal([]byte(cfg["sdi12"]), &c); err != nil {
		return fmt.Errorf("sdi12: configuration: %w", err)
	}
	if c.Timeout <= 0 {
		c.Timeout = 2 * time.Second
	}
	for i := range c.Sensors {
		s := &c.Sensors[i]
		if len(s.Address) != 1 || !validAddress(s.Address[0]) {
			return fmt.Errorf("sdi12: sensor address %q", s.Address)
		}
		if s.Command == "" {
			s.Command = "M"
		}
		if s.Command != "M" && s.Command != "C" {
			return fmt.Errorf("sdi12: sensor %s: command must be M or C", s.Address)
		}
		for j := range s.Values {
			if s.Values[j].Scale == 0 {
				s.Values[j].Scale = 1
			}
		}
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	d.cfg = c
	d.closeLocked()
	return d.connectLocked(ctx)
}

func validAddress(c byte) bool {
	return c >= '0' && c <= '9' || c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z'
}

func (d *Driver) connectLocked(ctx context.Context) error {
	switch addr := d.cfg.Address; {
	case strings.HasPrefix(addr, "tcp://"):
		var nd net.Dialer
		c, err := nd.DialContext(ctx, "tcp", strings.TrimPrefix(addr, "tcp://"))
		if err != nil {
			return err
		}
		d.conn = c
	case strings.HasPrefix(addr, "serial:"):
		f, err := os.OpenFile(strings.TrimPrefix(addr, "serial:"), os.O_RDWR, 0)
		if err != nil {
			return err
		}
		d.conn = f
	default:
		return fmt.Errorf("sdi12: address %q: use tcp:// or serial:", addr)
	}
	d.r = bufio.NewReader(d.conn)
	return nil
}

func (d *Driver) closeLocked() {
	if d.conn != nil {
		d.conn.Close()
		d.conn = nil
	}
}

// line sends cmd (when not empty) and returns the next answer line without its CR LF. wait bounds the read.
func (d *Driver) line(cmd string, wait time.Duration) (string, error) {
	if dl, ok := d.conn.(interface{ SetDeadline(time.Time) error }); ok {
		_ = dl.SetDeadline(time.Now().Add(wait))
	}
	if cmd != "" {
		if _, err := io.WriteString(d.conn, cmd); err != nil {
			return "", err
		}
	}
	s, err := d.r.ReadString('\n')
	if err != nil {
		return "", err
	}
	return strings.TrimRight(s, "\r\n"), nil
}

// measure runs one measurement on a sensor and returns its values.
func (d *Driver) measure(ctx context.Context, s Sensor) ([]float64, error) {
	a := s.Address
	ans, err := d.line(a+s.Command+"!", d.cfg.Timeout)
	if err != nil {
		return nil, err
	}
	// atttn (M) or atttnn (C)
	if len(ans) < 5 || ans[:1] != a {
		return nil, fmt.Errorf("unexpected answer %q to %s%s!", ans, a, s.Command)
	}
	secs, err1 := strconv.Atoi(ans[1:4])
	n, err2 := strconv.Atoi(ans[4:])
	if err1 != nil || err2 != nil {
		return nil, fmt.Errorf("unexpected answer %q", ans)
	}
	if secs > 0 {
		// The sensor sends its service request "a" when ready, at the latest after ttt seconds.
		wait := time.Duration(secs)*time.Second + d.cfg.Timeout
		if s.Command == "M" {
			if req, err := d.line("", wait); err != nil || req != a {
				if err != nil && !isTimeout(err) {
					return nil, err
				}
			}
		} else {
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-time.After(time.Duration(secs) * time.Second):
			}
		}
	}
	var vals []float64
	for i := 0; i < 10 && len(vals) < n; i++ {
		ans, err := d.line(fmt.Sprintf("%sD%d!", a, i), d.cfg.Timeout)
		if err != nil {
			return nil, err
		}
		if len(ans) < 1 || ans[:1] != a {
			return nil, fmt.Errorf("unexpected answer %q to %sD%d!", ans, a, i)
		}
		v, err := ParseValues(ans[1:])
		if err != nil {
			return nil, err
		}
		if len(v) == 0 {
			break // the sensor has no more values
		}
		vals = append(vals, v...)
	}
	if len(vals) < n {
		return vals, fmt.Errorf("sensor %s gave %d of %d values", a, len(vals), n)
	}
	return vals, nil
}

func isTimeout(err error) bool {
	var ne net.Error
	return errors.As(err, &ne) && ne.Timeout() || errors.Is(err, os.ErrDeadlineExceeded)
}

// ParseValues splits an SDI-12 data answer ("+1.23-0.5+12") into numbers; every value starts with its sign.
func ParseValues(s string) ([]float64, error) {
	if s != "" && s[0] != '+' && s[0] != '-' {
		return nil, fmt.Errorf("bad values %q: each value starts with its sign", s)
	}
	var out []float64
	start := -1
	for i := 0; i <= len(s); i++ {
		if i == len(s) || s[i] == '+' || s[i] == '-' {
			if start >= 0 {
				v, err := strconv.ParseFloat(s[start:i], 64)
				if err != nil {
					return nil, fmt.Errorf("bad value %q", s[start:i])
				}
				out = append(out, v)
			}
			start = i
		}
	}
	return out, nil
}

// Read measures every sensor once. A sensor that fails is skipped and reported by Health.
func (d *Driver) Read(ctx context.Context) ([]driver.Frame, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.conn == nil {
		if err := d.connectLocked(ctx); err != nil {
			d.lastErr = err
			return nil, nil
		}
	}
	var out []driver.Frame
	d.lastErr = nil
	for _, s := range d.cfg.Sensors {
		vals, err := d.measure(ctx, s)
		at := time.Now().UTC()
		if err != nil {
			d.lastErr = fmt.Errorf("sensor %s: %w", s.Address, err)
			if !strings.Contains(err.Error(), "gave") {
				d.closeLocked() // a timeout or garbage may leave the line out of step: start clean
				break
			}
		}
		for _, v := range s.Values {
			if v.Index >= len(vals) {
				continue
			}
			out = append(out, driver.Frame{Priority: driver.PriorityTelemetry, Observation: wire.Observation{
				StationID: d.StationID, ChannelID: v.Channel, Time: at, Value: vals[v.Index]*v.Scale + v.Offset, Unit: v.Unit}})
		}
	}
	return out, nil
}

func (d *Driver) Health(ctx context.Context) (driver.Health, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.lastErr != nil {
		return driver.Health{OK: false, Detail: d.lastErr.Error()}, nil
	}
	return driver.Health{OK: d.conn != nil, Detail: d.cfg.Address}, nil
}

func (d *Driver) Close() error {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.closeLocked()
	return nil
}
