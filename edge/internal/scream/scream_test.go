package scream

import (
	"bytes"
	"context"
	"errors"
	"net"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/shared/gcf"
)

func startServer(t *testing.T, startSeq uint16, ring int) (*Server, string) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	s := NewServer("screamsim-test", ring, startSeq)
	go s.Serve(ln)
	t.Cleanup(func() { ln.Close(); s.DropClients() })
	return s, ln.Addr().String()
}

func block(t *testing.T, sec int64) []byte {
	t.Helper()
	start := time.Date(2026, 11, 27, 0, 0, 0, 0, time.UTC).Add(time.Duration(sec) * time.Second)
	b, err := gcf.EncodeData("OBSV01", "ST01Z2", start, 100, SynthBlock("OBSV01", "ST01Z2", sec*100, 100))
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestLiveResendAndWrap(t *testing.T) {
	srv, addr := startServer(t, 65534, 16)
	ctx := context.Background()
	live, err := DialLive(ctx, addr, 5*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer live.Close()
	time.Sleep(50 * time.Millisecond) // let the server register the start command

	var sent [][]byte
	for i := int64(0); i < 4; i++ {
		b := block(t, i)
		sent = append(sent, b)
		if _, err := srv.Publish(b); err != nil {
			t.Fatal(err)
		}
	}
	wantSeq := []uint16{65534, 65535, 0, 1}
	for i := range sent {
		p, err := live.Next()
		if err != nil {
			t.Fatal(err)
		}
		if p.Version != V40 || !p.HasSeq || p.Seq != wantSeq[i] || !bytes.Equal(p.Block, sent[i]) || p.Name != "screamsim-test" {
			t.Fatalf("packet %d: version %d seq %d name %q", i, p.Version, p.Seq, p.Name)
		}
		if _, err := gcf.Decode(p.Block); err != nil {
			t.Fatal(err)
		}
	}

	ctl := NewControl(addr, 2*time.Second)
	defer ctl.Close()
	id, err := ctl.Identify(ctx)
	if err != nil || id != "screamsim-test" {
		t.Fatalf("identify %q %v", id, err)
	}
	old, err := ctl.Oldest(ctx)
	if err != nil || old != 65534 {
		t.Fatalf("oldest %d %v", old, err)
	}
	p, err := ctl.Resend(ctx, 0)
	if err != nil || p.Seq != 0 || !bytes.Equal(p.Block, sent[2]) {
		t.Fatalf("resend 0: %v", err)
	}
	if _, err := ctl.Resend(ctx, 500); !errors.Is(err, ErrNotAvailable) {
		t.Fatalf("missing block: %v", err)
	}
	// The connection stays usable after a not-available reply.
	if p, err := ctl.Resend(ctx, 65535); err != nil || p.Seq != 65535 {
		t.Fatalf("resend after miss: %v", err)
	}
}

func TestRingEviction(t *testing.T) {
	srv, addr := startServer(t, 10, 3)
	for i := int64(0); i < 5; i++ {
		srv.Publish(block(t, i))
	}
	ctl := NewControl(addr, 2*time.Second)
	defer ctl.Close()
	old, err := ctl.Oldest(context.Background())
	if err != nil || old != 12 {
		t.Fatalf("oldest %d %v", old, err)
	}
	if _, err := ctl.Resend(context.Background(), 10); !errors.Is(err, ErrNotAvailable) {
		t.Fatalf("evicted block: %v", err)
	}
}

func TestV31Framing(t *testing.T) {
	pkt := make([]byte, V31Len)
	copy(pkt, block(t, 0))
	pkt[BlockLen] = V31
	pkt[BlockLen+1] = 4
	copy(pkt[BlockLen+2:], "old!")
	p, err := ReadPacket(bytes.NewReader(pkt))
	if err != nil || p.Version != V31 || p.HasSeq || p.Name != "old!" {
		t.Fatalf("v31 %+v %v", p, err)
	}
	pkt[BlockLen] = 7
	if _, err := ReadPacket(bytes.NewReader(pkt)); !errors.Is(err, ErrVersion) {
		t.Fatalf("unknown version: %v", err)
	}
}

func TestSeqAfter(t *testing.T) {
	if SeqAfter(65535, 0) != 1 || SeqAfter(5, 5) != 0 || SeqAfter(10, 5) < 32768 {
		t.Fatal("sequence arithmetic")
	}
}
