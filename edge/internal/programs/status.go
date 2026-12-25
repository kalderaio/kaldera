package programs

import (
	"sort"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

// Status is every program's state for the heartbeat: the ones the desired state names and the ones stopped in
// this run because it no longer does.
func (s *Supervisor) Status() []wire.ProgramStatus {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := append([]wire.ProgramStatus(nil), s.invalid...)
	for name, p := range s.st.Programs {
		removed, wasRemoved := s.removed[name]
		if !p.Desired && !wasRemoved {
			continue
		}
		ps := wire.ProgramStatus{Name: name, Version: p.Current, Target: p.Target, Update: p.Update, Detail: p.Detail,
			Since: p.Since, Run: RunStopped}
		if r := s.runners[name]; r != nil {
			run, detail, since, restarts := r.snapshot()
			ps.Version, ps.Run, ps.Restarts = r.version, run, restarts
			if ps.Detail == "" {
				ps.Detail = detail
			}
			if since.After(ps.Since) {
				ps.Since = since
			}
		} else if p.Current == "" {
			ps.Run = RunAbsent
		}
		if wasRemoved && removed.After(ps.Since) {
			ps.Since = removed
		}
		out = append(out, ps)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

// Components shows each program on the health board as program:<name>.
func (s *Supervisor) Components() []wire.ComponentHealth {
	now := s.opt.Now().UTC()
	var out []wire.ComponentHealth
	for _, ps := range s.Status() {
		c := wire.ComponentHealth{Name: "program:" + ps.Name, Reported: now,
			OK: ps.Run == RunRunning && ps.Update != StateFailed}
		c.Detail = ps.Run + " " + ps.Version
		if ps.Detail != "" {
			c.Detail += ": " + ps.Detail
		}
		out = append(out, c)
	}
	return out
}
