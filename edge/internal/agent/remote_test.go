package agent

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/edge/internal/fakeplatform"
	"github.com/openkaldera/kaldera/edge/internal/remoteaccess"
)

func TestHeartbeatReportsRemoteAccess(t *testing.T) {
	heartbeatEvery = 50 * time.Millisecond
	t.Cleanup(func() { heartbeatEvery = 10 * time.Second })
	var mu sync.Mutex
	ds := wire.DesiredState{StationID: "ST09", Version: 1, SampleIntervalMS: 100,
		RemoteAccess: &wire.RemoteAccessRequest{SessionID: "ag-1", Until: time.Now().Add(time.Hour)}}
	var last wire.Heartbeat
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/stations/ST09/desired-state", func(w http.ResponseWriter, _ *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		_ = json.NewEncoder(w).Encode(ds)
	})
	mux.HandleFunc("POST /v1/stations/ST09/heartbeat", func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		_ = json.NewDecoder(r.Body).Decode(&last)
		_ = json.NewEncoder(w).Encode(wire.HeartbeatResponse{DesiredVersion: ds.Version})
	})
	mux.HandleFunc("POST /v1/batches", func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(`{}`)) })
	srv := httptest.NewServer(fakeplatform.Gunzip(mux))
	defer srv.Close()

	dir := t.TempDir()
	ra := remoteaccess.New(remoteaccess.Options{Station: "ST09", Dir: filepath.Join(dir, "remote-access")})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		done <- Run(ctx, Config{StationID: "ST09", Token: "t", IngestURL: srv.URL, DeviceURL: srv.URL, DataDir: dir, Drivers: []string{},
			Poll: time.Hour, RemoteAccess: ra, DrainTimeout: time.Second})
	}()
	reported := func(state string) bool {
		mu.Lock()
		defer mu.Unlock()
		if last.RemoteAccess == nil || last.RemoteAccess.State != state {
			return false
		}
		for _, c := range last.Components {
			if c.Name == "remote-access" && c.OK {
				return true
			}
		}
		return false
	}
	waitUntil(t, "refused in the heartbeat", func() bool { return reported(remoteaccess.StateRefused) })
	mu.Lock()
	ds.Version, ds.RemoteAccess = 2, nil
	mu.Unlock()
	waitUntil(t, "off in the heartbeat", func() bool { return reported(remoteaccess.StateOff) })
	cancel()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

func waitUntil(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(20 * time.Millisecond)
	}
}
