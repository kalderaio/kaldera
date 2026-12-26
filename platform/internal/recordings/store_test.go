package recordings

import (
	"context"
	"fmt"
	"math/rand/v2"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/openkaldera/kaldera/platform/internal/live"
)

func TestMemoryStore(t *testing.T) { storeContract(t, NewMemory()) }

func TestPGStore(t *testing.T) {
	url := os.Getenv("TEST_POSTGRES_URL")
	if url == "" {
		t.Skip("TEST_POSTGRES_URL not set")
	}
	ctx := context.Background()
	schema := fmt.Sprintf("rectest_%d", rand.Uint32())
	admin, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close()
	if _, err := admin.Exec(ctx, "CREATE SCHEMA "+schema); err != nil {
		t.Fatal(err)
	}
	defer admin.Exec(context.Background(), "DROP SCHEMA "+schema+" CASCADE")
	sep := "?"
	if strings.Contains(url, "?") {
		sep = "&"
	}
	pg, err := live.OpenPG(ctx, url+sep+"search_path="+schema, "auto")
	if err != nil {
		t.Fatal(err)
	}
	storeContract(t, PG{DB: pg.Pool()})
}

func storeContract(t *testing.T, s Store) {
	ctx := context.Background()
	now := t0.Truncate(time.Millisecond)

	if err := s.PutOverride(ctx, Override{SID: camSID, DeleteAfterDays: ptr(60), UpdatedBy: "o", UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	os, err := s.Overrides(ctx)
	if err != nil || len(os) != 1 || *os[0].DeleteAfterDays != 60 || os[0].ColdAfterDays != nil {
		t.Fatalf("%+v %v", os, err)
	}
	if ok, _ := s.DeleteOverride(ctx, camSID); !ok {
		t.Fatal("override not deleted")
	}

	if rs, err := s.Rules(ctx); err != nil || len(rs.Rules) != 0 {
		t.Fatalf("%+v %v", rs, err)
	}
	want := RuleSet{Rules: []Rule{{ID: "r1", Enabled: true, Volcano: "volcano1", SIDs: []string{camSID}, Source: "seismic", PostSeconds: 60}}, UpdatedBy: "o", UpdatedAt: now}
	if err := s.PutRules(ctx, want); err != nil {
		t.Fatal(err)
	}
	if rs, _ := s.Rules(ctx); len(rs.Rules) != 1 || rs.Rules[0].Volcano != "volcano1" || rs.UpdatedBy != "o" {
		t.Fatalf("%+v", rs)
	}

	c := Clip{ID: "c1", SID: camSID, From: now, To: now.Add(time.Minute), Reason: "event", Ref: "ev1", Keep: true, RequestedBy: "rule:r1",
		RequestedAt: now, State: ClipQueued, UpdatedAt: now}
	if _, isNew, err := s.AddClip(ctx, c); err != nil || !isNew {
		t.Fatalf("%v %v", isNew, err)
	}
	dup := c
	dup.ID = "c2"
	if got, isNew, err := s.AddClip(ctx, dup); err != nil || isNew || got.ID != "c1" {
		t.Fatalf("%+v %v %v", got, isNew, err)
	}
	c.State, c.StationID, c.Sent = ClipDone, "STN02", 3
	if err := s.PutClip(ctx, c); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.Clip(ctx, "c1"); got.State != ClipDone || got.StationID != "STN02" || got.Sent != 3 {
		t.Fatalf("%+v", got)
	}
	if cs, _ := s.Clips(ctx, ClipQuery{States: []string{ClipQueued}}); len(cs) != 0 {
		t.Fatalf("%+v", cs)
	}
	for _, q := range []struct {
		from, to time.Duration
		want     int
	}{{-time.Minute, 0, 0}, {-time.Minute, time.Second, 1}, {59 * time.Second, time.Hour, 1}, {time.Minute, time.Hour, 0}} {
		if cs, err := s.Clips(ctx, ClipQuery{From: now.Add(q.from), To: now.Add(q.to)}); err != nil || len(cs) != q.want {
			t.Fatalf("%+v: %+v %v", q, cs, err)
		}
	}
	if ws, _ := s.KeptWindows(ctx, camSID); len(ws) != 1 || !ws[0].From.Equal(now) {
		t.Fatalf("%+v", ws)
	}
	if _, err := s.Clip(ctx, "nope"); err != ErrNotFound {
		t.Fatalf("%v", err)
	}

	d := Deletion{SID: camSID, SHA256: strings.Repeat("a", 64), Key: "k", Start: now, Size: 9, Class: ClassClip, Action: "delete",
		State: "pending", DueAt: now.Add(time.Hour), DecidedAt: now, By: "retention", Reason: "old"}
	if added, err := s.AddDeletion(ctx, d); err != nil || !added {
		t.Fatalf("%v %v", added, err)
	}
	if added, _ := s.AddDeletion(ctx, d); added {
		t.Fatal("scheduled twice")
	}
	if due, _ := s.DueDeletions(ctx, now, 10); len(due) != 0 {
		t.Fatalf("due early: %+v", due)
	}
	due, err := s.DueDeletions(ctx, now.Add(2*time.Hour), 10)
	if err != nil || len(due) != 1 {
		t.Fatalf("%+v %v", due, err)
	}
	done := now.Add(2 * time.Hour)
	due[0].State, due[0].DoneAt = "done", &done
	if err := s.PutDeletion(ctx, due[0]); err != nil {
		t.Fatal(err)
	}
	if ds, _ := s.Deletions(ctx, "done", 10); len(ds) != 1 || ds[0].DoneAt == nil {
		t.Fatalf("%+v", ds)
	}

	if m, _ := s.Mark(ctx, camSID, "delete"); !m.IsZero() {
		t.Fatal("mark set")
	}
	s.SetMark(ctx, camSID, "delete", now)
	if m, _ := s.Mark(ctx, camSID, "delete"); !m.Equal(now) {
		t.Fatalf("%v", m)
	}

	ran, err := s.Exclusive(ctx, "x", func(ctx context.Context) error {
		inner, _ := s.Exclusive(ctx, "x", func(context.Context) error { return nil })
		if inner {
			t.Error("ran twice at once")
		}
		return nil
	})
	if !ran || err != nil {
		t.Fatalf("%v %v", ran, err)
	}
}
