package seedlink

import (
	"bufio"
	"context"
	"io"
	"net"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/shared/mseed3"
)

var t0 = time.Date(2026, 11, 20, 0, 0, 0, 0, time.UTC) // in the past, so time windows are closed

func rec(t *testing.T, sid string, sec int) []byte {
	t.Helper()
	s := make([]int32, 100)
	for i := range s {
		s[i] = int32(i*3 + sec)
	}
	b, err := mseed3.Encode(&mseed3.Record{SID: sid, Start: t0.Add(time.Duration(sec) * time.Second), SampleRate: 100, Samples: s})
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestRingForwardOnly(t *testing.T) {
	r := NewRing(100)
	sid := "FDSN:XX_ST01_00_H_H_Z"
	for _, sec := range []int{0, 1, 1, 0, 2} { // a duplicate and late backfill are dropped
		r.AddRecord(rec(t, sid, sec))
	}
	if r.next != 3 {
		t.Fatalf("%d packets, want 3", r.next)
	}
	sel, _ := ParseSelector("00HHZ.D")
	if !sel.Match("00", "HHZ") || sel.Match("10", "HHZ") || sel.Match("00", "HHN") {
		t.Fatal("selector")
	}
	any, _ := ParseSelector("HH?")
	if !any.Match("", "HHE") {
		t.Fatal("channel-only selector")
	}
}

type client struct {
	c net.Conn
	r *bufio.Reader
}

func dial(t *testing.T, addr string) *client {
	t.Helper()
	c, err := net.Dial("tcp", addr)
	if err != nil {
		t.Fatal(err)
	}
	c.SetDeadline(time.Now().Add(5 * time.Second))
	return &client{c: c, r: bufio.NewReader(c)}
}

func (cl *client) cmd(t *testing.T, line string) string {
	t.Helper()
	io.WriteString(cl.c, line+"\r\n")
	s, err := cl.r.ReadString('\n')
	if err != nil {
		t.Fatal(err)
	}
	return strings.TrimSpace(s)
}

func (cl *client) packet(t *testing.T) (uint32, []byte) {
	t.Helper()
	if p, err := cl.r.Peek(3); err == nil && string(p) == "END" {
		return 0, nil // FETCH is complete
	}
	h := make([]byte, 8)
	if _, err := io.ReadFull(cl.r, h); err != nil {
		t.Fatal(err)
	}
	seq, err := strconv.ParseUint(string(h[2:]), 16, 32)
	if string(h[:2]) != "SL" || err != nil {
		t.Fatalf("bad packet header %q", h)
	}
	b := make([]byte, 512)
	if _, err := io.ReadFull(cl.r, b); err != nil {
		t.Fatal(err)
	}
	return uint32(seq), b
}

func TestServer(t *testing.T) {
	ring := NewRing(1000)
	for sec := 0; sec < 5; sec++ {
		ring.AddRecord(rec(t, "FDSN:XX_ST01_00_H_H_Z", sec))
		ring.AddRecord(rec(t, "FDSN:XX_ST01_00_H_H_N", sec))
		ring.AddRecord(rec(t, "FDSN:XX_ST02_00_H_H_Z", sec))
	}
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go (&Server{Ring: ring, Software: "kaldera", Organization: "test"}).Serve(ctx, ln)
	addr := ln.Addr().String()

	// Multi-station, time window from the start: only XX.ST01 HHZ.
	// ObsPy ends commands with a bare CR.
	cr := dial(t, addr)
	io.WriteString(cr.c, "HELLO\r")
	if l, _ := cr.r.ReadString('\n'); !strings.HasPrefix(l, "SeedLink v4.0") || !strings.Contains(l, "SLPROTO:3.1") {
		t.Fatalf("CR-terminated HELLO: %q", l)
	}
	cr.c.Close()

	cl := dial(t, addr)
	if !strings.HasPrefix(cl.cmd(t, "HELLO"), "SeedLink v4.0") {
		t.Fatal("hello")
	}
	cl.r.ReadString('\n') // organization line
	if cl.cmd(t, "STATION ST01 XX") != "OK" || cl.cmd(t, "SELECT 00HHZ.D") != "OK" || cl.cmd(t, "TIME 2026,11,20,00,00,00") != "OK" {
		t.Fatal("negotiation")
	}
	io.WriteString(cl.c, "END\r\n")
	var last uint32
	for i := 0; i < 5; i++ {
		seq, b := cl.packet(t)
		if string(b[8:13]) != "ST01 " || string(b[15:18]) != "HHZ" {
			t.Fatalf("packet %d is %q %q", i, b[8:13], b[15:18])
		}
		last = seq
	}
	// Live: a new record arrives and is pushed.
	ring.AddRecord(rec(t, "FDSN:XX_ST01_00_H_H_Z", 5))
	if seq, b := cl.packet(t); seq <= last || string(b[15:18]) != "HHZ" {
		t.Fatalf("live packet seq %d after %d", seq, last)
	}
	cl.c.Close()

	// Resume after a sequence number with FETCH: the rest of the ring, then END.
	cl = dial(t, addr)
	cl.cmd(t, "STATION ST02 XX")
	cl.cmd(t, "FETCH "+strconv.FormatUint(uint64(last), 16))
	io.WriteString(cl.c, "END\r\n")
	n := 0
	for {
		_, b := cl.packet(t)
		if b == nil {
			break
		}
		if string(b[8:13]) != "ST02 " {
			t.Fatalf("got %q", b[8:13])
		}
		n++
	}
	if n == 0 || n > 5 {
		t.Fatalf("fetch returned %d ST02 packets", n)
	}

	// A closed time window ends with END once delivered.
	cl = dial(t, addr)
	cl.cmd(t, "STATION ST01 XX")
	cl.cmd(t, "SELECT 00HHN")
	cl.cmd(t, "TIME 2026,11,20,00,00,01 2026,11,20,00,00,03")
	io.WriteString(cl.c, "END\r\n")
	n = 0
	for {
		_, b := cl.packet(t)
		if b == nil {
			break
		}
		n++
	}
	if n != 2 {
		t.Fatalf("time window returned %d packets, want 2 (seconds 1 and 2)", n)
	}
}
