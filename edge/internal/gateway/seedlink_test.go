package gateway

import (
	"context"
	"encoding/json"
	"net"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/edge/internal/scream"
	"github.com/openkaldera/kaldera/edge/internal/seedlink"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

// slRecord is one second of a synthetic 100 Hz stream as a 512-byte miniSEED 2.4 Steim-2 record.
func slRecord(t *testing.T, n, s, l, c string, start time.Time, i int) []byte {
	t.Helper()
	sid, err := mseed3.SID(n, s, l, c)
	if err != nil {
		t.Fatal(err)
	}
	recs, _, err := mseed3.EncodeV2(&mseed3.Record{SID: sid, Start: start, SampleRate: 100, Samples: scream.SynthBlock(s, c, int64(i)*100, 100)}, seedlink.RecordLen, 1)
	if err != nil || len(recs) != 1 {
		t.Fatalf("encode: %v (%d records)", err, len(recs))
	}
	return recs[0]
}

func slDesired(version string, sel []string, streams ...wire.GatewayStream) wire.GatewayDesiredState {
	return wire.GatewayDesiredState{GatewayID: "gwsl", Version: version, Sources: []wire.GatewaySource{{
		ID: "office-sl", Kind: KindSeedLink, Streams: streams,
		SeedLink: &wire.GatewaySeedLink{Stations: []string{"XX_SLA"}, Select: sel},
	}}}
}

func slSource(st Status) SourceStatus {
	for _, s := range st.Sources {
		if s.ID == "office-sl" {
			return s
		}
	}
	return SourceStatus{}
}

// A SeedLink source delivers a station's records; across a dropped connection and a gateway restart it resumes after
// the last record stored (also across the 24-bit wrap), a jump in the sequence is counted as lost, and an unmapped
// stream goes to discovery until it is mapped.
func TestSeedLinkSource(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := seedlink.NewServer("slsim", 1000)
	srv.SetNext("XX", "SLA", seedlink.SeqModulus-3)
	go srv.Serve(ln)
	defer ln.Close()

	z := wire.GatewayStream{Network: "XX", Station: "SLA", Location: "00", Channel: "HHZ", SID: "FDSN:XX_SLA_00_H_H_Z"}
	nn := wire.GatewayStream{Network: "XX", Station: "SLA", Location: "00", Channel: "HHN", SID: "FDSN:XX_SLA_00_H_H_N"}
	ing := &fakeIngest{records: map[string]map[int64][]int32{}}
	dev := &fakeDevice{ds: slDesired("v1", nil, z)}
	hs := platform(t, ing, dev)
	cfg := Config{
		GatewayID: "gwsl", Sources: []Source{{ID: "office-sl", Kind: KindSeedLink, Addr: ln.Addr().String()}},
		DataDir: t.TempDir(), IngestURL: hs.URL, FleetURL: hs.URL, Token: "tok",
		DesiredPoll: 50 * time.Millisecond, DrainTimeout: 5 * time.Second,
	}
	start := func() (*Gateway, func()) {
		g, err := open(cfg)
		if err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithCancel(context.Background())
		done := make(chan error, 1)
		go func() { done <- run(ctx, g) }()
		return g, func() {
			cancel()
			if err := <-done; err != nil {
				t.Fatal(err)
			}
		}
	}
	got := func(sid string) int {
		ing.mu.Lock()
		defer ing.mu.Unlock()
		return len(ing.records[sid])
	}
	t0 := time.Now().UTC().Truncate(time.Second).Add(-time.Hour)
	next := 0
	publish := func(n int, chans ...string) {
		for k := 0; k < n; k++ {
			for _, c := range chans {
				if _, err := srv.Publish(slRecord(t, "XX", "SLA", "00", c, t0.Add(time.Duration(next)*time.Second), next)); err != nil {
					t.Fatal(err)
				}
			}
			next++
		}
	}

	g, stop := start()
	waitFor(t, func() bool { return srv.Clients() > 0 })
	publish(2, "HHZ", "HHN")
	waitFor(t, func() bool { return got(z.SID) == 2 && len(g.status().Unmapped) == 1 })
	if d := g.discovery(); len(d.Sources) != 1 || len(d.Sources[0].Streams) != 1 || d.Sources[0].Streams[0].Channel != "HHN" {
		t.Fatalf("discovery: %+v", d)
	}
	rec := httptest.NewRecorder()
	g.handler().ServeHTTP(rec, httptest.NewRequest("GET", "/v1/status", nil))
	var st Status
	if json.Unmarshal(rec.Body.Bytes(), &st); !slSource(st).Connected || len(slSource(st).Stations) != 1 {
		t.Fatalf("status: %s", rec.Body)
	}

	srv.DropClients()
	publish(3, "HHZ")
	waitFor(t, func() bool { return got(z.SID) == 5 })
	srv.Skip("XX", "SLA", 4)
	publish(1, "HHZ")
	waitFor(t, func() bool { return got(z.SID) == 6 })
	if s := slSource(g.status()); s.Gaps != 1 || s.Lost != 4 || s.Packets != 8 {
		t.Fatalf("after the gap: %+v", s)
	}

	dev.set(slDesired("v2", nil, z, nn))
	waitFor(t, func() bool { return got(nn.SID) == 2 && len(g.status().Unmapped) == 0 })
	stop()

	var kept state
	data, _ := os.ReadFile(filepath.Join(cfg.DataDir, stateFile))
	if json.Unmarshal(data, &kept); kept.SeedLink["office-sl"]["XX_SLA"] != 8 {
		t.Fatalf("state: %s", data)
	}

	publish(2, "HHZ")
	g2, stop2 := start()
	waitFor(t, func() bool { return got(z.SID) == 8 })
	time.Sleep(200 * time.Millisecond)
	if c := g2.status().Counters; c.PacketsLive != 2 || c.DuplicateLive != 0 || c.GapsDetected != 0 {
		t.Fatalf("after the restart: %+v", c)
	}
	stop2()
}

func TestSeedLinkSourceNotConfigured(t *testing.T) {
	cfg := Config{GatewayID: "gwsl", Sources: []Source{{ID: "office-sl", Kind: KindSeedLink, Addr: "127.0.0.1:1"}},
		DataDir: t.TempDir(), IngestURL: "http://127.0.0.1:1"}
	g, err := open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer g.close()
	bad := slDesired("v1", nil)
	bad.Sources[0].SeedLink = nil
	if err := g.apply(bad); err == nil {
		t.Fatal("a seedlink source without stations was applied")
	}
	if err := g.apply(slDesired("v2", nil)); err != nil {
		t.Fatal(err)
	}
	if req := g.byID["office-sl"].(*seedlinkSource).request(); len(req) != 1 || req[0].Next != -1 || req[0].Key() != "XX_SLA" {
		t.Fatalf("request: %+v", req)
	}
}

// With selectors, the packets not selected leave jumps in a station's sequence: they are not gaps. Data that does not
// continue in time across a reconnect is.
func TestSeedLinkGapsWithSelectors(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := seedlink.NewServer("slsim", 1000)
	go srv.Serve(ln)
	defer ln.Close()
	z := wire.GatewayStream{Network: "XX", Station: "SLA", Location: "00", Channel: "HHZ", SID: "FDSN:XX_SLA_00_H_H_Z"}
	ing := &fakeIngest{records: map[string]map[int64][]int32{}}
	hs := platform(t, ing, &fakeDevice{ds: slDesired("v1", []string{"00HHZ"}, z)})
	cfg := Config{GatewayID: "gwsl", Sources: []Source{{ID: "office-sl", Kind: KindSeedLink, Addr: ln.Addr().String()}},
		DataDir: t.TempDir(), IngestURL: hs.URL, FleetURL: hs.URL, Token: "tok", DesiredPoll: 50 * time.Millisecond}
	g, err := open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- run(ctx, g) }()
	waitFor(t, func() bool { return srv.Clients() > 0 })
	t0 := time.Now().UTC().Truncate(time.Second).Add(-time.Hour)
	pub := func(c string, i int) {
		if _, err := srv.Publish(slRecord(t, "XX", "SLA", "00", c, t0.Add(time.Duration(i)*time.Second), i)); err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < 3; i++ {
		pub("HHZ", i)
		pub("HHN", i)
	}
	waitFor(t, func() bool { return slSource(g.status()).Packets == 3 })
	if s := slSource(g.status()); s.Gaps != 0 {
		t.Fatalf("jumps from unselected packets counted as gaps: %+v", s)
	}
	srv.DropClients()
	waitFor(t, func() bool { return srv.Clients() == 0 })
	srv.Skip("XX", "SLA", 2) // HHZ and HHN of second 3, lost while the gateway was away
	pub("HHZ", 4)
	// The packet is counted when it is stored and the gap just after, so wait for both.
	waitFor(t, func() bool { s := slSource(g.status()); return s.Packets == 4 && s.Gaps > 0 })
	if s := slSource(g.status()); s.Gaps != 1 {
		t.Fatalf("a break in time after the reconnect counted more than once: %+v", s)
	}
	cancel()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}
