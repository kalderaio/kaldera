package sdk

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// fakeAgent answers on a Unix socket; it refuses requests while down is set.
type fakeAgent struct {
	mu   sync.Mutex
	got  []Observation
	down atomic.Bool
}

func serve(t *testing.T, f *fakeAgent) string {
	t.Helper()
	dir, err := os.MkdirTemp("/tmp", "sdk")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	sock := filepath.Join(dir, "a.sock")
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1/observations", func(w http.ResponseWriter, r *http.Request) {
		if f.down.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			_ = json.NewEncoder(w).Encode(Error{Message: "restarting", Retryable: true})
			return
		}
		var req ObserveRequest
		_ = json.NewDecoder(r.Body).Decode(&req)
		for _, o := range req.Observations {
			if o.Channel == "nope" {
				w.WriteHeader(http.StatusUnprocessableEntity)
				_ = json.NewEncoder(w).Encode(Error{Message: "not registered"})
				return
			}
		}
		f.mu.Lock()
		f.got = append(f.got, req.Observations...)
		f.mu.Unlock()
		_ = json.NewEncoder(w).Encode(ObserveResponse{Accepted: len(req.Observations)})
	})
	srv := &http.Server{Handler: mux}
	go srv.Serve(ln)
	t.Cleanup(func() { srv.Close() })
	return sock
}

func TestClientErrors(t *testing.T) {
	f := &fakeAgent{}
	c := Dial(serve(t, f))
	ctx := context.Background()
	if err := c.Observe(ctx, Observation{Channel: "nope", Time: time.Now()}); err == nil || Retryable(err) {
		t.Fatalf("unknown channel: %v", err)
	}
	f.down.Store(true)
	if err := c.Observe(ctx, Observation{Channel: "a", Time: time.Now()}); !Retryable(err) {
		t.Fatalf("agent restarting: %v", err)
	}
	if err := Dial("/tmp/no-such-agent.sock").Observe(ctx, Observation{Channel: "a"}); !Retryable(err) {
		t.Fatalf("no agent: %v", err)
	}
}

func TestBatcherKeepsReadingsWhileTheAgentIsAway(t *testing.T) {
	f := &fakeAgent{}
	f.down.Store(true)
	b := &Batcher{Client: Dial(serve(t, f)), Interval: 20 * time.Millisecond, MaxBatch: 3}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { b.Run(ctx); close(done) }()
	for i := 0; i < 7; i++ {
		b.Add(Observation{Channel: "a", Time: time.Now(), Value: float64(i)})
	}
	time.Sleep(150 * time.Millisecond)
	if b.Pending() != 7 {
		t.Fatalf("pending %d while the agent was away", b.Pending())
	}
	f.down.Store(false)
	for deadline := time.Now().Add(5 * time.Second); b.Pending() > 0 && time.Now().Before(deadline); {
		time.Sleep(20 * time.Millisecond)
	}
	cancel()
	<-done
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.got) != 7 {
		t.Fatalf("agent got %d readings, want 7", len(f.got))
	}
	for i, o := range f.got {
		if o.Value != float64(i) {
			t.Fatalf("out of order at %d: %v", i, o.Value)
		}
	}
}

func TestBatcherBoundsMemory(t *testing.T) {
	b := &Batcher{MaxPending: 5}
	for i := 0; i < 8; i++ {
		b.Add(Observation{Channel: "a", Value: float64(i)})
	}
	if b.Pending() != 5 || b.Dropped() != 3 || b.pending[0].Value != 3 {
		t.Fatalf("pending %d dropped %d first %v", b.Pending(), b.Dropped(), b.pending[0].Value)
	}
}

func TestBatcherDropsWhatCanNeverBeAccepted(t *testing.T) {
	f := &fakeAgent{}
	var refused []Observation
	b := &Batcher{Client: Dial(serve(t, f)), Interval: 10 * time.Millisecond, OnError: func(_ error, o []Observation) { refused = o }}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { b.Run(ctx); close(done) }()
	b.Add(Observation{Channel: "nope", Time: time.Now()})
	for deadline := time.Now().Add(3 * time.Second); b.Pending() > 0 && time.Now().Before(deadline); {
		time.Sleep(10 * time.Millisecond)
	}
	cancel()
	<-done
	if len(refused) != 1 || b.Pending() != 0 {
		t.Fatalf("refused %v pending %d", refused, b.Pending())
	}
}
