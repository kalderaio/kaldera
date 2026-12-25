package bandwidth

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestParseRate(t *testing.T) {
	for in, want := range map[string]float64{
		"2Mbit": 250000, "500kbit": 62500, "64kbps": 8000, "1MB": 1e6, "250kB": 250000, "1.5MB/s": 1.5e6,
		"4096": 4096, "0": 0, "off": 0, "": 0, "1Gbit": 125e6,
	} {
		got, err := ParseRate(in)
		if err != nil || got != want {
			t.Errorf("ParseRate(%q) = %v, %v; want %v", in, got, err, want)
		}
	}
	for _, bad := range []string{"fast", "2Mb", "-1", "10 parsecs"} {
		if _, err := ParseRate(bad); err == nil {
			t.Errorf("ParseRate(%q) accepted", bad)
		}
	}
}

type fakeClock struct{ t time.Time }

func (c *fakeClock) install(th *Throttle) {
	th.now = func() time.Time { return c.t }
	th.sleep = func(_ context.Context, d time.Duration) error { c.t = c.t.Add(d); return nil }
}

func TestThrottleRate(t *testing.T) {
	clock := &fakeClock{t: time.Unix(1e9, 0)}
	th := &Throttle{Rate: 100_000}
	clock.install(th)
	start := clock.t
	data := bytes.Repeat([]byte("x"), 1_000_000)
	n, err := io.Copy(io.Discard, th.Reader(context.Background(), bytes.NewReader(data)))
	if err != nil || n != int64(len(data)) {
		t.Fatalf("copy: %d, %v", n, err)
	}
	// 1 MB at 100 kB/s, less the initial quarter-second burst.
	if got := clock.t.Sub(start); got < 9600*time.Millisecond || got > 10*time.Second {
		t.Fatalf("took %v, want about 9.75s", got)
	}
}

func TestThrottleUnlimitedPassesThrough(t *testing.T) {
	r := bytes.NewReader(nil)
	if (&Throttle{}).Reader(context.Background(), r) != r {
		t.Fatal("an unlimited throttle without Busy should not wrap")
	}
	var nilT *Throttle
	if nilT.Reader(context.Background(), r) != r || nilT.Timeout(1<<30) != 30*time.Minute {
		t.Fatal("nil throttle")
	}
}

func TestThrottleTimeoutGrows(t *testing.T) {
	th := &Throttle{Rate: 125_000}
	if th.Timeout(1<<20) != 30*time.Minute {
		t.Fatal("small file keeps 30 min")
	}
	if got := th.Timeout(500 << 20); got < 3*time.Hour {
		t.Fatalf("500 MiB at 1 Mbit/s: %v", got)
	}
}

func TestThrottlePausesWhileBusy(t *testing.T) {
	clock := &fakeClock{t: time.Unix(1e9, 0)}
	busy := 5
	th := &Throttle{Busy: func() bool { busy--; return busy >= 0 }}
	clock.install(th)
	start := clock.t
	if _, err := io.Copy(io.Discard, th.Reader(context.Background(), bytes.NewReader(make([]byte, 100)))); err != nil {
		t.Fatal(err)
	}
	if got := clock.t.Sub(start); got != 5*time.Second {
		t.Fatalf("paused %v, want 5s", got)
	}
}

func TestThrottleStopsWithContext(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	th := &Throttle{Busy: func() bool { return true }}
	if _, err := th.Reader(ctx, bytes.NewReader(make([]byte, 10))).Read(make([]byte, 10)); err == nil {
		t.Fatal("read should fail once the context is done")
	}
}

func TestYield(t *testing.T) {
	var pending atomic.Int64
	var asked atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked.Add(1)
		fmt.Fprintf(w, `{"gateway_id":"gw","buffer_pending_bytes":%d}`, pending.Load())
	}))
	defer srv.Close()
	now := time.Unix(1e9, 0)
	var local int64
	y := &Yield{Local: func() (int64, error) { return local, nil }, URLs: []string{srv.URL}, now: func() time.Time { return now }}

	if y.Busy() {
		t.Fatal("idle")
	}
	local = 300 << 10
	if !y.Busy() {
		t.Fatal("own buffer over the threshold")
	}
	local = 0
	pending.Store(1 << 20)
	if y.Busy() {
		t.Fatal("the gateway's answer is kept for 5 s")
	}
	now = now.Add(5 * time.Second)
	if !y.Busy() {
		t.Fatal("gateway backlog")
	}
	if asked.Load() != 2 {
		t.Fatalf("asked %d times, want 2", asked.Load())
	}
	srv.Close()
	now = now.Add(5 * time.Second)
	if y.Busy() {
		t.Fatal("an unreachable gateway is not busy")
	}
}
