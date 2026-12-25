package health

import (
	"context"
	"net/http"
	"os"
	"testing"
	"time"
)

func TestHeartbeatBuilds(t *testing.T) {
	now := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)
	hs := []Heartbeat{
		{Service: "rsam", Instance: "rsam-old", Release: "1.3.0", StartedAt: now.Add(-48 * time.Hour), HeardAt: now.Add(-10 * time.Second)},
		{Service: "rsam", Instance: "rsam-new", Release: "1.4.0", StartedAt: now.Add(-time.Minute), HeardAt: now.Add(-5 * time.Second)},
		{Service: "rsam", Instance: "rsam-gone", Release: "1.5.0", StartedAt: now.Add(-30 * time.Second), HeardAt: now.Add(-3 * time.Minute)},
		{Service: "detector", Instance: "d-1", Release: "1.3.0", StartedAt: now.Add(-time.Hour), HeardAt: now.Add(-10 * time.Minute)},
		{Service: "detector", Instance: "d-2", Release: "1.4.0", StartedAt: now.Add(-2 * time.Hour), HeardAt: now.Add(-5 * time.Minute)},
	}
	got := heartbeatBuilds(hs, now)
	if b := got["rsam"]; !b.Answered || b.Release != "1.4.0" {
		t.Errorf("rsam: the newest instance heard recently, got %+v", b)
	}
	if b := got["detector"]; b.Answered || b.Release != "1.4.0" || !b.ReadAt.Equal(now.Add(-5*time.Minute)) {
		t.Errorf("detector: the instance heard last, not answering, got %+v", b)
	}
}

func TestCollectMergesHeartbeats(t *testing.T) {
	now := time.Now().UTC()
	beats := &MemoryHeartbeats{}
	_ = beats.Put(context.Background(), Heartbeat{Service: "rsam", Instance: "a", Release: "1.4.0", Commit: "abc", StartedAt: now, HeardAt: now})
	_ = beats.Put(context.Background(), Heartbeat{Service: "detector", Instance: "b", Release: "1.4.0", StartedAt: now, HeardAt: now.Add(-time.Hour)})
	c := &Collector{HTTP: http.DefaultClient, Heartbeats: beats,
		Wiring: Wiring{Registered: map[string]string{"rsam": "applications", "detector": "applications", "mlpicker": "applications"}}}
	s := c.Collect(context.Background(), now)
	v := Versions(now, s.Builds, s.Layers)
	states := map[string]string{}
	for _, sv := range v.Services {
		states[sv.Service] = sv.State
	}
	if states["rsam"] != VersionCurrent || states["detector"] != VersionUnreachable || states["mlpicker"] != VersionUnknown {
		t.Fatalf("states %v", states)
	}
	if s.Versions["rsam"] != "1.4.0" || s.Versions["detector"] != "" {
		t.Fatalf("releases for skew %v", s.Versions)
	}
}

func TestPGHeartbeats(t *testing.T) {
	u := os.Getenv("TEST_POSTGRES_URL")
	if u == "" {
		t.Skip("TEST_POSTGRES_URL not set")
	}
	ctx := context.Background()
	pool, err := Schema().Open(ctx, u, "auto")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if _, err := pool.Exec(ctx, `DELETE FROM health_heartbeats`); err != nil {
		t.Fatal(err)
	}
	s := &PGHeartbeats{Pool: pool}
	now := time.Now().UTC().Truncate(time.Microsecond)
	for _, h := range []Heartbeat{
		{Service: "rsam", Instance: "old", Release: "1.3.0", StartedAt: now.Add(-50 * time.Hour), HeardAt: now.Add(-25 * time.Hour)},
		{Service: "rsam", Instance: "a", Release: "1.3.0", StartedAt: now, HeardAt: now.Add(-time.Second)},
		{Service: "rsam", Instance: "a", Release: "1.4.0", Commit: "abc", StartedAt: now, HeardAt: now},
	} {
		if err := s.Put(ctx, h); err != nil {
			t.Fatal(err)
		}
	}
	hs, err := s.List(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(hs) != 1 || hs[0].Instance != "a" || hs[0].Release != "1.4.0" || hs[0].Commit != "abc" || !hs[0].HeardAt.Equal(now) {
		t.Fatalf("kept %+v", hs)
	}
}
