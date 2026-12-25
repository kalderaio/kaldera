package qc

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"
)

func backfillStores(t *testing.T) map[string]BackfillStore {
	out := map[string]BackfillStore{"memory": &MemoryBackfills{}}
	u := os.Getenv("TEST_POSTGRES_URL")
	if u == "" {
		return out
	}
	ctx := context.Background()
	pool, err := Schema().Open(ctx, u, "auto")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if _, err := pool.Exec(ctx, "DELETE FROM qc_psd_backfill"); err != nil {
		t.Fatal(err)
	}
	out["postgres"] = &PGBackfills{Pool: pool}
	return out
}

func TestBackfillStores(t *testing.T) {
	ctx := context.Background()
	to := time.Date(2026, 3, 2, 0, 0, 0, 0, time.UTC)
	for name, s := range backfillStores(t) {
		t.Run(name, func(t *testing.T) {
			j, err := s.Create(ctx, BackfillJob{Days: 2, From: to.Add(-48 * time.Hour), To: to, RequestedBy: "user:op@x.test"})
			if err != nil || j.ID == 0 || j.State != BackfillQueued {
				t.Fatalf("%+v %v", j, err)
			}
			if _, err := s.Create(ctx, BackfillJob{Days: 1, From: to, To: to, RequestedBy: "user:op@x.test"}); !errors.Is(err, ErrBackfillActive) {
				t.Fatalf("second active job: %v", err)
			}
			at := to.Add(time.Hour)
			j.State, j.StartedAt, j.Channels, j.Cursor, j.CursorAt, j.Segments = BackfillRunning, &at, 3, "FDSN:XX_A__H_H_Z", &at, 12
			if ok, err := s.Save(ctx, j); !ok || err != nil {
				t.Fatalf("save: %v %v", ok, err)
			}
			a, err := s.Active(ctx)
			if err != nil || a == nil || a.Cursor != j.Cursor || a.Segments != 12 || a.RequestedBy != "user:op@x.test" || !a.CursorAt.Equal(at) {
				t.Fatalf("%+v %v", a, err)
			}
			if ok, _ := s.Cancel(ctx, j.ID, at); !ok {
				t.Fatal("cancel")
			}
			if ok, _ := s.Save(ctx, j); ok {
				t.Fatal("a cancelled job took progress")
			}
			if a, _ := s.Active(ctx); a != nil {
				t.Fatalf("still active: %+v", a)
			}
			next, err := s.Create(ctx, BackfillJob{Days: 1, From: to.Add(-24 * time.Hour), To: to, RequestedBy: "user:op@x.test"})
			if err != nil {
				t.Fatal(err)
			}
			recent, err := s.Recent(ctx, 10)
			if err != nil || len(recent) != 2 || recent[0].ID != next.ID || recent[1].State != BackfillCancelled {
				t.Fatalf("%+v %v", recent, err)
			}
		})
	}
}
