package sdi12

import (
	"bufio"
	"context"
	"encoding/json"
	"net"
	"strings"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/edge/driver"
)

func TestParseValues(t *testing.T) {
	v, err := ParseValues("+1.23-0.5+12+0")
	if err != nil || len(v) != 4 || v[0] != 1.23 || v[1] != -0.5 || v[2] != 12 || v[3] != 0 {
		t.Fatalf("%v %v", v, err)
	}
	if v, err := ParseValues(""); err != nil || len(v) != 0 {
		t.Fatalf("empty: %v %v", v, err)
	}
	if _, err := ParseValues("12"); err == nil {
		t.Fatal("a value without a sign was accepted")
	}
}

// adapter is a fake SDI-12 adapter with two sensors: a weather station at address 0 (needs 1 s, sends a service
// request, gives 5 values over two data commands) and a gas sensor at 3 (concurrent, ready at once, 2 values).
func adapter(t *testing.T, ln net.Listener) {
	go func() {
		c, err := ln.Accept()
		if err != nil {
			return
		}
		defer c.Close()
		r := bufio.NewReader(c)
		for {
			cmd, err := r.ReadString('!')
			if err != nil {
				return
			}
			switch cmd {
			case "0M!":
				c.Write([]byte("00015\r\n"))
				time.Sleep(200 * time.Millisecond)
				c.Write([]byte("0\r\n")) // service request: ready early
			case "0D0!":
				c.Write([]byte("0+24.6+81.2-1.5\r\n")) // temperature, humidity, a third value
			case "0D1!":
				c.Write([]byte("0+1013.2+3.4\r\n")) // pressure, wind
			case "3C!":
				c.Write([]byte("300002\r\n"))
			case "3D0!":
				c.Write([]byte("3+412.5+0.12\r\n")) // CO2 ppm, SO2 ppm
			default:
				c.Write([]byte(strings.TrimSuffix(cmd, "!")[:1] + "\r\n"))
			}
		}
	}()
}

func TestSDI12Driver(t *testing.T) {
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	defer ln.Close()
	adapter(t, ln)
	cfg, _ := json.Marshal(Config{Address: "tcp://" + ln.Addr().String(), Sensors: []Sensor{
		{Address: "0", Values: []Value{{Index: 0, Channel: "air-temp", Unit: "C"}, {Index: 1, Channel: "humidity", Unit: "%"},
			{Index: 3, Channel: "pressure", Unit: "hPa"}, {Index: 4, Channel: "wind", Unit: "m/s"}}},
		{Address: "3", Command: "C", Values: []Value{{Index: 0, Channel: "co2", Unit: "ppm"}, {Index: 1, Channel: "so2", Unit: "ppb", Scale: 1000}}},
	}})
	d := &Driver{StationID: "PS-BBD"}
	if err := d.Open(context.Background(), driver.Config{"sdi12": string(cfg)}); err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	start := time.Now()
	frames, err := d.Read(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if time.Since(start) > 900*time.Millisecond {
		t.Fatal("did not use the service request; waited the full measurement time")
	}
	got := map[string]float64{}
	for _, f := range frames {
		got[f.Observation.ChannelID] = f.Observation.Value
	}
	want := map[string]float64{"air-temp": 24.6, "humidity": 81.2, "pressure": 1013.2, "wind": 3.4, "co2": 412.5, "so2": 120}
	for k, v := range want {
		if got[k] != v {
			t.Errorf("%s = %v, want %v", k, got[k], v)
		}
	}
	if h, _ := d.Health(context.Background()); !h.OK {
		t.Fatalf("health: %+v", h)
	}
}

func TestConfigValidation(t *testing.T) {
	for _, bad := range []string{`{"address":"tcp://x","sensors":[{"address":"00"}]}`, `{"address":"tcp://x","sensors":[{"address":"0","command":"V"}]}`,
		`{"address":"udp://x"}`} {
		if err := (&Driver{}).Configure(context.Background(), driver.Config{"sdi12": bad}); err == nil {
			t.Errorf("accepted %s", bad)
		}
	}
}
