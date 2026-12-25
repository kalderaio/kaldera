package fleet

import (
	"context"
	"log/slog"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

// restoreProgram sets each station an aborted program rollout reached back to the release its desired state named
// before, keeping the config it has now. A station that no longer has the program assigned is left alone.
func (s *Service) restoreProgram(ctx context.Context, ro *Rollout, status map[string]StationStatus) {
	if status == nil {
		rows, err := s.Device.Stations(ctx)
		if err != nil {
			slog.Warn("fleet: device service", "err", err)
			return
		}
		status = byStation(rows)
	}
	for i := range ro.Stations {
		st := &ro.Stations[i]
		p := ro.Track.Stations[st.StationID]
		if p == nil || !p.Restore {
			continue
		}
		spec, assigned := desiredProgram(status[st.StationID], ro.Program)
		if !assigned || p.From == nil {
			p.Restore, p.Given = false, false
			st.Detail = "left as it is: the program is no longer assigned"
			if assigned {
				st.Detail = "left as it is: it named no release of the program before"
			}
			continue
		}
		back := &wire.ProgramSpec{Name: ro.Program, Release: p.From, Config: spec.Config}
		if err := s.Device.SetProgram(ctx, st.StationID, ro.Program, back); err != nil {
			slog.Warn("fleet: set desired program back", "station", st.StationID, "program", ro.Program, "err", err)
			st.Detail = "its desired state could not be set back yet"
			continue
		}
		p.Restore, p.Given = false, false
		st.Detail = "set back to " + p.From.Version
	}
}
