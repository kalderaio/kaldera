package migrate

import (
	"context"
	"fmt"
	"io"
)

// Migrator is what a migration command drives: PG or CH.
type Migrator interface {
	Up(ctx context.Context, files []Migration) ([]int, error)
	Status(ctx context.Context, files []Migration) (Status, error)
	Check(ctx context.Context, files []Migration) error
}

// Command runs "<service> migrate up|status|check" for a service and returns the process exit code: 0 done,
// 1 failed (or drift found), 2 usage. Kubernetes migration Jobs run "up"; operators run "status".
func Command(ctx context.Context, m Migrator, files []Migration, action string, out io.Writer) int {
	switch action {
	case "up":
		applied, err := m.Up(ctx, files)
		if err != nil {
			fmt.Fprintln(out, "migrate up failed:", err)
			return 1
		}
		fmt.Fprintf(out, "applied %d migration(s): %v\n", len(applied), applied)
		return 0
	case "status":
		st, err := m.Status(ctx, files)
		if err != nil {
			fmt.Fprintln(out, "migrate status failed:", err)
			return 1
		}
		fmt.Fprintf(out, "current version: %04d\n", st.Current)
		for _, p := range st.Pending {
			fmt.Fprintf(out, "pending: %04d_%s\n", p.Version, p.Name)
		}
		for _, a := range st.Ahead {
			fmt.Fprintf(out, "ahead (unknown to this binary): %04d_%s\n", a.Version, a.Name)
		}
		for _, d := range st.Drift {
			fmt.Fprintf(out, "CHANGED after it was applied: %s\n", d)
		}
		if len(st.Drift) > 0 {
			return 1
		}
		return 0
	case "check":
		if err := m.Check(ctx, files); err != nil {
			fmt.Fprintln(out, "schema check failed:", err)
			return 1
		}
		fmt.Fprintln(out, "schema up to date")
		return 0
	}
	fmt.Fprintln(out, "usage: migrate up|status|check")
	return 2
}
