package fleet

import (
	"bytes"
	"context"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

// Kick makes the controller look at the rollouts now instead of at its next tick.
func (s *Service) Kick() {
	if s.kick == nil {
		return
	}
	select {
	case s.kick <- struct{}{}:
	default:
	}
}

// Run moves the rollouts on every interval and, after EnableKick, whenever one changes, until ctx ends.
func (s *Service) Run(ctx context.Context, every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		if err := s.Tick(ctx); err != nil && ctx.Err() == nil {
			slog.Warn("fleet: controller", "err", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		case <-s.kick:
		}
	}
}

// EnableKick prepares Kick before Run starts, so a change made in between is not missed.
func (s *Service) EnableKick() {
	if s.kick == nil {
		s.kick = make(chan struct{}, 1)
	}
}

func needsWork(ro *Rollout) bool {
	switch ro.State {
	case Running, Paused, Halted:
		return true
	case Aborted:
		for _, p := range ro.Track.Stations {
			if p.Restore {
				return true
			}
		}
	}
	return false
}

// Tick reads the stations once and moves every rollout that needs it.
func (s *Service) Tick(ctx context.Context) error {
	return s.Store.Locked(ctx, func(ctx context.Context) error {
		ros, err := s.Store.Rollouts(ctx)
		if err != nil {
			return err
		}
		var work []*Rollout
		for _, ro := range ros {
			if needsWork(ro) {
				work = append(work, ro)
			}
		}
		if len(work) == 0 {
			return nil
		}
		rels, err := s.Store.Releases(ctx)
		if err != nil {
			return err
		}
		prels, err := s.Store.ProgramReleases(ctx)
		if err != nil {
			return err
		}
		rows, err := s.Device.Stations(ctx)
		if err != nil {
			return err
		}
		status := byStation(rows)
		for _, ro := range work {
			before, _ := encodeRollout(ro)
			if ro.State == Aborted {
				s.restore(ctx, ro, rels, status)
			} else {
				s.step(ctx, ro, status, rolloutBuilds(rels, prels, ro.Program, ro.Flavor, ro.Version))
			}
			after, _ := encodeRollout(ro)
			if bytes.Equal(before, after) {
				continue
			}
			ro.UpdatedAt = s.now()
			if err := s.Store.PutRollout(ctx, ro); err != nil {
				return err
			}
		}
		return nil
	})
}

func failedUpdate(state string) bool {
	return state == "rolled_back" || state == "refused" || state == "failed"
}

func byStation(rows []StationStatus) map[string]StationStatus {
	out := make(map[string]StationStatus, len(rows))
	for _, r := range rows {
		out[r.StationID] = r
	}
	return out
}

// build is what a rollout gives the stations of one platform: an agent build or a program release.
type build struct {
	agent   Release
	program ProgramRelease
}

// rolloutBuilds maps platform to what a rollout of version gives it.
func rolloutBuilds(rels []Release, prels []ProgramRelease, program, flavor, version string) map[string]build {
	out := map[string]build{}
	if program == "" {
		for p, r := range buildsOf(rels, flavor, version) {
			out[p] = build{agent: r}
		}
		return out
	}
	for p, r := range programBuilds(prels, program, version) {
		out[p] = build{program: r}
	}
	return out
}

// pickBuild prefers the station platform's own build; only programs have builds for any platform.
func pickBuild(builds map[string]build, platform string) (build, bool) {
	if b, ok := builds[platform]; ok && platform != "" {
		return b, true
	}
	b, ok := builds[AnyPlatform]
	return b, ok
}

// observed is what a station's last heartbeat says about the rollout's agent or program.
type observed struct {
	version string
	// targeted: the update state below is about the rollout's version.
	targeted bool
	update   string
	detail   string
	since    time.Time
	run      string
}

func (ro *Rollout) observe(row StationStatus) observed {
	if ro.Program == "" {
		o := observed{version: row.AgentVersion}
		if u := row.Update; u != nil && u.Target == ro.Version {
			o.targeted, o.update, o.detail, o.since = true, u.State, u.Detail, u.Since
		}
		return o
	}
	for _, p := range row.Programs {
		if p.Name == ro.Program {
			o := observed{version: p.Version, run: p.Run}
			if p.Target == ro.Version {
				o.targeted, o.update, o.detail, o.since = true, p.Update, p.Detail, p.Since
			}
			return o
		}
	}
	return observed{}
}

// installed: the station runs the rollout's version and has confirmed it. A program's update state is empty once
// its target has been confirmed for a while.
func (ro *Rollout) installed(o observed) bool {
	if o.version != ro.Version || !o.targeted {
		return false
	}
	if ro.Program == "" {
		return o.update == "confirmed"
	}
	return o.update == "confirmed" || o.update == ""
}

// step observes the rollout's stations and moves its current ring on.
func (s *Service) step(ctx context.Context, ro *Rollout, status map[string]StationStatus, builds map[string]build) {
	now := s.now()
	for i := range ro.Stations {
		st := &ro.Stations[i]
		row, ok := status[st.StationID]
		if !ok {
			st.Online = false
			continue
		}
		o := ro.observe(row)
		st.Version, st.Online, st.Healthy, st.UpdateState = o.version, row.Online(), row.Healthy(), o.update
		if row.Platform != "" {
			st.Platform = row.Platform
		}
	}
	if ro.State == Halted {
		return
	}
	soak := time.Duration(ro.SoakMinutes) * time.Minute
	timeout := time.Duration(ro.TimeoutMinutes) * time.Minute
	for {
		cur := ro.current()
		if cur == len(ro.Rings) {
			ro.State = Completed
			slog.Info("fleet: rollout completed", "rollout", ro.ID, "program", ro.Program, "version", ro.Version)
			return
		}
		ring := &ro.Rings[cur]
		if ring.State == RingPending {
			if ro.State != Running {
				return
			}
			t := now
			ring.StartedAt, ring.State, ro.Track.RingClock = &t, RingUpdating, now
			slog.Info("fleet: ring started", "rollout", ro.ID, "ring", ring.Name, "stations", len(ring.Stations))
		}
		var failures, waiting []string
		allOK := true
		for _, id := range ring.Stations {
			st, p := ro.station(id), ro.progress(id)
			if st.Passed {
				continue
			}
			if f := s.advance(ctx, ro, st, p, status, builds, now, soak); f != "" {
				failures = append(failures, id+": "+f)
			}
			if st.Passed {
				continue
			}
			if p.OKSince == nil {
				allOK = false
			}
			waiting = append(waiting, id)
		}
		if len(failures) > 0 {
			s.halt(ro, ring, strings.Join(failures, "; "))
			return
		}
		if len(waiting) > 0 {
			if allOK {
				ring.State = RingSoaking
			} else {
				ring.State = RingUpdating
			}
			if ro.State == Running && now.Sub(ro.Track.RingClock) >= timeout {
				s.halt(ro, ring, fmt.Sprintf("did not pass within %d minutes: %s", ro.TimeoutMinutes, strings.Join(waiting, ", ")))
			}
			return
		}
		t := now
		ring.State, ring.PassedAt = RingPassed, &t
		slog.Info("fleet: ring passed", "rollout", ro.ID, "ring", ring.Name)
	}
}

func (s *Service) halt(ro *Rollout, ring *Ring, reason string) {
	ring.State, ro.State, ro.HaltReason = RingFailed, Halted, ring.Name+": "+reason
	slog.Warn("fleet: rollout halted", "rollout", ro.ID, "reason", ro.HaltReason)
}

// advance gives one station of the current ring its build and checks it; it returns why the station failed.
func (s *Service) advance(ctx context.Context, ro *Rollout, st *RolloutStation, p *Progress, status map[string]StationStatus,
	builds map[string]build, now time.Time, soak time.Duration) string {
	row, known := status[st.StationID]
	if !known {
		p.OKSince, st.Detail = nil, "not known to the device service"
		return ""
	}
	if ro.Program == "" && row.AgentFlavor() != ro.Flavor {
		p.OKSince, st.Detail = nil, "now runs the "+row.AgentFlavor()+" agent"
		return st.Detail
	}
	b, ok := pickBuild(builds, row.Platform)
	if !ok {
		p.OKSince, st.Detail = nil, "has not reported its platform"
		if row.Platform == "" {
			return ""
		}
		st.Detail = "no build for " + row.Platform
		return st.Detail
	}
	var spec wire.ProgramSpec
	if ro.Program != "" {
		var assigned bool
		if spec, assigned = desiredProgram(row, ro.Program); !assigned {
			// Unassigned while the rollout ran: there is nothing left to update on it.
			p.OKSince, st.Passed, st.Detail = nil, true, "no longer assigned the program"
			return ""
		}
	}
	if !p.Given {
		if ro.State != Running {
			st.Detail = "waiting for the rollout to resume"
			return ""
		}
		if err := s.give(ctx, ro, st, p, row, b, spec); err != nil {
			slog.Warn("fleet: set desired state", "station", st.StationID, "program", ro.Program, "err", err)
			st.Detail = "its desired state could not be set yet"
			return ""
		}
		p.Entered, p.Given = true, true
	}
	o := ro.observe(row)
	if failedUpdate(o.update) && (p.IgnoreFailure == nil || !p.IgnoreFailure.Equal(o.since)) {
		t := o.since
		p.OKSince, p.Failure = nil, &t
		st.Detail = "update " + o.update
		if o.detail != "" {
			st.Detail += ": " + o.detail
		}
		return st.Detail
	}
	var why string
	switch {
	case !row.Online():
		why = "offline"
	case !ro.installed(o):
		why = "updating"
		if o.update != "" {
			why = "update " + o.update
		}
	case ro.Program != "" && o.run != "running":
		why = "program " + o.run
		if o.run == "" {
			why = "program not reported"
		}
	case !row.Healthy():
		why = "a component is failing"
	}
	if why != "" {
		p.OKSince, st.Detail = nil, why
		return ""
	}
	if p.OKSince == nil {
		t := now
		p.OKSince = &t
	}
	if now.Sub(*p.OKSince) >= soak {
		st.Passed, st.Detail = true, ""
	} else {
		st.Detail = "soaking"
	}
	return ""
}

// give sets the station's desired agent, or the program's release keeping its config, to the rollout's build,
// remembering what it named before the first time.
func (s *Service) give(ctx context.Context, ro *Rollout, st *RolloutStation, p *Progress, row StationStatus, b build, spec wire.ProgramSpec) error {
	if ro.Program == "" {
		if !p.Entered {
			st.FromVersion = row.AgentVersion
		}
		return s.Device.SetAgent(ctx, st.StationID, b.agent.Agent())
	}
	if !p.Entered && spec.Release != nil {
		st.FromVersion, p.From = spec.Release.Version, spec.Release
	}
	return s.Device.SetProgram(ctx, st.StationID, ro.Program, &wire.ProgramSpec{Name: ro.Program, Release: b.program.Wire(), Config: spec.Config})
}

// resume continues a paused or halted rollout; the current ring's timeout starts again.
func (ro *Rollout) resume(now time.Time) {
	if ro.State == Halted {
		cur := ro.current()
		if cur < len(ro.Rings) && ro.Rings[cur].State == RingFailed {
			ro.Rings[cur].State = RingUpdating
			for _, id := range ro.Rings[cur].Stations {
				st, p := ro.station(id), ro.progress(id)
				if st.Passed || p.Failure == nil {
					continue
				}
				// Given again, so the station's desired version changes and it tries once more; the failure it
				// already reported must not halt the rollout again before it does.
				p.Given, p.IgnoreFailure, p.Failure = false, p.Failure, nil
				st.Detail = ""
			}
		}
	}
	ro.State, ro.HaltReason, ro.Track.RingClock = Running, "", now
}

// restore sets every station an aborted rollout gave the build back to the release of its from_version, or
// clears its desired agent when there is none. status may be nil; a program rollout then reads it.
func (s *Service) restore(ctx context.Context, ro *Rollout, rels []Release, status map[string]StationStatus) {
	if ro.Program != "" {
		s.restoreProgram(ctx, ro, status)
		return
	}
	for i := range ro.Stations {
		st := &ro.Stations[i]
		p := ro.Track.Stations[st.StationID]
		if p == nil || !p.Restore {
			continue
		}
		var back *Release
		for j := range rels {
			if rels[j].Flavor == ro.Flavor && rels[j].Version == st.FromVersion && rels[j].Platform == st.Platform {
				back = &rels[j]
			}
		}
		var err error
		if back != nil {
			err = s.Device.SetAgent(ctx, st.StationID, back.Agent())
		} else {
			err = s.Device.SetAgent(ctx, st.StationID, nil)
		}
		if err != nil {
			slog.Warn("fleet: set desired agent back", "station", st.StationID, "err", err)
			st.Detail = "its desired state could not be set back yet"
			continue
		}
		p.Restore, p.Given = false, false
		if back != nil {
			st.Detail = "set back to " + back.Version
		} else {
			st.Detail = "desired agent cleared: no release " + st.FromVersion + " for " + st.Platform
		}
	}
}
