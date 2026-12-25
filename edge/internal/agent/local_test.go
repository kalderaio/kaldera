package agent

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/edge/driver"
	"github.com/openkaldera/kaldera/edge/internal/buffer"
	"github.com/openkaldera/kaldera/edge/internal/fakeplatform"
	sdk "github.com/openkaldera/kaldera/edge/sdk/go"
)

type fakeCloud struct {
	mu       sync.Mutex
	obs      []wire.Observation
	segments map[string]string // sid -> body
}

func (f *fakeCloud) handler(t *testing.T) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/stations/ST09/desired-state", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(wire.DesiredState{StationID: "ST09", SampleIntervalMS: 100,
			Channels: []wire.Channel{{ID: "so2", Unit: "ppm"}, {ID: "temp", Unit: "degC"}}})
	})
	mux.HandleFunc("POST /v1/stations/ST09/heartbeat", func(w http.ResponseWriter, _ *http.Request) {})
	mux.HandleFunc("POST /v1/batches", func(w http.ResponseWriter, r *http.Request) {
		var b wire.Batch
		_ = json.NewDecoder(r.Body).Decode(&b)
		f.mu.Lock()
		f.obs = append(f.obs, b.Items...)
		f.mu.Unlock()
		_ = json.NewEncoder(w).Encode(wire.BatchResult{Accepted: len(b.Items)})
	})
	mux.HandleFunc("POST /v1/segments:upload", func(w http.ResponseWriter, r *http.Request) {
		sid := r.Header.Get("X-Segment-Sid")
		if strings.Contains(sid, "UNKNOWN") {
			http.Error(w, "unknown segment stream", http.StatusUnprocessableEntity)
			return
		}
		b, _ := io.ReadAll(r.Body)
		f.mu.Lock()
		f.segments[sid] = string(b)
		f.mu.Unlock()
	})
	return mux
}

// socketDir is short: a Unix socket path is limited to about 100 bytes, and test temp dirs can be longer.
func socketDir(t *testing.T) string {
	d, err := os.MkdirTemp("/tmp", "ag")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(d) })
	return d
}

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for deadline := time.Now().Add(10 * time.Second); time.Now().Before(deadline); time.Sleep(50 * time.Millisecond) {
		if ok() {
			return
		}
	}
	t.Fatal("timed out waiting for " + what)
}

func TestLocalAPI(t *testing.T) {
	cloud := &fakeCloud{segments: map[string]string{}}
	srv := httptest.NewServer(fakeplatform.Gunzip(cloud.handler(t)))
	defer srv.Close()
	sock := filepath.Join(socketDir(t), "agent.sock")
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		done <- Run(ctx, Config{StationID: "ST09", Token: "t", IngestURL: srv.URL, DeviceURL: srv.URL, DataDir: t.TempDir(),
			Drivers: []string{}, Socket: sock, Version: "test", DrainTimeout: 3 * time.Second})
	}()
	defer func() {
		cancel()
		if err := <-done; err != nil {
			t.Error(err)
		}
	}()

	c := sdk.Dial(sock)
	var st sdk.Station
	eventually(t, "the local API", func() bool {
		var err error
		st, err = c.Station(ctx)
		return err == nil
	})
	if st.StationID != "ST09" || len(st.Channels) != 2 {
		t.Fatalf("station: %+v", st)
	}

	now := time.Now().UTC().Truncate(time.Millisecond)
	if err := c.Observe(ctx, sdk.Observation{Channel: "so2", Time: now, Value: 1.5}, sdk.Observation{Channel: "so2", Time: now.Add(time.Second), Value: 1.7},
		sdk.Observation{Channel: "temp", Time: now, Value: 21}); err != nil {
		t.Fatal(err)
	}
	err := c.Observe(ctx, sdk.Observation{Channel: "nope", Time: now, Value: 1})
	var e *sdk.Error
	if !errors.As(err, &e) || e.Status != http.StatusUnprocessableEntity || sdk.Retryable(err) {
		t.Fatalf("unknown channel: %v", err)
	}
	eventually(t, "readings in the cloud", func() bool {
		cloud.mu.Lock()
		defer cloud.mu.Unlock()
		return len(cloud.obs) == 3
	})
	cloud.mu.Lock()
	for _, o := range cloud.obs {
		if o.ChannelID == "so2" && (o.Unit != "ppm" || o.Seq < 1 || o.Seq > 2) {
			t.Errorf("so2 reading: %+v", o)
		}
	}
	cloud.mu.Unlock()

	seg := sdk.Segment{SID: "FDSN:XX_ST09_SP_Y_S_P", Start: now, End: now.Add(time.Minute), ContentType: "application/octet-stream"}
	if err := c.PutSegment(ctx, seg, strings.NewReader("spectrum bytes")); err != nil {
		t.Fatal(err)
	}
	bad := seg
	bad.SID = "FDSN:XX_UNKNOWN_SP_Y_S_P"
	if err := c.PutSegment(ctx, bad, strings.NewReader("refused")); err != nil {
		t.Fatal(err)
	}
	if err := c.PutSegment(ctx, sdk.Segment{SID: seg.SID, Start: now, End: now}, strings.NewReader("x")); err == nil {
		t.Fatal("a file with no time range was accepted")
	}
	eventually(t, "the file in the cloud", func() bool {
		cloud.mu.Lock()
		defer cloud.mu.Unlock()
		return cloud.segments[seg.SID] == "spectrum bytes"
	})
	if err := c.ReportHealth(ctx, sdk.Health{Component: "so2-sensor", OK: true}); err != nil {
		t.Fatal(err)
	}
	if err := c.ReportHealth(ctx, sdk.Health{Component: "driver:sim", OK: true}); err == nil {
		t.Fatal("a program took a driver's name")
	}
}

func TestSequencesSurviveATrimmedBuffer(t *testing.T) {
	dir := t.TempDir()
	open := func(sub string) *buffer.Log {
		l, err := buffer.Open(filepath.Join(dir, sub), 0)
		if err != nil {
			t.Fatal(err)
		}
		return l
	}
	log := open("a")
	w := &writer{seq: &sequencer{last: map[string]uint64{}}, log: log, path: filepath.Join(dir, sequencesFile)}
	if _, err := w.write([]driver.Frame{{Observation: wire.Observation{ChannelID: "so2", Value: 1}}, {Observation: wire.Observation{ChannelID: "so2", Value: 2}}}); err != nil {
		t.Fatal(err)
	}
	log.Close()
	// An empty buffer stands for one whose segments were uploaded and trimmed.
	fresh := open("b")
	defer fresh.Close()
	last, err := loadSequences(dir, fresh)
	if err != nil || last["so2"] != 2 {
		t.Fatalf("recovered %v %v; a restart would reuse sequence numbers", last, err)
	}
}

func TestHealthGoesStale(t *testing.T) {
	now := time.Date(2026, 11, 29, 10, 0, 0, 0, time.UTC)
	h := newHealthBoard(nil)
	h.now = func() time.Time { return now }
	h.report("so2-sensor", true, "")
	now = now.Add(healthStale + time.Second)
	c := h.components(context.Background())
	if len(c) != 1 || c[0].OK || !strings.Contains(c[0].Detail, "no report") {
		t.Fatalf("%+v", c)
	}
}
