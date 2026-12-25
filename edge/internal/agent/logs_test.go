package agent

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/edge/internal/fakeplatform"
	"github.com/openkaldera/kaldera/edge/internal/logship"
)

func TestHeartbeatAnswerRereadsDesiredState(t *testing.T) {
	heartbeatEvery = 50 * time.Millisecond
	t.Cleanup(func() { heartbeatEvery = 10 * time.Second })
	var mu sync.Mutex
	ds := wire.DesiredState{StationID: "ST09", Version: 1, SampleIntervalMS: 100}
	reads := 0
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/stations/ST09/desired-state", func(w http.ResponseWriter, _ *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		reads++
		_ = json.NewEncoder(w).Encode(ds)
	})
	mux.HandleFunc("POST /v1/stations/ST09/heartbeat", func(w http.ResponseWriter, _ *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		_ = json.NewEncoder(w).Encode(wire.HeartbeatResponse{DesiredVersion: ds.Version})
	})
	mux.HandleFunc("POST /v1/batches", func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(`{}`)) })
	srv := httptest.NewServer(fakeplatform.Gunzip(mux))
	defer srv.Close()

	dir := t.TempDir()
	ship, err := logship.New(logship.Options{Dir: dir + "/logbuffer", Station: "ST09", Push: func(context.Context, wire.LogPush) error { return nil }})
	if err != nil {
		t.Fatal(err)
	}
	defer ship.Close()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		done <- Run(ctx, Config{StationID: "ST09", Token: "t", IngestURL: srv.URL, DeviceURL: srv.URL, DataDir: dir, Drivers: []string{},
			Poll: time.Hour, Logs: ship, DrainTimeout: time.Second})
	}()
	time.Sleep(200 * time.Millisecond)
	if _, _, ok := ship.Full(); ok {
		t.Fatal("full logs without a request")
	}
	mu.Lock()
	ds.Version = 2
	ds.Logs = &wire.LogRequest{Level: "info", Until: time.Now().Add(15 * time.Minute)}
	mu.Unlock()
	deadline := time.Now().Add(3 * time.Second)
	for {
		if level, _, ok := ship.Full(); ok && level == "info" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the heartbeat answer did not lead to a reread")
		}
		time.Sleep(20 * time.Millisecond)
	}
	time.Sleep(200 * time.Millisecond)
	mu.Lock()
	if reads != 2 {
		t.Errorf("desired state read %d times; only a new version should cause a reread", reads)
	}
	mu.Unlock()
	cancel()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}
