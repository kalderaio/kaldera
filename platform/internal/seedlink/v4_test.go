package seedlink

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"io"
	"net"
	"strings"
	"testing"

	"github.com/openkaldera/kaldera/shared/mseed3"
)

// readSE reads one SeedLink 4 packet, or returns ok=false at the "END" of a fetch.
func readSE(t *testing.T, cl *client) (format, sub byte, seq uint64, station string, payload []byte, ok bool) {
	t.Helper()
	if p, err := cl.r.Peek(3); err == nil && string(p) == "END" {
		return 0, 0, 0, "", nil, false
	}
	h := make([]byte, 17)
	if _, err := io.ReadFull(cl.r, h); err != nil {
		t.Fatal(err)
	}
	if string(h[:2]) != "SE" {
		t.Fatalf("signature %q", h[:2])
	}
	n := binary.LittleEndian.Uint32(h[4:])
	seq = binary.LittleEndian.Uint64(h[8:])
	sid := make([]byte, h[16])
	io.ReadFull(cl.r, sid)
	payload = make([]byte, n)
	if _, err := io.ReadFull(cl.r, payload); err != nil {
		t.Fatal(err)
	}
	return h[2], h[3], seq, string(sid), payload, true
}

func TestSeedLink4(t *testing.T) {
	ring := NewRing(1000)
	for sec := 0; sec < 3; sec++ {
		ring.AddRecord(rec(t, "FDSN:XX_ST01_00_H_H_Z", sec))
		ring.AddRecord(rec(t, "FDSN:XX_ST01_00_H_H_N", sec))
		ring.AddRecord(rec(t, "FDSN:XX_ST02_00_H_H_Z", sec))
	}
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go (&Server{Ring: ring, Software: "kaldera", Organization: "test"}).Serve(ctx, ln)

	cl := dial(t, ln.Addr().String())
	if r := cl.cmd(t, "SLPROTO 4.0"); r != "OK" {
		t.Fatalf("SLPROTO: %q", r)
	}
	if r := cl.cmd(t, "USERAGENT test/1.0"); r != "OK" {
		t.Fatalf("USERAGENT: %q", r)
	}
	if r := cl.cmd(t, "STATION XX_ST01"); r != "OK" {
		t.Fatal(r)
	}
	if r := cl.cmd(t, "SELECT"); !strings.HasPrefix(r, "ERROR ARGUMENTS") {
		t.Fatalf("empty SELECT: %q", r)
	}
	if r := cl.cmd(t, "SELECT 00_H_H_Z"); r != "OK" {
		t.Fatal(r)
	}
	if r := cl.cmd(t, "DATA ALL"); r != "OK" {
		t.Fatal(r)
	}
	if r := cl.cmd(t, "AUTH USERPASS a b"); !strings.HasPrefix(r, "ERROR UNSUPPORTED") {
		t.Fatalf("AUTH: %q", r)
	}

	// INFO STREAMS during the handshake: one JSON packet.
	io.WriteString(cl.c, "INFO STREAMS XX_ST01\r\n")
	f, sub, _, _, body, _ := readSE(t, cl)
	var doc infoDoc
	if f != 'J' || sub != 'I' || json.Unmarshal(body, &doc) != nil || len(doc.Station) != 1 || len(doc.Station[0].Stream) != 2 {
		t.Fatalf("INFO: %c%c %s", f, sub, body)
	}

	io.WriteString(cl.c, "ENDFETCH\r\n")
	var last uint64
	n := 0
	for {
		f, sub, seq, sta, payload, ok := readSE(t, cl)
		if !ok {
			break
		}
		r, _, err := mseed3.Decode(payload)
		if f != '3' || sub != 'D' || sta != "XX_ST01" || err != nil || r.SID != "FDSN:XX_ST01_00_H_H_Z" {
			t.Fatalf("packet %c%c %s %v %v", f, sub, sta, err, r)
		}
		if n > 0 && seq <= last {
			t.Fatalf("sequence %d after %d", seq, last)
		}
		last = seq
		n++
	}
	if n != 3 {
		t.Fatalf("%d packets, want the 3 HHZ records", n)
	}
}

func TestSeedLink4Auth(t *testing.T) {
	ring := NewRing(1000)
	for sec := 0; sec < 2; sec++ {
		ring.AddRecord(rec(t, "FDSN:XX_ST01_00_H_H_Z", sec))
		ring.AddRecord(rec(t, "FDSN:XX_ST02_00_H_H_Z", sec))
	}
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	srv := &Server{Ring: ring, Software: "t", Organization: "t", RequireAuth: true,
		Authenticate: func(tok string) (func(string) bool, bool) {
			if tok != "good" {
				return nil, false
			}
			return func(sid string) bool { return strings.HasPrefix(sid, "FDSN:XX_ST01_") }, true
		}}
	go srv.Serve(ctx, ln)

	fetch := func(auth string) (stations map[string]int, authReply string) {
		cl := dial(t, ln.Addr().String())
		defer cl.c.Close()
		cl.cmd(t, "SLPROTO 4.0")
		if auth != "" {
			authReply = cl.cmd(t, "AUTH JWT "+auth)
		}
		cl.cmd(t, "STATION XX_*")
		cl.cmd(t, "DATA ALL")
		io.WriteString(cl.c, "ENDFETCH\r\n")
		stations = map[string]int{}
		for {
			_, _, _, sta, _, ok := readSE(t, cl)
			if !ok {
				return
			}
			stations[sta]++
		}
	}
	if got, _ := fetch(""); len(got) != 0 {
		t.Fatalf("without AUTH every station must be hidden: %v", got)
	}
	if _, r := fetch("bad"); !strings.HasPrefix(r, "ERROR AUTH") {
		t.Fatalf("bad token: %q", r)
	}
	got, r := fetch("good")
	if r != "OK" || len(got) != 1 || got["XX_ST01"] != 2 {
		t.Fatalf("good token: %q %v", r, got)
	}
}
