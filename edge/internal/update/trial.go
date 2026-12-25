package update

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"strings"
	"time"
)

// Startup settles an unfinished trial before the agent runs. It returns a path to execute instead of running
// when the build being tried has used up its attempts and the previous one is restored.
func (u *Updater) Startup() (execPath string, err error) {
	u.mu.Lock()
	rec := u.rec
	u.mu.Unlock()
	if rec.State != StateTrial {
		_ = os.Remove(u.l.path(guardMarker))
		return "", nil
	}

	if starts, gerr := os.ReadFile(u.l.path(guardMarker)); gerr == nil {
		rec.State = StateRolledBack
		rec.Detail = fmt.Sprintf("the new build failed %s starts; the guard restored %s", strings.TrimSpace(string(starts)), rec.From)
		rec.block(rec.To, rec.SHA256)
		if err := u.persist(rec); err != nil {
			return "", err
		}
		_ = os.Remove(u.l.path(guardMarker))
		u.l.clearTrial()
		if u.opt.Version == rec.To {
			return u.l.current(), nil
		}
		return "", nil
	}

	switch u.opt.Version {
	case rec.To:
		rec.Attempts++
		if rec.Attempts > MaxAttempts {
			if err := u.rollback(fmt.Sprintf("the new build started %d times without being confirmed", rec.Attempts-1)); err != nil {
				return "", err
			}
			return u.l.current(), nil
		}
		if err := u.persist(rec); err != nil {
			return "", err
		}
		u.mu.Lock()
		u.trialSince = u.opt.Now()
		u.mu.Unlock()
		return "", nil
	case rec.From:
		if rec.Attempts == 0 {
			// Stopped between installing and starting the new build: nothing was tried, so it may be tried again.
			rec.State, rec.Detail = StateFailed, "interrupted before the new build started"
			if rec.FromPath != "" {
				_ = u.l.point(rec.FromPath)
			}
		} else {
			rec.State, rec.Detail = StateRolledBack, "the previous build was restored outside the agent"
			rec.block(rec.To, rec.SHA256)
		}
	default:
		rec.State, rec.Detail = StateFailed, fmt.Sprintf("running %s, neither the new build nor the previous one", u.opt.Version)
	}
	u.l.clearTrial()
	return "", u.persist(rec)
}

// InTrial reports whether this run is a new build that has not been confirmed yet.
func (u *Updater) InTrial() bool {
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.rec.State == StateTrial && u.rec.To == u.opt.Version && !u.trialSince.IsZero()
}

// rollback points current at the previous build and remembers the new one as failed.
func (u *Updater) rollback(detail string) error {
	u.mu.Lock()
	rec := u.rec
	u.mu.Unlock()
	if rec.FromPath == "" {
		return fmt.Errorf("update: no previous build to roll back to")
	}
	if err := u.l.point(rec.FromPath); err != nil {
		return err
	}
	rec.State, rec.Detail = StateRolledBack, detail
	rec.block(rec.To, rec.SHA256)
	u.l.clearTrial()
	return u.persist(rec)
}

// CheckConfirm confirms the trial once the confirm window has passed and healthy holds. It reports whether the
// trial is over.
func (u *Updater) CheckConfirm(healthy bool) (bool, error) {
	if !u.InTrial() {
		return true, nil
	}
	u.mu.Lock()
	elapsed := u.opt.Now().Sub(u.trialSince)
	rec := u.rec
	u.mu.Unlock()
	if elapsed < u.opt.ConfirmAfter || !healthy {
		return false, nil
	}
	rec.State, rec.Detail = StateConfirmed, ""
	if err := u.persist(rec); err != nil {
		return false, err
	}
	u.l.clearTrial()
	u.l.prune(rec.ToPath, rec.FromPath)
	return true, nil
}

// Confirm checks the trial until it is confirmed or ctx ends. healthy reports whether a heartbeat succeeded and
// the uplink is not failing.
func (u *Updater) Confirm(ctx context.Context, healthy func() bool) {
	every := min(u.opt.ConfirmAfter/4, 10*time.Second)
	t := time.NewTicker(max(every, 100*time.Millisecond))
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		done, err := u.CheckConfirm(healthy())
		if err != nil {
			slog.Warn("agent update: confirm", "err", err)
			continue
		}
		if done {
			return
		}
	}
}
