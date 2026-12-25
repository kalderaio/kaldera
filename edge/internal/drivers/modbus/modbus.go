// Package modbus reads instruments over Modbus: tilt meters, weather stations and data loggers at
// posts and stations. Two transports:
//
//	tcp://host:502              Modbus TCP
//	rtu+tcp://host:4001         Modbus RTU through a serial-to-Ethernet converter (common at posts)
//	rtu:/dev/ttyUSB0            Modbus RTU on a local serial port; the line settings (baud, parity) are set by the
//	                            agent's systemd unit with stty, so the driver needs no platform-specific code
//
// Each channel is one point: a register (holding or input), a data type, the word order for 32-bit values, and a
// linear conversion to engineering units (value × scale + offset). The point map lives in the station's driver
// configuration, never in the code, so a new logger needs configuration only.
package modbus

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/edge/driver"
)

// Point maps one channel onto registers.
type Point struct {
	Channel  string  `json:"channel"`   // channel ID, as in the station's desired state
	Unit     string  `json:"unit"`      // engineering unit after conversion
	Slave    byte    `json:"slave"`     // unit identifier, default 1
	Table    string  `json:"table"`     // "holding" (default) or "input"
	Register uint16  `json:"register"`  // zero-based register address
	Type     string  `json:"type"`      // int16, uint16, int32, uint32, float32 (default int16)
	WordSwap bool    `json:"word_swap"` // 32-bit values with the low word first
	Scale    float64 `json:"scale"`     // default 1
	Offset   float64 `json:"offset"`
}

// Config is the driver's configuration (driver.Config key "modbus", as JSON).
type Config struct {
	Address string        `json:"address"` // see the package comment
	Timeout time.Duration `json:"timeout"` // per request, default 2 s
	Points  []Point       `json:"points"`
}

// Driver implements driver.Driver for Modbus devices.
type Driver struct {
	StationID string

	mu      sync.Mutex
	cfg     Config
	conn    io.ReadWriteCloser
	rtu     bool
	tid     uint16
	lastErr error
}

var _ driver.Driver = (*Driver)(nil)

func (d *Driver) Name() string { return "modbus" }

// Open reads the configuration (key "modbus") and connects.
func (d *Driver) Open(ctx context.Context, cfg driver.Config) error {
	return d.Configure(ctx, cfg)
}

// Configure replaces the point map and reconnects.
func (d *Driver) Configure(ctx context.Context, cfg driver.Config) error {
	var c Config
	if err := json.Unmarshal([]byte(cfg["modbus"]), &c); err != nil {
		return fmt.Errorf("modbus: configuration: %w", err)
	}
	if c.Timeout <= 0 {
		c.Timeout = 2 * time.Second
	}
	for i := range c.Points {
		p := &c.Points[i]
		if p.Slave == 0 {
			p.Slave = 1
		}
		if p.Scale == 0 {
			p.Scale = 1
		}
		if p.Type == "" {
			p.Type = "int16"
		}
		if p.Table == "" {
			p.Table = "holding"
		}
		if words(p.Type) == 0 || (p.Table != "holding" && p.Table != "input") || p.Channel == "" {
			return fmt.Errorf("modbus: point %q: bad type %q or table %q", p.Channel, p.Type, p.Table)
		}
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	d.cfg = c
	d.closeLocked()
	return d.connectLocked(ctx)
}

func words(typ string) int {
	switch typ {
	case "int16", "uint16":
		return 1
	case "int32", "uint32", "float32":
		return 2
	}
	return 0
}

func (d *Driver) connectLocked(ctx context.Context) error {
	addr := d.cfg.Address
	var dial string
	switch {
	case strings.HasPrefix(addr, "tcp://"):
		dial, d.rtu = strings.TrimPrefix(addr, "tcp://"), false
	case strings.HasPrefix(addr, "rtu+tcp://"):
		dial, d.rtu = strings.TrimPrefix(addr, "rtu+tcp://"), true
	case strings.HasPrefix(addr, "rtu:"):
		f, err := os.OpenFile(strings.TrimPrefix(addr, "rtu:"), os.O_RDWR, 0)
		if err != nil {
			return err
		}
		d.conn, d.rtu = f, true
		return nil
	default:
		return fmt.Errorf("modbus: address %q: use tcp://, rtu+tcp:// or rtu:", addr)
	}
	var nd net.Dialer
	c, err := nd.DialContext(ctx, "tcp", dial)
	if err != nil {
		return err
	}
	d.conn = c
	return nil
}

func (d *Driver) closeLocked() {
	if d.conn != nil {
		d.conn.Close()
		d.conn = nil
	}
}

// Read reads every point once. A point that fails is skipped and reported by Health; the agent numbers the
// observations it gets. A broken connection is reopened on the next read.
func (d *Driver) Read(ctx context.Context) ([]driver.Frame, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.conn == nil {
		if err := d.connectLocked(ctx); err != nil {
			d.lastErr = err
			return nil, nil // nothing this tick; the station keeps running
		}
	}
	now := time.Now().UTC()
	var out []driver.Frame
	d.lastErr = nil
	for _, p := range d.cfg.Points {
		v, err := d.readPoint(p)
		if err != nil {
			d.lastErr = fmt.Errorf("%s: %w", p.Channel, err)
			var ex *Exception
			if !errors.As(err, &ex) {
				d.closeLocked() // transport errors may leave a half-read frame: start clean
				break
			}
			continue
		}
		out = append(out, driver.Frame{Priority: driver.PriorityTelemetry, Observation: wire.Observation{
			StationID: d.StationID, ChannelID: p.Channel, Time: now, Value: v, Unit: p.Unit}})
	}
	return out, nil
}

func (d *Driver) readPoint(p Point) (float64, error) {
	fn := byte(0x03)
	if p.Table == "input" {
		fn = 0x04
	}
	n := words(p.Type)
	regs, err := d.request(p.Slave, fn, p.Register, uint16(n))
	if err != nil {
		return 0, err
	}
	return Decode(regs, p)
}

// Decode converts raw registers to the point's engineering value.
func Decode(regs []uint16, p Point) (float64, error) {
	if len(regs) != words(p.Type) {
		return 0, fmt.Errorf("modbus: %d registers for %s", len(regs), p.Type)
	}
	var raw float64
	switch p.Type {
	case "int16":
		raw = float64(int16(regs[0]))
	case "uint16":
		raw = float64(regs[0])
	default:
		hi, lo := regs[0], regs[1]
		if p.WordSwap {
			hi, lo = lo, hi
		}
		u := uint32(hi)<<16 | uint32(lo)
		switch p.Type {
		case "int32":
			raw = float64(int32(u))
		case "uint32":
			raw = float64(u)
		case "float32":
			f := math.Float32frombits(u)
			if math.IsNaN(float64(f)) || math.IsInf(float64(f), 0) {
				return 0, errors.New("modbus: not a number")
			}
			raw = float64(f)
		}
	}
	return raw*p.Scale + p.Offset, nil
}

// Exception is a Modbus exception response: the device answered and refused (a bad address, for example).
type Exception struct{ Function, Code byte }

func (e *Exception) Error() string {
	return fmt.Sprintf("modbus: device exception %d to function 0x%02x", e.Code, e.Function)
}

// request sends one read and returns the registers.
func (d *Driver) request(slave, fn byte, addr, count uint16) ([]uint16, error) {
	pdu := []byte{fn, byte(addr >> 8), byte(addr), byte(count >> 8), byte(count)}
	if dl, ok := d.conn.(interface{ SetDeadline(time.Time) error }); ok {
		_ = dl.SetDeadline(time.Now().Add(d.cfg.Timeout))
	}
	var resp []byte
	var err error
	if d.rtu {
		resp, err = d.rtuExchange(slave, pdu)
	} else {
		resp, err = d.tcpExchange(slave, pdu)
	}
	if err != nil {
		return nil, err
	}
	if resp[0] == fn|0x80 {
		return nil, &Exception{Function: fn, Code: resp[1]}
	}
	if resp[0] != fn || len(resp) < 2 || int(resp[1]) != 2*int(count) || len(resp) < 2+2*int(count) {
		return nil, errors.New("modbus: malformed response")
	}
	regs := make([]uint16, count)
	for i := range regs {
		regs[i] = binary.BigEndian.Uint16(resp[2+2*i:])
	}
	return regs, nil
}

func (d *Driver) tcpExchange(unit byte, pdu []byte) ([]byte, error) {
	d.tid++
	frame := make([]byte, 7+len(pdu))
	binary.BigEndian.PutUint16(frame[0:], d.tid)
	binary.BigEndian.PutUint16(frame[4:], uint16(len(pdu)+1))
	frame[6] = unit
	copy(frame[7:], pdu)
	if _, err := d.conn.Write(frame); err != nil {
		return nil, err
	}
	var h [7]byte
	if _, err := io.ReadFull(d.conn, h[:]); err != nil {
		return nil, err
	}
	n := int(binary.BigEndian.Uint16(h[4:]))
	if binary.BigEndian.Uint16(h[0:]) != d.tid || n < 2 || n > 260 {
		return nil, errors.New("modbus: response to another request")
	}
	body := make([]byte, n-1)
	if _, err := io.ReadFull(d.conn, body); err != nil {
		return nil, err
	}
	return body, nil
}

func (d *Driver) rtuExchange(slave byte, pdu []byte) ([]byte, error) {
	frame := append([]byte{slave}, pdu...)
	frame = binary.LittleEndian.AppendUint16(frame, CRC16(frame))
	if _, err := d.conn.Write(frame); err != nil {
		return nil, err
	}
	// slave, function, then the byte count (or, for an exception, the exception code).
	head := make([]byte, 3)
	if _, err := io.ReadFull(d.conn, head); err != nil {
		return nil, err
	}
	n := 0
	if head[1]&0x80 == 0 {
		n = int(head[2])
	}
	tail := make([]byte, n+2) // data, then the CRC
	if _, err := io.ReadFull(d.conn, tail); err != nil {
		return nil, err
	}
	body := append(head, tail[:n]...)
	if CRC16(body) != binary.LittleEndian.Uint16(tail[n:]) {
		return nil, errors.New("modbus: CRC mismatch")
	}
	if body[0] != slave {
		return nil, errors.New("modbus: response from another slave")
	}
	return body[1:], nil
}

// CRC16 is the Modbus RTU checksum (polynomial 0xA001, initial 0xFFFF).
func CRC16(b []byte) uint16 {
	crc := uint16(0xFFFF)
	for _, c := range b {
		crc ^= uint16(c)
		for i := 0; i < 8; i++ {
			if crc&1 != 0 {
				crc = crc>>1 ^ 0xA001
			} else {
				crc >>= 1
			}
		}
	}
	return crc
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
