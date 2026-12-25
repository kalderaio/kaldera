package update

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

const guardScript = "../../../deploy/systemd/kaldera-agent-guard.sh"

func runGuard(t *testing.T, dir, boot string) {
	t.Helper()
	cmd := exec.Command("sh", guardScript)
	cmd.Env = append(os.Environ(), "DATA_DIR="+dir, "AGENT_BOOTSTRAP="+boot)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("guard: %v\n%s", err, out)
	}
}

func TestGuardBootstrapsCurrent(t *testing.T) {
	dir := t.TempDir()
	boot := filepath.Join(dir, "pkg-agent")
	runGuard(t, dir, boot)
	if got, _ := os.Readlink(filepath.Join(dir, currentLink)); got != boot {
		t.Fatalf("current -> %q, want %q", got, boot)
	}
	// An existing current is left alone.
	l := layout{dir}
	other := filepath.Join(dir, "other")
	os.WriteFile(other, []byte("x"), 0o755)
	l.point(other)
	runGuard(t, dir, boot)
	if got := l.target(); got != other {
		t.Fatalf("current -> %q, want %q", got, other)
	}
}

func TestGuardRollsBackAfterTooManyStarts(t *testing.T) {
	f := installed(t)
	l := layout{f.dir}
	from, to := l.release("0.1.0"), l.release("0.2.0")
	for i := 1; i <= 5; i++ {
		runGuard(t, f.dir, "/nonexistent")
		if got := l.target(); got != to {
			t.Fatalf("start %d: current -> %q", i, got)
		}
	}
	runGuard(t, f.dir, "/nonexistent")
	if got := l.target(); got != from {
		t.Fatalf("current -> %q after the limit, want %q", got, from)
	}
	for _, name := range []string{trialFile, startsFile} {
		if _, err := os.Stat(l.path(name)); err == nil {
			t.Fatalf("%s left", name)
		}
	}
	if b, _ := os.ReadFile(l.path(guardMarker)); string(b) != "6\n" {
		t.Fatalf("marker %q", b)
	}
	// The previous build reports what the guard did.
	old := f.updater("0.1.0")
	startup(t, old)
	if st := old.Status(); st.State != StateRolledBack {
		t.Fatalf("status %+v", st)
	}
}
