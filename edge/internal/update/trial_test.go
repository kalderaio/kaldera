package update

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

// installed returns a fixture where 0.1.0 installed 0.2.0 and handed over to it.
func installed(t *testing.T) *fixture {
	t.Helper()
	f := newFixture(t)
	u := f.updater("0.1.0")
	if err := u.Bootstrap(); err != nil {
		t.Fatal(err)
	}
	if st := offer(t, u, f.release("0.2.0", f.body)); st.State != StateTrial {
		t.Fatalf("status %+v", st)
	}
	return f
}

func startup(t *testing.T, u *Updater) string {
	t.Helper()
	path, err := u.Startup()
	if err != nil {
		t.Fatal(err)
	}
	return path
}

func TestAttemptsThenRollback(t *testing.T) {
	f := installed(t)
	for i := 1; i <= MaxAttempts; i++ {
		u := f.updater("0.2.0")
		if p := startup(t, u); p != "" {
			t.Fatalf("start %d: rolled back early", i)
		}
		if rec, _ := u.l.load(); rec.Attempts != i || rec.State != StateTrial {
			t.Fatalf("start %d: %+v", i, rec)
		}
		if !u.InTrial() {
			t.Fatal("not in trial")
		}
	}
	u := f.updater("0.2.0")
	if p := startup(t, u); p != u.l.current() {
		t.Fatalf("startup after the limit returned %q, want current", p)
	}
	if got := u.l.target(); got != u.l.release("0.1.0") {
		t.Fatalf("current -> %q after rollback", got)
	}
	if st := u.Status(); st.State != StateRolledBack || st.Target != "0.2.0" {
		t.Fatalf("status %+v", st)
	}
	if _, err := os.Stat(u.l.path(trialFile)); err == nil {
		t.Fatal("trial file left after rollback")
	}

	// The previous build starts again and does not try the same build again.
	old := f.updater("0.1.0")
	if p := startup(t, old); p != "" {
		t.Fatal(p)
	}
	if st := offer(t, old, f.release("0.2.0", f.body)); st.State != StateRolledBack {
		t.Fatalf("rolled-back build tried again: %+v", st)
	}
	// Other bytes under the same version are a new release and are tried.
	f.body = []byte("#!/bin/sh\necho fixed build\n")
	if st := offer(t, old, f.release("0.2.0", f.body)); st.State != StateTrial {
		t.Fatalf("a new build was not tried: %+v", st)
	}
}

func TestConfirmAfterWindow(t *testing.T) {
	f := installed(t)
	now := time.Now()
	clock := func() time.Time { return now }
	u := f.updater("0.2.0", func(o *Options) { o.Now = clock; o.ConfirmAfter = time.Minute })
	startup(t, u)
	// An unrelated release dir is pruned on confirmation; current and previous are kept.
	stale := filepath.Join(f.dir, releasesDir, "0.0.9")
	os.MkdirAll(stale, 0o755)

	if done, _ := u.CheckConfirm(true); done {
		t.Fatal("confirmed before the window")
	}
	now = now.Add(2 * time.Minute)
	if done, _ := u.CheckConfirm(false); done {
		t.Fatal("confirmed while unhealthy")
	}
	if done, err := u.CheckConfirm(true); !done || err != nil {
		t.Fatalf("not confirmed: %v", err)
	}
	if st := u.Status(); st.State != StateConfirmed || st.Target != "0.2.0" {
		t.Fatalf("status %+v", st)
	}
	if _, err := os.Stat(u.l.path(trialFile)); err == nil {
		t.Fatal("trial file left after confirmation")
	}
	if _, err := os.Stat(stale); err == nil {
		t.Fatal("old release not pruned")
	}
	for _, v := range []string{"0.1.0", "0.2.0"} {
		if _, err := os.Stat(u.l.release(v)); err != nil {
			t.Fatalf("release %s pruned: %v", v, err)
		}
	}
	// A confirmed build restarting is not a new attempt.
	again := f.updater("0.2.0")
	if p := startup(t, again); p != "" || again.InTrial() {
		t.Fatal("confirmed build treated as a trial")
	}
}

func TestGuardRolledBack(t *testing.T) {
	f := installed(t)
	u := f.updater("0.2.0")
	// The guard restored the previous build after the new one kept failing.
	if err := u.l.point(u.l.release("0.1.0")); err != nil {
		t.Fatal(err)
	}
	os.WriteFile(u.l.path(guardMarker), []byte("6\n"), 0o644)
	os.Remove(u.l.path(trialFile))

	old := f.updater("0.1.0")
	if p := startup(t, old); p != "" {
		t.Fatal(p)
	}
	st := old.Status()
	if st.State != StateRolledBack || st.Target != "0.2.0" {
		t.Fatalf("status %+v", st)
	}
	if _, err := os.Stat(old.l.path(guardMarker)); err == nil {
		t.Fatal("marker left")
	}
	if st := offer(t, old, f.release("0.2.0", f.body)); st.State != StateRolledBack {
		t.Fatalf("rolled-back build tried again: %+v", st)
	}
}

func TestRestoredOutsideTheAgent(t *testing.T) {
	f := installed(t)
	startup(t, f.updater("0.2.0")) // attempt 1
	old := f.updater("0.1.0")
	startup(t, old)
	if st := old.Status(); st.State != StateRolledBack {
		t.Fatalf("status %+v", st)
	}
}

func TestInterruptedBeforeHandover(t *testing.T) {
	f := installed(t)
	old := f.updater("0.1.0")
	startup(t, old)
	if st := old.Status(); st.State != StateFailed {
		t.Fatalf("status %+v", st)
	}
	if got := old.l.target(); got != old.l.release("0.1.0") {
		t.Fatalf("current -> %q", got)
	}
	if st := offer(t, old, f.release("0.2.0", f.body)); st.State != StateTrial {
		t.Fatalf("an untried build was not tried again: %+v", st)
	}
}
