package modbus

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"io"
	"math"
	"net"
	"testing"

	"github.com/openkaldera/kaldera/edge/driver"
)

// device is a fake Modbus device: holding and input registers by address.
type device struct {
	holding, input map[uint16]uint16
}

func (d *device) answer(slave, fn byte, addr, count uint16) []byte {
	table := d.holding
	if fn == 0x04 {
		table = d.input
	}
	out := []byte{fn, byte(2 * count)}
	for i := uint16(0); i < count; i++ {
		v, ok := table[addr+i]
		if !ok {
			return []byte{fn | 0x80, 0x02} // illegal data address
		}
		out = binary.BigEndian.AppendUint16(out, v)
	}
	return out
}

// serveTCP answers Modbus TCP requests on ln.
func (d *device) serveTCP(t *testing.T, ln net.Listener) {
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				for {
					h := make([]byte, 12)
					if _, err := io.ReadFull(c, h); err != nil {
						return
					}
					pdu := d.answer(h[6], h[7], binary.BigEndian.Uint16(h[8:]), binary.BigEndian.Uint16(h[10:]))
					resp := append([]byte{h[0], h[1], 0, 0, 0, byte(len(pdu) + 1), h[6]}, pdu...)
					c.Write(resp)
				}
			}(c)
		}
	}()
}

// serveRTU answers Modbus RTU requests (slave 7 only) on ln, as a serial-to-Ethernet converter passes them.
func (d *device) serveRTU(t *testing.T, ln net.Listener) {
	go func() {
		c, err := ln.Accept()
		if err != nil {
			return
		}
		defer c.Close()
		for {
			req := make([]byte, 8)
			if _, err := io.ReadFull(c, req); err != nil {
				return
			}
			if CRC16(req[:6]) != binary.LittleEndian.Uint16(req[6:]) || req[0] != 7 {
				continue
			}
			body := append([]byte{req[0]}, d.answer(req[0], req[1], binary.BigEndian.Uint16(req[2:]), binary.BigEndian.Uint16(req[4:]))...)
			c.Write(binary.LittleEndian.AppendUint16(body, CRC16(body)))
		}
	}()
}

func f32(v float32) (uint16, uint16) {
	u := math.Float32bits(v)
	return uint16(u >> 16), uint16(u)
}

func TestModbusTCPAndRTU(t *testing.T) {
	hi, lo := f32(-12.375)
	dev := &device{
		holding: map[uint16]uint16{0: 0xFFF6, 10: hi, 11: lo, 20: lo, 21: hi, 30: 0x0001, 31: 0x86A0},
		input:   map[uint16]uint16{5: 1234},
	}
	points := []Point{
		{Channel: "tilt-x", Unit: "urad", Register: 0, Type: "int16", Scale: 0.5}, // -10 × 0.5
		{Channel: "temp", Unit: "C", Register: 10, Type: "float32"},               // -12.375
		{Channel: "temp-swapped", Unit: "C", Register: 20, Type: "float32", WordSwap: true},
		{Channel: "counts", Register: 30, Type: "uint32"}, // 100000
		{Channel: "pressure", Unit: "hPa", Table: "input", Register: 5, Type: "uint16", Scale: 0.1, Offset: 900},
		{Channel: "missing", Register: 99}, // exception: skipped
	}
	want := map[string]float64{"tilt-x": -5, "temp": -12.375, "temp-swapped": -12.375, "counts": 100000, "pressure": 1023.4}

	for _, mode := range []string{"tcp", "rtu+tcp"} {
		ln, _ := net.Listen("tcp", "127.0.0.1:0")
		ps := append([]Point(nil), points...)
		if mode == "tcp" {
			dev.serveTCP(t, ln)
		} else {
			dev.serveRTU(t, ln)
			for i := range ps {
				ps[i].Slave = 7
			}
		}
		cfg, _ := json.Marshal(Config{Address: mode + "://" + ln.Addr().String(), Points: ps})
		d := &Driver{StationID: "ST01"}
		if err := d.Open(context.Background(), driver.Config{"modbus": string(cfg)}); err != nil {
			t.Fatal(err)
		}
		frames, err := d.Read(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		got := map[string]float64{}
		for _, f := range frames {
			got[f.Observation.ChannelID] = f.Observation.Value
		}
		for ch, v := range want {
			if math.Abs(got[ch]-v) > 1e-9 {
				t.Errorf("%s %s = %v, want %v", mode, ch, got[ch], v)
			}
		}
		if _, ok := got["missing"]; ok {
			t.Errorf("%s: an exception produced a value", mode)
		}
		if h, _ := d.Health(context.Background()); h.OK {
			t.Errorf("%s: health should report the failing point: %+v", mode, h)
		}
		d.Close()
		ln.Close()
	}
}

func TestCRC16(t *testing.T) {
	// The classic example: read 1 holding register at 0 from slave 1 → CRC 0x0A84 (sent as 84 0A).
	if got := CRC16([]byte{0x01, 0x03, 0x00, 0x00, 0x00, 0x01}); got != 0x0A84 {
		t.Fatalf("CRC %04x", got)
	}
}
