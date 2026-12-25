package seedlink

import (
	"context"
	"errors"
	"net"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/shared/mseed3"
)

func record(t *testing.T, n, s, l, c string, start time.Time) []byte {
	t.Helper()
	sid, _ := mseed3.SID(n, s, l, c)
	samples := make([]int32, 100)
	for i := range samples {
		samples[i] = int32(i * i % 977)
	}
	recs, _, err := mseed3.EncodeV2(&mseed3.Record{SID: sid, Start: start, SampleRate: 100, Samples: samples}, RecordLen, 1)
	if err != nil {
		t.Fatal(err)
	}
	return recs[0]
}

func serve(t *testing.T) (*Server, string) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	srv := NewServer("test", 100)
	go srv.Serve(ln)
	return srv, ln.Addr().String()
}

func next(t *testing.T, c *Conn) Packet {
	t.Helper()
	p, err := c.Next()
	if err != nil {
		t.Fatal(err)
	}
	return p
}

func TestSeqAfterWraps(t *testing.T) {
	if SeqAfter(SeqModulus-1, 0) != 1 || SeqAfter(5, 5) != 0 || SeqAfter(5, 4) != SeqModulus-1 {
		t.Fatal("sequence arithmetic")
	}
}

func TestResumeSelectAndBegin(t *testing.T) {
	srv, addr := serve(t)
	t0 := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	srv.SetNext("XX", "AA", SeqModulus-2)
	for i := 0; i < 4; i++ {
		for _, c := range []string{"HHZ", "BHZ"} {
			if _, err := srv.Publish(record(t, "XX", "AA", "00", c, t0.Add(time.Duration(i)*time.Second))); err != nil {
				t.Fatal(err)
			}
		}
	}
	ctx := context.Background()

	// Resume after the wrap: from sequence 1, only HHZ.
	c, err := Dial(ctx, addr, []Station{{Network: "XX", Station: "AA", Select: []string{"00HH?"}, Next: 1}, {Network: "XX", Station: "NONE", Next: -1}}, Options{})
	if err != nil {
		t.Fatal(err)
	}
	if len(c.Refused) != 0 || c.Server == "" {
		t.Fatalf("refused %v, server %q", c.Refused, c.Server)
	}
	for _, want := range []uint32{2, 4} {
		if p := next(t, c); p.Seq != want {
			t.Fatalf("seq %d, want %d", p.Seq, want)
		}
	}
	c.Close()

	// The first start at a begin time.
	c, err = Dial(ctx, addr, []Station{{Network: "XX", Station: "AA", Next: -1, Begin: t0.Add(3 * time.Second)}}, Options{})
	if err != nil {
		t.Fatal(err)
	}
	h, _ := mseed3.ParseV2Header(next(t, c).Record)
	if !h.Start.Equal(t0.Add(3 * time.Second)) {
		t.Fatalf("begin: %s", h.Start)
	}
	c.Close()

	// Older than the ring: the oldest packet held, which the client sees as a jump.
	srv2 := NewServer("small", 2)
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	defer ln.Close()
	go srv2.Serve(ln)
	for i := 0; i < 5; i++ {
		srv2.Publish(record(t, "XX", "AA", "00", "HHZ", t0.Add(time.Duration(i)*time.Second)))
	}
	c, err = Dial(ctx, ln.Addr().String(), []Station{{Network: "XX", Station: "AA", Next: 1}}, Options{})
	if err != nil {
		t.Fatal(err)
	}
	if p := next(t, c); p.Seq != 3 {
		t.Fatalf("oldest held: %d", p.Seq)
	}
	c.Close()
}

// The keepalive's INFO answers are skipped and keep a quiet connection open; a server that answers nothing times out.
func TestKeepaliveAndTimeout(t *testing.T) {
	srv, addr := serve(t)
	o := Options{Timeout: 300 * time.Millisecond, Keepalive: 50 * time.Millisecond}
	c, err := Dial(context.Background(), addr, []Station{{Network: "XX", Station: "AA", Next: -1}}, o)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	go func() {
		time.Sleep(600 * time.Millisecond)
		srv.Publish(record(t, "XX", "AA", "", "HHZ", time.Now().UTC()))
	}()
	if p := next(t, c); p.Seq != 0 {
		t.Fatalf("seq %d", p.Seq)
	}

	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	defer ln.Close()
	go func() {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		buf := make([]byte, 256)
		for _, answer := range []string{"SeedLink v3.1 (mute)\r\nmute\r\n", "OK\r\n", "OK\r\n"} {
			conn.Read(buf)
			conn.Write([]byte(answer))
		}
		time.Sleep(2 * time.Second)
	}()
	m, err := Dial(context.Background(), ln.Addr().String(), []Station{{Network: "XX", Station: "AA", Next: -1}}, o)
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close()
	if _, err := m.Next(); err == nil {
		t.Fatal("silence did not time out")
	}
}

func TestRefusedStations(t *testing.T) {
	_, addr := serve(t)
	_, err := Dial(context.Background(), addr, []Station{{Network: "XX", Station: "AA", Select: []string{"BAD"}, Next: -1}}, Options{})
	if err != nil {
		t.Fatal(err) // the simulator takes any selector
	}
	if _, err := Dial(context.Background(), addr, nil, Options{}); !errors.Is(err, ErrRefused) {
		t.Fatalf("no stations: %v", err)
	}
}

func TestSelected(t *testing.T) {
	for _, c := range []struct {
		sel      []string
		loc, cha string
		want     bool
	}{
		{nil, "00", "HHZ", true},
		{[]string{"HH?"}, "00", "HHZ", true},
		{[]string{"HH?"}, "00", "BHZ", false},
		{[]string{"10HH?"}, "00", "HHZ", false},
		{[]string{"??HHZ.D"}, "", "HHZ", true},
		{[]string{"!BH?"}, "", "HHZ", true},
		{[]string{"HH?", "!HHN"}, "", "HHN", false},
	} {
		if got := selected(c.sel, c.loc, c.cha); got != c.want {
			t.Errorf("%v %s.%s: %v", c.sel, c.loc, c.cha, got)
		}
	}
}
