// Package lease elects one leader among a workload's replicas with a Kubernetes Lease (coordination.k8s.io/v1).
//
// Every replica does the same work; only the leader performs the side effects that must happen once (writes,
// notifications). The leader renews the Lease every Renew; a follower takes it over when the holder has not renewed
// it for its lease duration, measured on the follower's own clock from when it last saw the record change, so clock
// skew between nodes does not matter. A leader that cannot renew steps down after RenewDeadline, which is shorter
// than the duration, so two leaders never overlap. On shutdown the leader releases the Lease and a follower takes
// over within Retry.
//
// Environment (FromEnv):
//
//	LEADER_LEASE    the Lease's name; unset: no election, this process always leads (local development)
//	POD_NAME        this replica's identity (downward API); default the host name
//	POD_NAMESPACE   default the service account's namespace
package lease

import (
	"context"
	"errors"
	"log/slog"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// Record is the part of a Lease the election reads and writes.
type Record struct {
	ResourceVersion string
	Holder          string
	DurationSeconds int
	AcquireTime     time.Time
	RenewTime       time.Time
	Transitions     int
}

// ErrNotFound and ErrConflict are what a Store returns for a missing Lease and a stale resource version.
var (
	ErrNotFound = errors.New("lease: not found")
	ErrConflict = errors.New("lease: conflict")
)

// Store reads and writes one Lease. Update and Create fail with ErrConflict when someone else changed it first.
type Store interface {
	Get(ctx context.Context) (Record, error)
	Create(ctx context.Context, r Record) (Record, error)
	Update(ctx context.Context, r Record) (Record, error)
}

// Elector takes part in one election. A nil *Elector always leads.
type Elector struct {
	Store    Store
	Identity string
	// Duration is how long a Lease stays held without renewal (default 15s). Renew is the leader's renewal period
	// (default 5s), RenewDeadline how long it keeps leading without a successful renewal (default 10s), Retry a
	// follower's polling period (default 2s).
	Duration, Renew, RenewDeadline, Retry time.Duration
	// OnChange, if set, is called (in the election's goroutine) whenever leadership is gained or lost.
	OnChange func(leader bool)

	now        func() time.Time
	leader     atomic.Bool
	mu         sync.Mutex
	observed   Record
	observedAt time.Time
	renewedAt  time.Time
}

func (e *Elector) defaults() {
	if e.Duration <= 0 {
		e.Duration = 15 * time.Second
	}
	if e.Renew <= 0 {
		e.Renew = 5 * time.Second
	}
	if e.RenewDeadline <= 0 || e.RenewDeadline >= e.Duration {
		e.RenewDeadline = e.Duration * 2 / 3
	}
	if e.Retry <= 0 {
		e.Retry = 2 * time.Second
	}
	if e.now == nil {
		e.now = time.Now
	}
}

// Leader reports whether this replica leads now.
func (e *Elector) Leader() bool {
	return e == nil || e.leader.Load()
}

func (e *Elector) set(v bool) {
	if e.leader.Swap(v) != v {
		slog.Info("leader election", "identity", e.Identity, "leader", v)
		if e.OnChange != nil {
			e.OnChange(v)
		}
	}
}

// Step runs one round: create, renew or take over the Lease, or follow.
func (e *Elector) Step(ctx context.Context) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.defaults()
	now := e.now()
	rec, err := e.Store.Get(ctx)
	if errors.Is(err, ErrNotFound) {
		rec, err = e.Store.Create(ctx, Record{Holder: e.Identity, DurationSeconds: int(e.Duration / time.Second), AcquireTime: now, RenewTime: now})
		if err == nil {
			e.won(rec, now)
		}
		return
	}
	if err != nil {
		e.lapse(now, err)
		return
	}
	if rec.ResourceVersion != e.observed.ResourceVersion {
		e.observed, e.observedAt = rec, now
	}
	switch {
	case rec.Holder == e.Identity:
		rec.RenewTime = now
		rec.DurationSeconds = int(e.Duration / time.Second)
		if rec, err = e.Store.Update(ctx, rec); err != nil {
			e.lapse(now, err)
			return
		}
		e.won(rec, now)
	case rec.Holder == "" || now.Sub(e.observedAt) >= time.Duration(rec.DurationSeconds)*time.Second:
		rec.Holder, rec.AcquireTime, rec.RenewTime = e.Identity, now, now
		rec.DurationSeconds = int(e.Duration / time.Second)
		rec.Transitions++
		if rec, err = e.Store.Update(ctx, rec); err == nil {
			e.won(rec, now)
		}
	default:
		e.set(false)
	}
}

func (e *Elector) won(rec Record, now time.Time) {
	e.observed, e.observedAt, e.renewedAt = rec, now, now
	e.set(true)
}

// lapse steps down once renewals have failed for RenewDeadline.
func (e *Elector) lapse(now time.Time, err error) {
	if e.leader.Load() && now.Sub(e.renewedAt) >= e.RenewDeadline {
		slog.Warn("leader election: could not renew; stepping down", "identity", e.Identity, "err", err)
		e.set(false)
	} else if !errors.Is(err, ErrConflict) {
		slog.Debug("leader election", "err", err)
	}
}

// Release gives the Lease up if this replica holds it, so a follower takes over at its next poll.
func (e *Elector) Release(ctx context.Context) {
	if e == nil {
		return
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if !e.leader.Load() {
		return
	}
	e.set(false)
	rec, err := e.Store.Get(ctx)
	if err != nil || rec.Holder != e.Identity {
		return
	}
	rec.Holder, rec.DurationSeconds, rec.RenewTime = "", 1, e.now()
	if _, err := e.Store.Update(ctx, rec); err != nil {
		slog.Warn("leader election: release failed; a follower takes over when the lease expires", "err", err)
	}
}

// Run takes part until ctx ends, then releases the Lease. A nil Elector returns at once.
func (e *Elector) Run(ctx context.Context) {
	if e == nil {
		return
	}
	e.defaults()
	for {
		e.Step(ctx)
		wait := e.Retry
		if e.leader.Load() {
			wait = e.Renew
		}
		select {
		case <-ctx.Done():
			rctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			e.Release(rctx)
			cancel()
			return
		case <-time.After(wait):
		}
	}
}

// Start runs the election in the background; the returned channel closes once it has released the Lease after ctx
// ended. Wait for it before exiting, so the next replica takes over at once.
func (e *Elector) Start(ctx context.Context) <-chan struct{} {
	done := make(chan struct{})
	go func() {
		defer close(done)
		e.Run(ctx)
	}()
	return done
}

// FromEnv returns the elector LEADER_LEASE names, in this pod's namespace through the API server, or nil (always
// leader) when LEADER_LEASE is unset.
func FromEnv() (*Elector, error) {
	name := os.Getenv("LEADER_LEASE")
	if name == "" {
		return nil, nil
	}
	id := os.Getenv("POD_NAME")
	if id == "" {
		var err error
		if id, err = os.Hostname(); err != nil {
			return nil, err
		}
	}
	ns := os.Getenv("POD_NAMESPACE")
	if ns == "" {
		b, err := os.ReadFile(serviceAccountDir + "/namespace")
		if err != nil {
			return nil, errors.New("lease: POD_NAMESPACE is unset and the service account's namespace is unreadable")
		}
		ns = strings.TrimSpace(string(b))
	}
	store, err := InCluster(ns, name)
	if err != nil {
		return nil, err
	}
	return &Elector{Store: store, Identity: id}, nil
}
