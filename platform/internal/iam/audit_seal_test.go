package iam

import (
	"context"
	"fmt"
	"slices"
	"sync"
	"testing"
	"time"
)

func (s *Service) recheck(t *testing.T) AuditIntegrity {
	t.Helper()
	s.seals.mu.Lock()
	s.seals.last = AuditIntegrity{}
	s.seals.mu.Unlock()
	r, err := s.CheckAudit(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	return r
}

func kinds(r AuditIntegrity) []string {
	out := []string{}
	for _, p := range r.Problems {
		out = append(out, p.Kind)
	}
	return out
}

// asIntruder runs SQL the way someone with the database's owner account could.
func (e *settingsEnv) asIntruder(t *testing.T, sql string, args ...any) {
	t.Helper()
	ctx := context.Background()
	for _, q := range []string{"ALTER TABLE audit_events DISABLE TRIGGER USER", "", "ALTER TABLE audit_events ENABLE TRIGGER USER"} {
		var err error
		if q == "" {
			_, err = e.svc.db.Exec(ctx, sql, args...)
		} else {
			_, err = e.svc.db.Exec(ctx, q)
		}
		if err != nil {
			t.Fatal(sql, err)
		}
	}
}

func sealedEnv(t *testing.T) *settingsEnv {
	e := newSettingsEnv(t)
	for i := range 10 {
		if err := e.svc.audit(context.Background(), e.svc.db, "user:ana@x.test", "user.create", fmt.Sprintf("t%d", i), "x"); err != nil {
			t.Fatal(err)
		}
	}
	if r := e.svc.recheck(t); r.Status != "intact" || r.Entries < 10 || r.Seq != r.Entries || len(r.Seal) != 64 {
		t.Fatalf("a fresh trail: %+v", r)
	}
	return e
}

func TestTheTrailShowsWhatWasDoneToItInTheDatabase(t *testing.T) {
	for _, c := range []struct {
		name, sql string
		kinds     []string
	}{
		{"an entry rewritten", "UPDATE audit_events SET actor = 'someone else' WHERE target = 't4'", []string{"changed"}},
		{"a time moved", "UPDATE audit_events SET at = at - interval '1 hour' WHERE target = 't4'", []string{"changed"}},
		{"two swapped", "UPDATE audit_events a SET target = CASE target WHEN 't3' THEN 't4' ELSE 't3' END WHERE target IN ('t3', 't4')", []string{"changed", "changed"}},
		{"an entry removed", "DELETE FROM audit_events WHERE target = 't4'", []string{"removed"}},
		{"entries added", "INSERT INTO audit_events (actor, action, target) VALUES ('a', 'user.create', 'x'), ('a', 'user.create', 'y')", []string{"added"}},
		{"the newest removed", "DELETE FROM audit_events WHERE target IN ('t8', 't9')", []string{"end"}},
		{"the newest removed, and the head put back", `WITH gone AS (DELETE FROM audit_events WHERE target IN ('t8', 't9'))
			UPDATE audit_head h SET seq = e.seq, seal = e.seal FROM audit_events e WHERE e.target = 't7'`, []string{"end"}},
		{"everything removed", "WITH gone AS (DELETE FROM audit_events) UPDATE audit_head SET seq = 0, seal = ''", []string{"end"}},
	} {
		t.Run(c.name, func(t *testing.T) {
			e := sealedEnv(t)
			e.asIntruder(t, c.sql)
			r := e.svc.recheck(t)
			if r.Status != "broken" || !slices.Equal(kinds(r), c.kinds) {
				t.Fatalf("%+v", r)
			}
			if err := e.svc.AcceptAudit(context.Background(), "looked into"); err != nil {
				t.Fatal(err)
			}
			if r := e.svc.recheck(t); r.Status != "intact" {
				t.Fatalf("after accepting: %+v", r)
			}
			// What comes after an acceptance is not covered by it, wherever in the trail it is.
			e.asIntruder(t, "INSERT INTO audit_events (at, actor, action, target) VALUES ('2001-01-01', 'a', 'user.create', 'late')")
			if r := e.svc.recheck(t); r.Status != "broken" {
				t.Fatalf("a later change: %+v", r)
			}
		})
	}
}

func TestAnAcceptanceCannotBeForged(t *testing.T) {
	e := sealedEnv(t)
	e.asIntruder(t, "UPDATE audit_events SET actor = 'someone else' WHERE target = 't4'")
	e.asIntruder(t, "UPDATE audit_events SET action = 'audit.accept', detail = 'known=9 reason=x' WHERE target = 't9'")
	if r := e.svc.recheck(t); r.Status != "broken" || r.Accepted != 0 {
		t.Fatalf("%+v", r)
	}
}

func TestTheNewestEntryIsWatched(t *testing.T) {
	e := sealedEnv(t)
	ctx := context.Background()
	if err := e.svc.audit(ctx, e.svc.db, "user:ana@x.test", "user.create", "last", ""); err != nil {
		t.Fatal(err)
	}
	if ok, err := e.svc.headMoved(ctx); !ok || err != nil {
		t.Fatal(ok, err)
	}
	e.asIntruder(t, "WITH gone AS (DELETE FROM audit_events WHERE target = 'last') UPDATE audit_head h SET seq = e.seq, seal = e.seal FROM audit_events e WHERE e.target = 't9'")
	if ok, err := e.svc.headMoved(ctx); ok || err != nil {
		t.Fatal(ok, err)
	}
}

func TestEntriesWrittenAtOnceStayInOneChain(t *testing.T) {
	e := sealedEnv(t)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	var wg sync.WaitGroup
	for i := range 40 {
		wg.Go(func() {
			if err := e.svc.audit(ctx, e.svc.db, "user:ana@x.test", "user.create", fmt.Sprintf("p%d", i), ""); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	if r := e.svc.recheck(t); r.Status != "intact" || r.Seq != r.Entries || r.Entries < 50 {
		t.Fatalf("%+v", r)
	}
}
