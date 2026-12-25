package assistant

import (
	"context"
	"testing"
	"time"
)

func TestRetention(t *testing.T) {
	ctx := context.Background()
	store := testStore(t)
	now := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)
	add := func(id string, at time.Time, status string) {
		if err := store.CreateConversation(ctx, Conversation{ID: id, Owner: "user:a", CreatedAt: at, UpdatedAt: at}); err != nil {
			t.Fatal(err)
		}
		tr := TurnRow{ID: "t-" + id, Conversation: id, Owner: "user:" + id, Question: "q", Status: "running", Provider: "replay", CreatedAt: at}
		if err := store.StartTurn(ctx, tr, at.Add(-time.Hour)); err != nil {
			t.Fatal(err)
		}
		if status != "running" {
			fin := at
			tr.Status, tr.Stop, tr.FinishedAt, tr.Blocks, tr.Citations = status, stopEndTurn, &fin, []byte(`[]`), []byte(`[]`)
			tr.Tools = []toolRecord{{Call: "c1", Tool: "events_list_events", Input: []byte(`{}`), OK: true, Data: []byte(`{"a":1}`), At: at}}
			if err := store.FinishTurn(ctx, tr, UsageRow{Day: day(at), Person: "user:" + id, Provider: "replay", Turn: tr.ID, Turns: 1, Usage: small}); err != nil {
				t.Fatal(err)
			}
		}
	}
	add("old", now.AddDate(0, 0, -400), "finished")
	add("recent", now.AddDate(0, 0, -10), "finished")
	add("lost", now.Add(-time.Hour), "running")

	// Kept forever: nothing goes but the lost turn's state.
	got, err := store.Sweep(ctx, now, Retention{}, now.Add(-staleAfter))
	if err != nil {
		t.Fatal(err)
	}
	if got.Conversations != 0 || got.Usage != 0 || got.Stale != 1 {
		t.Errorf("forever: %+v", got)
	}
	if tr, _ := store.Turn(ctx, "t-lost"); tr.Status != "failed" {
		t.Errorf("lost turn %s", tr.Status)
	}

	got, err = store.Sweep(ctx, now, Retention{ConversationsDays: 365}, now.Add(-staleAfter))
	if err != nil {
		t.Fatal(err)
	}
	if got.Conversations != 1 || got.Usage != 0 {
		t.Errorf("365 days: %+v", got)
	}
	if _, err := store.Conversation(ctx, "old"); err != ErrNotFound {
		t.Errorf("old conversation: %v", err)
	}
	if _, err := store.Turn(ctx, "t-old"); err != ErrNotFound {
		t.Errorf("old turn: %v", err)
	}
	if _, err := store.Conversation(ctx, "recent"); err != nil {
		t.Errorf("recent conversation: %v", err)
	}
	rows, _ := store.Usage(ctx, now.AddDate(-2, 0, 0), now, "day")
	if len(rows) != 2 {
		t.Errorf("usage outlives its conversation: %d rows", len(rows))
	}

	got, _ = store.Sweep(ctx, now, Retention{ConversationsDays: 365, UsageDays: 30}, now.Add(-staleAfter))
	if got.Usage != 1 {
		t.Errorf("30 days of usage: %+v", got)
	}
}

func TestRetentionRunsOnOneReplica(t *testing.T) {
	store := testStore(t)
	ctx := context.Background()
	started, release := make(chan struct{}), make(chan struct{})
	done := make(chan bool)
	go func() {
		ran, _ := store.Exclusive(ctx, "retention", func(context.Context) error {
			close(started)
			<-release
			return nil
		})
		done <- ran
	}()
	<-started
	if ran, err := store.Exclusive(ctx, "retention", func(context.Context) error { return nil }); ran || err != nil {
		t.Errorf("a second replica ran too: %v %v", ran, err)
	}
	close(release)
	if !<-done {
		t.Error("the first did not run")
	}
	if ran, _ := store.Exclusive(ctx, "retention", func(context.Context) error { return nil }); !ran {
		t.Error("the lock was not released")
	}
}

// The service's pass reads retention from the settings.
func TestServiceSweepUsesSettings(t *testing.T) {
	fx := newFixture(t)
	old := fx.clock.AddDate(0, 0, -40)
	if err := fx.store.CreateConversation(context.Background(), Conversation{ID: "c-old", Owner: "user:" + analyst, CreatedAt: old, UpdatedAt: old}); err != nil {
		t.Fatal(err)
	}
	fx.svc.sweep(context.Background())
	if _, err := fx.store.Conversation(context.Background(), "c-old"); err != nil {
		t.Fatalf("365 days by default: %v", err)
	}
	fx.settings(func(s *Settings) { s.Retention.ConversationsDays = 30 })
	fx.svc.sweep(context.Background())
	if _, err := fx.store.Conversation(context.Background(), "c-old"); err != ErrNotFound {
		t.Errorf("30 days: %v", err)
	}
}
