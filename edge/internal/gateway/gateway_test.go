package gateway

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/edge/internal/scream"
	"github.com/openkaldera/kaldera/shared/gcf"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

type fakeIngest struct {
	mu      sync.Mutex
	records map[string]map[int64][]int32 // sid -> start ns -> samples
	texts   int
	fail    bool
}

func (f *fakeIngest) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.fail {
		http.Error(w, "down", http.StatusServiceUnavailable)
		return
	}
	body, _ := io.ReadAll(r.Body)
	recs, err := mseed3.Split(body)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	for _, b := range recs {
		rec, _, err := mseed3.Decode(b)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		if rec.Encoding == mseed3.EncodingText {
			f.texts++
			continue
		}
		if f.records[rec.SID] == nil {
			f.records[rec.SID] = map[int64][]int32{}
		}
		f.records[rec.SID][rec.Start.UnixNano()] = rec.Samples
	}
	w.Write([]byte(`{"accepted":1}`))
}

func TestGatewayRecoversSkippedBlocks(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := scream.NewServer("sim", 10000, 65500) // wraps during the test
	srv.SkipLive = 0.05
	go srv.Serve(ln)
	defer ln.Close()

	ing := &fakeIngest{records: map[string]map[int64][]int32{}}
	sid := "FDSN:XX_ST01_00_H_H_Z"
	dev := &fakeDevice{ds: desired("gwtest", "FDSN:XX_GWT__L_Y_C",
		wire.GatewayStream{SystemID: "OBSV01", StreamID: "ST01Z2", SID: sid},
		wire.GatewayStream{SystemID: "OBSV01", StreamID: "ST0100", SID: "FDSN:XX_ST01__L_O_G"})}
	hs := platform(t, ing, dev)
	cfg := testConfig(t, "gwtest", ln.Addr().String(), hs.URL)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- Run(ctx, cfg) }()
	waitFor(t, func() bool { return srv.LiveClients() > 0 })

	t0 := time.Now().UTC().Truncate(time.Second).Add(-time.Hour)
	const blocks = 300
	for i := 0; i < blocks; i++ {
		start := t0.Add(time.Duration(i) * time.Second)
		b, err := gcf.EncodeData("OBSV01", "ST01Z2", start, 100, scream.SynthBlock("OBSV01", "ST01Z2", int64(i)*100, 100))
		if err != nil {
			t.Fatal(err)
		}
		srv.Publish(b)
		if i%50 == 0 {
			st, _ := gcf.EncodeStatus("OBSV01", "ST0100", start, "GPS: locked")
			srv.Publish(st)
			un, _ := gcf.EncodeData("OBSV02", "ST02Z2", start, 100, scream.SynthBlock("OBSV02", "ST02Z2", int64(i)*100, 100))
			srv.Publish(un)
		}
	}
	// One more block, always delivered, so the last skipped block is detected as a gap.
	srv.SkipLive = 0
	b, _ := gcf.EncodeData("OBSV01", "ST01Z2", t0.Add(blocks*time.Second), 100, scream.SynthBlock("OBSV01", "ST01Z2", blocks*100, 100))
	srv.Publish(b)

	waitFor(t, func() bool {
		ing.mu.Lock()
		defer ing.mu.Unlock()
		// The canary starts once the desired state is applied, which may be after the blocks have gone out.
		return len(ing.records[sid]) == blocks+1 && len(ing.records["FDSN:XX_GWT__L_Y_C"]) > 0
	})
	cancel()
	if err := <-done; err != nil {
		t.Fatal(err)
	}

	for i := 0; i <= blocks; i++ {
		start := t0.Add(time.Duration(i) * time.Second)
		got := ing.records[sid][start.UnixNano()]
		want := scream.SynthBlock("OBSV01", "ST01Z2", int64(i)*100, 100)
		if len(got) != len(want) {
			t.Fatalf("block %d missing", i)
		}
		for k := range got {
			if got[k] != want[k] {
				t.Fatalf("block %d sample %d: %d want %d", i, k, got[k], want[k])
			}
		}
	}
	if ing.texts == 0 {
		t.Fatal("status blocks not delivered as log records")
	}
	if len(ing.records["FDSN:XX_GWT__L_Y_C"]) == 0 {
		t.Fatal("no canary records")
	}
}

func testScream(maxBackfill int) (*Gateway, *screamSource) {
	g := &Gateway{cfg: Config{MaxBackfill: maxBackfill}, st: state{Scream: map[string]*screamState{}}}
	return g, newScreamSource(g, Source{ID: "scream", Kind: KindScream, Addr: "h:1"})
}

func TestTrackSeq(t *testing.T) {
	g, s := testScream(5)
	s.trackSeq(65534)
	if !s.st.Initial || s.st.InitialSeq != 65534 {
		t.Fatal("first packet did not request the initial backfill")
	}
	s.queueInitial(65530, 65534)
	if len(s.st.Pending) != 4 || s.st.Pending[0] != 65530 || s.st.Pending[3] != 65533 {
		t.Fatalf("initial backfill %v", s.st.Pending)
	}
	s.st.Pending, s.pendingSet = nil, map[uint16]bool{}
	s.trackSeq(1) // 65535 and 0 missing
	if len(s.st.Pending) != 2 || s.st.Pending[0] != 65535 || s.st.Pending[1] != 0 {
		t.Fatalf("pending %v", s.st.Pending)
	}
	s.trackSeq(1)
	if g.counters.DuplicateLive != 1 {
		t.Fatal("duplicate not counted")
	}
	s.trackSeq(20) // 18 missing, only the latest 5 are recoverable
	if g.counters.BlocksLost != 13 || len(s.st.Pending) != 7 || s.st.Pending[2] != 15 {
		t.Fatalf("lost %d pending %v", g.counters.BlocksLost, s.st.Pending)
	}
	s.trackSeq(40000) // backwards by a large step: a Scream! restart
	if g.counters.SequenceResets != 1 || s.st.LastLive != 40000 {
		t.Fatalf("reset not detected: %+v", g.counters)
	}
}

func TestLostBlocksAreReportedAsRuns(t *testing.T) {
	var logs bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	defer slog.SetDefault(prev)

	g, sc := testScream(0)
	for _, s := range []uint16{65533, 65534, 65535, 0, 1, 7, 8} {
		sc.pendingSet[s] = true
		sc.st.Pending = append(sc.st.Pending, s)
	}
	for _, s := range []uint16{65533, 65534, 65535, 0, 1} {
		sc.donePending(s, true)
	}
	sc.donePending(7, false) // recovered: ends the run
	sc.donePending(8, true)  // the queue is now empty: reported at once

	out := logs.String()
	if g.counters.BlocksLost != 6 || strings.Count(out, "level=WARN") != 2 {
		t.Fatalf("lost %d, log:\n%s", g.counters.BlocksLost, out)
	}
	if !strings.Contains(out, "blocks=5 from=65533 to=1") || !strings.Contains(out, "block lost, Scream! no longer holds it\" source=scream seq=8") {
		t.Fatalf("log:\n%s", out)
	}
}

func waitFor(t *testing.T, ok func() bool) {
	t.Helper()
	deadline := time.Now().Add(20 * time.Second)
	for time.Now().Before(deadline) {
		if ok() {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("timed out")
}

// fakeDevice serves a gateway's desired state as the device service does, with the version as the ETag.
type fakeDevice struct {
	mu    sync.Mutex
	ds    wire.GatewayDesiredState
	reads int
}

func (f *fakeDevice) set(ds wire.GatewayDesiredState) {
	f.mu.Lock()
	f.ds = ds
	f.mu.Unlock()
}

func (f *fakeDevice) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.reads++
	etag := `"` + f.ds.Version + `"`
	w.Header().Set("ETag", etag)
	if r.Header.Get("If-None-Match") == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	json.NewEncoder(w).Encode(f.ds)
}

func desired(id, canary string, streams ...wire.GatewayStream) wire.GatewayDesiredState {
	ds := wire.GatewayDesiredState{GatewayID: id, CanarySID: canary,
		Sources: []wire.GatewaySource{{ID: "scream", Kind: KindScream, Streams: streams}}}
	ds.Version = fmt.Sprintf("v%d", len(streams))
	return ds
}

// platform serves ingest, and the device service's status and desired-state endpoints.
func platform(t *testing.T, ing *fakeIngest, dev *fakeDevice) *httptest.Server {
	mux := http.NewServeMux()
	mux.Handle("POST /v1/waveforms:upload", ing)
	mux.Handle("GET /v1/gateways/{id}/desired-state", dev)
	mux.HandleFunc("POST /v1/gateways/{id}/status", func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusNoContent) })
	hs := httptest.NewServer(mux)
	t.Cleanup(hs.Close)
	return hs
}

func testConfig(t *testing.T, id, screamAddr, platformURL string) Config {
	return Config{
		GatewayID:    id,
		Sources:      []Source{{ID: "scream", Kind: KindScream, Addr: screamAddr}},
		DataDir:      t.TempDir(),
		IngestURL:    platformURL,
		FleetURL:     platformURL,
		Token:        "tok",
		DesiredPoll:  50 * time.Millisecond,
		DrainTimeout: 5 * time.Second,
	}
}

// A stream mapped in the registry while the gateway runs is applied without a restart, and the blocks kept while it
// was unmapped are delivered. The desired state is kept for the next start.
func TestMappingChangesLive(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := scream.NewServer("sim", 10000, 100)
	go srv.Serve(ln)
	defer ln.Close()

	ing := &fakeIngest{records: map[string]map[int64][]int32{}}
	a := wire.GatewayStream{SystemID: "OBSV01", StreamID: "ST01Z2", SID: "FDSN:XX_ST01_00_H_H_Z"}
	b := wire.GatewayStream{SystemID: "OBSV02", StreamID: "ST02Z2", SID: "FDSN:XX_ST02_00_H_H_Z"}
	dev := &fakeDevice{ds: desired("gwlive", "", a)}
	hs := platform(t, ing, dev)
	cfg := testConfig(t, "gwlive", ln.Addr().String(), hs.URL)
	cfg.NoInitialBackfill = true

	g, err := open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- run(ctx, g) }()
	waitFor(t, func() bool { return srv.LiveClients() > 0 && g.status().DesiredVersion == "v1" })

	t0 := time.Now().UTC().Truncate(time.Second).Add(-time.Hour)
	publish := func(from, n int) {
		for i := from; i < from+n; i++ {
			start := t0.Add(time.Duration(i) * time.Second)
			for _, s := range []wire.GatewayStream{a, b} {
				blk, _ := gcf.EncodeData(s.SystemID, s.StreamID, start, 100, scream.SynthBlock(s.SystemID, s.StreamID, int64(i)*100, 100))
				srv.Publish(blk)
			}
		}
	}
	publish(0, 20)
	waitFor(t, func() bool { st := g.status(); return st.Counters.UnmappedBlocks == 20 && len(st.Unmapped) == 1 })

	dev.set(desired("gwlive", "", a, b))
	waitFor(t, func() bool { return g.status().DesiredVersion == "v2" })
	publish(20, 5)
	waitFor(t, func() bool {
		ing.mu.Lock()
		defer ing.mu.Unlock()
		return len(ing.records[b.SID]) == 25 && len(ing.records[a.SID]) == 25
	})
	if st := g.status(); len(st.Unmapped) != 0 || st.Sources[0].Mapped != 2 {
		t.Fatalf("after mapping: unmapped %v, sources %+v", st.Unmapped, st.Sources)
	}
	cancel()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	var kept wire.GatewayDesiredState
	data, _ := os.ReadFile(filepath.Join(cfg.DataDir, desiredFile))
	if json.Unmarshal(data, &kept); kept.Version != "v2" {
		t.Fatalf("desired state kept: %s", data)
	}
}

func TestApplyRefusesABadDesiredState(t *testing.T) {
	cfg := testConfig(t, "gwbad", "127.0.0.1:1", "http://127.0.0.1:1")
	g, err := open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer g.close()
	good := desired("gwbad", "", wire.GatewayStream{SystemID: "A", StreamID: "B", SID: "FDSN:XX_ST01_00_H_H_Z"})
	if err := g.apply(good); err != nil {
		t.Fatal(err)
	}
	for _, ds := range []wire.GatewayDesiredState{
		desired("other", ""),
		desired("gwbad", "", wire.GatewayStream{SystemID: "A", StreamID: "C", SID: "ST01.HHZ"}),
		desired("gwbad", "XX.GWB"),
	} {
		if err := g.apply(ds); err == nil {
			t.Errorf("applied %+v", ds)
		}
	}
	if g.status().DesiredVersion != good.Version {
		t.Fatal("a refused desired state replaced the running one")
	}
	unknown := desired("gwbad", "")
	unknown.Sources = append(unknown.Sources, wire.GatewaySource{ID: "seedlink-1", Kind: "seedlink"})
	if err := g.apply(unknown); err != nil {
		t.Fatal(err)
	}
	for _, c := range g.status().Conditions {
		if c.Type == "DesiredStateApplied" && (c.Status || c.Reason != "UnknownSource") {
			t.Fatalf("condition: %+v", c)
		}
	}
}

func TestSourcesInTheFile(t *testing.T) {
	for _, c := range []struct {
		sources []Source
		ok      bool
	}{
		{[]Source{{ID: "scream", Kind: KindScream, Addr: "h:1567"}}, true},
		{[]Source{{ID: "a", Kind: KindScream, Addr: "h:1"}, {ID: "b", Kind: KindScream, Addr: "h:2"}, {ID: "sl", Kind: KindSeedLink, Addr: "h:18000"}}, true},
		{nil, false},
		{[]Source{{ID: "scream", Kind: KindScream}}, false},
		{[]Source{{ID: "x", Kind: "earthworm", Addr: "h:1"}}, false},
		{[]Source{{ID: "a", Kind: KindScream, Addr: "h:1"}, {ID: "a", Kind: KindScream, Addr: "h:2"}}, false},
	} {
		if err := checkSources(c.sources); (err == nil) != c.ok {
			t.Errorf("%+v: %v", c.sources, err)
		}
	}
}
