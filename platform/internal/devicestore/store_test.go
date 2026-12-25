package devicestore

import (
	"context"
	"encoding/json"
	"fmt"
	"math/rand/v2"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

// contract runs the same checks against every Store.
func contract(t *testing.T, s Store) {
	ctx := context.Background()
	if _, ok, err := s.Desired(ctx, "ST01"); ok || err != nil {
		t.Fatalf("empty store returned desired state: %v %v", ok, err)
	}
	var mu sync.Mutex
	var versions []int64
	var wg sync.WaitGroup
	for i := 0; i < 20; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			ds, err := s.PutDesired(ctx, "ST01", wire.DesiredState{SampleIntervalMS: 100 + i})
			if err != nil {
				t.Error(err)
				return
			}
			mu.Lock()
			versions = append(versions, ds.Version)
			mu.Unlock()
		}(i)
	}
	wg.Wait()
	sort.Slice(versions, func(i, j int) bool { return versions[i] < versions[j] })
	for i, v := range versions {
		if v != int64(i+1) {
			t.Fatalf("versions %v: concurrent updates must get 1..20 exactly once", versions)
		}
	}
	got, ok, err := s.Desired(ctx, "ST01")
	if !ok || err != nil || got.Version != 20 || got.StationID != "ST01" {
		t.Fatalf("desired %+v %v %v", got, ok, err)
	}
	all, _ := s.AllDesired(ctx)
	if len(all) != 1 || all["ST01"].Version != 20 {
		t.Fatalf("all %+v", all)
	}

	now := time.Now().UTC().Truncate(time.Microsecond)
	s.PutHeartbeat(ctx, "ST01", Heartbeat{LastSeen: now, PendingBytes: 5, AgentVersion: "2"})
	s.PutHeartbeat(ctx, "ST01", Heartbeat{LastSeen: now.Add(-time.Minute), AgentVersion: "1"}) // late
	hb, _ := s.Heartbeats(ctx)
	if hb["ST01"].AgentVersion != "2" || !hb["ST01"].LastSeen.Equal(now) {
		t.Fatalf("a late heartbeat overwrote a newer one: %+v", hb)
	}

	upd := &wire.UpdateStatus{Target: "0.2.0", State: "trial", Since: now}
	s.PutHeartbeat(ctx, "ST01", Heartbeat{LastSeen: now.Add(time.Second), AgentVersion: "0.2.0", Platform: "linux-arm64", Update: upd})
	hb, _ = s.Heartbeats(ctx)
	if b := hb["ST01"]; b.Platform != "linux-arm64" || b.Update == nil || b.Update.State != "trial" || !b.Update.Since.Equal(now) {
		t.Fatalf("platform and update not kept: %+v", b)
	}

	a := &wire.AgentRelease{Version: "0.2.0", Platform: "linux-arm64", SHA256: "ab", Size: 3, Signature: "c2ln", URL: "/v1/releases/0.2.0/linux-arm64"}
	def := wire.DesiredState{SampleIntervalMS: 1000, Channels: []wire.Channel{{ID: "x", Unit: "m"}}}
	ds, err := s.PutAgent(ctx, "ST02", a, def)
	if err != nil || ds.Version != 1 || ds.Agent == nil || ds.Agent.Version != "0.2.0" || ds.SampleIntervalMS != 1000 || len(ds.Channels) != 1 {
		t.Fatalf("put agent on a new station: %+v %v", ds, err)
	}
	ds, err = s.PutAgent(ctx, "ST01", a, def)
	if err != nil || ds.Version != 21 || ds.Agent == nil || ds.SampleIntervalMS == 1000 {
		t.Fatalf("put agent kept the rest: %+v %v", ds, err)
	}
	ds, err = s.PutAgent(ctx, "ST01", nil, def)
	if err != nil || ds.Version != 22 || ds.Agent != nil {
		t.Fatalf("clear agent: %+v %v", ds, err)
	}
	if got, _, _ := s.Desired(ctx, "ST01"); got.Version != 22 || got.Agent != nil {
		t.Fatalf("after clear %+v", got)
	}

	programs(t, s, now)
	logRequests(t, s, now)
	remoteAccess(t, s, now)

	st := json.RawMessage(`{"gateway_id":"gw-a","counters":{"packets_live":1}}`)
	s.PutGateway(ctx, Gateway{ID: "gw-a", ReceivedAt: now, Status: st})
	s.PutGateway(ctx, Gateway{ID: "gw-a", ReceivedAt: now.Add(-time.Second), Status: json.RawMessage(`{"old":true}`)})
	gs, _ := s.Gateways(ctx)
	if len(gs) != 1 || string(gs[0].Status) == `{"old":true}` {
		t.Fatalf("gateways %+v", gs)
	}
	if err := s.Ping(ctx); err != nil {
		t.Fatal(err)
	}
}

func programs(t *testing.T, s Store, now time.Time) {
	ctx := context.Background()
	spec := func(name, version string) *wire.ProgramSpec {
		return &wire.ProgramSpec{Name: name, Config: map[string]string{"PORT": "502"}, Release: &wire.ProgramRelease{Name: name,
			Version: version, Platform: "any", SHA256: "ab", Size: 3, Signature: "c2ln", URL: "/v1/programs/" + name + "/releases/" + version + "/any"}}
	}
	a := &wire.AgentRelease{Version: "0.3.0", Platform: "linux-arm64", SHA256: "ab", Size: 3, Signature: "c2ln", URL: "/v1/releases/0.3.0/linux-arm64"}
	def := wire.DesiredState{SampleIntervalMS: 1000}
	ds, err := s.PutProgram(ctx, "ST03", "so2", spec("so2", "1.0.0"), def)
	if err != nil || ds.Version != 1 || len(ds.Programs) != 1 || ds.SampleIntervalMS != 1000 {
		t.Fatalf("put program on a new station: %+v %v", ds, err)
	}
	s.PutAgent(ctx, "ST03", a, def)
	// Concurrent changes to different programs are all kept.
	var wg sync.WaitGroup
	for _, n := range []string{"p1", "p2", "p3", "p4", "p5"} {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := s.PutProgram(ctx, "ST03", n, spec(n, "1.0.0"), def); err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	ds, err = s.PutProgram(ctx, "ST03", "so2", spec("so2", "1.1.0"), def)
	if err != nil || ds.Version != 8 || len(ds.Programs) != 6 || ds.Programs[0].Name != "so2" || ds.Programs[0].Release.Version != "1.1.0" ||
		ds.Programs[0].Config["PORT"] != "502" || ds.Agent == nil || ds.Agent.Version != "0.3.0" {
		t.Fatalf("replace in place, keeping the others and the agent: %+v %v", ds, err)
	}
	ds, err = s.PutProgram(ctx, "ST03", "p3", nil, def)
	if err != nil || ds.Version != 9 || len(ds.Programs) != 5 || ds.Agent == nil {
		t.Fatalf("remove: %+v %v", ds, err)
	}
	if got, _, _ := s.Desired(ctx, "ST03"); got.Version != 9 || len(got.Programs) != 5 {
		t.Fatalf("stored %+v", got)
	}
	if ds, _ = s.PutAgent(ctx, "ST03", nil, def); len(ds.Programs) != 5 {
		t.Fatalf("clearing the agent dropped the programs: %+v", ds)
	}

	ps := []wire.ProgramStatus{{Name: "so2", Version: "1.0.0", Target: "1.1.0", Run: "running", Update: "downloading", Restarts: 2, Since: now}}
	s.PutHeartbeat(ctx, "ST03", Heartbeat{LastSeen: now, AgentVersion: "0.3.0", Programs: ps})
	hb, _ := s.Heartbeats(ctx)
	if got := hb["ST03"].Programs; len(got) != 1 || got[0].Target != "1.1.0" || got[0].Restarts != 2 || !got[0].Since.Equal(now) {
		t.Fatalf("heartbeat programs: %+v", got)
	}
	s.PutHeartbeat(ctx, "ST03", Heartbeat{LastSeen: now.Add(time.Second), AgentVersion: "0.3.0"})
	if hb, _ = s.Heartbeats(ctx); hb["ST03"].Programs != nil {
		t.Fatalf("a heartbeat without programs kept the old ones: %+v", hb["ST03"].Programs)
	}
}

func logRequests(t *testing.T, s Store, now time.Time) {
	ctx := context.Background()
	def := wire.DesiredState{SampleIntervalMS: 1000}
	ds, err := s.PutLogs(ctx, "ST04", &wire.LogRequest{Level: "debug", Until: now.Add(time.Hour)}, def)
	if err != nil || ds.Version != 1 || ds.Logs == nil || ds.Logs.Level != "debug" || !ds.Logs.Until.Equal(now.Add(time.Hour)) {
		t.Fatalf("put logs on a new station: %+v %v", ds, err)
	}
	s.PutProgram(ctx, "ST04", "so2", &wire.ProgramSpec{Name: "so2", Release: &wire.ProgramRelease{Name: "so2", Version: "1.0.0"}}, def)
	ds, err = s.PutLogs(ctx, "ST04", nil, def)
	if err != nil || ds.Version != 3 || ds.Logs != nil || len(ds.Programs) != 1 {
		t.Fatalf("clear logs kept the rest: %+v %v", ds, err)
	}
	if got, _, _ := s.Desired(ctx, "ST04"); got.Logs != nil || got.Version != 3 {
		t.Fatalf("stored %+v", got)
	}
}

func remoteAccess(t *testing.T, s Store, now time.Time) {
	ctx := context.Background()
	def := wire.DesiredState{SampleIntervalMS: 1000}
	ra := &wire.RemoteAccessRequest{SessionID: "ag-1", Until: now.Add(time.Hour)}
	ds, err := s.PutRemoteAccess(ctx, "ST05", ra, def)
	if err != nil || ds.Version != 1 || ds.RemoteAccess == nil || ds.RemoteAccess.SessionID != "ag-1" || !ds.RemoteAccess.Until.Equal(ra.Until) {
		t.Fatalf("put remote access on a new station: %+v %v", ds, err)
	}
	s.PutLogs(ctx, "ST05", &wire.LogRequest{Level: "info", Until: now.Add(time.Hour)}, def)
	ds, err = s.PutRemoteAccess(ctx, "ST05", nil, def)
	if err != nil || ds.Version != 3 || ds.RemoteAccess != nil || ds.Logs == nil {
		t.Fatalf("clear remote access kept the rest: %+v %v", ds, err)
	}
	if got, _, _ := s.Desired(ctx, "ST05"); got.RemoteAccess != nil || got.Version != 3 {
		t.Fatalf("stored %+v", got)
	}
	st := &wire.RemoteAccessStatus{State: "connected", SessionID: "ag-1", Until: now.Add(time.Hour)}
	s.PutHeartbeat(ctx, "ST05", Heartbeat{LastSeen: now, AgentVersion: "0.3.0", RemoteAccess: st})
	hb, _ := s.Heartbeats(ctx)
	if got := hb["ST05"].RemoteAccess; got == nil || got.State != "connected" || !got.Until.Equal(st.Until) {
		t.Fatalf("heartbeat remote access: %+v", got)
	}
	s.PutHeartbeat(ctx, "ST05", Heartbeat{LastSeen: now.Add(time.Second), AgentVersion: "0.3.0"})
	if hb, _ = s.Heartbeats(ctx); hb["ST05"].RemoteAccess != nil {
		t.Fatalf("a heartbeat without remote access kept the old status: %+v", hb["ST05"].RemoteAccess)
	}
}

func TestFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "device.json")
	f, err := OpenFile(path)
	if err != nil {
		t.Fatal(err)
	}
	contract(t, f)
	again, _ := OpenFile(path)
	if ds, ok, _ := again.Desired(context.Background(), "ST01"); !ok || ds.Version != 22 {
		t.Fatal("desired state not persisted")
	}
}

func TestPostgres(t *testing.T) {
	url := os.Getenv("TEST_POSTGRES_URL")
	if url == "" {
		t.Skip("TEST_POSTGRES_URL not set")
	}
	ctx := context.Background()
	schema := fmt.Sprintf("devtest_%d", rand.Uint32())
	admin, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close()
	admin.Exec(ctx, "CREATE SCHEMA "+schema)
	defer admin.Exec(context.Background(), "DROP SCHEMA "+schema+" CASCADE")
	p, err := OpenPostgres(ctx, url+"&search_path="+schema, "auto")
	if err != nil {
		t.Fatal(err)
	}
	defer p.Close()
	contract(t, p)
}

func TestMigrationsLint(t *testing.T) {
	if _, err := Migrations(); err != nil {
		t.Fatal(err)
	}
}
