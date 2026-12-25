package health

import (
	"context"
	"sort"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// Heartbeat is what a worker without an address for health reports periodically: the build it runs and when it
// started. Instance tells replicas apart.
type Heartbeat struct {
	Service   string    `json:"service"`
	Instance  string    `json:"instance"`
	Release   string    `json:"release"`
	Commit    string    `json:"commit"`
	Inputs    string    `json:"inputs"`
	StartedAt time.Time `json:"started_at"`
	HeardAt   time.Time `json:"heard_at"`
}

// Workers report every 30 s; an instance not heard from for HeartbeatWindow no longer answers. A service's other
// instances silent for heartbeatForget are dropped, as a rollout replaces pods; its latest one is always kept.
const (
	HeartbeatWindow  = 2 * time.Minute
	heartbeatForget  = 24 * time.Hour
	heartbeatsSelect = `SELECT service, instance, release, commit, inputs, started_at, heard_at FROM health_heartbeats`
)

// Heartbeats keeps every instance's latest heartbeat where all health replicas read it.
type Heartbeats interface {
	Put(ctx context.Context, h Heartbeat) error
	List(ctx context.Context) ([]Heartbeat, error)
}

// MemoryHeartbeats is for a single replica without a database.
type MemoryHeartbeats struct {
	mu sync.Mutex
	m  map[[2]string]Heartbeat
}

func (s *MemoryHeartbeats) Put(_ context.Context, h Heartbeat) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.m == nil {
		s.m = map[[2]string]Heartbeat{}
	}
	for k, old := range s.m {
		if old.Service == h.Service && h.HeardAt.Sub(old.HeardAt) > heartbeatForget {
			delete(s.m, k)
		}
	}
	s.m[[2]string{h.Service, h.Instance}] = h
	return nil
}

func (s *MemoryHeartbeats) List(context.Context) ([]Heartbeat, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]Heartbeat, 0, len(s.m))
	for _, h := range s.m {
		out = append(out, h)
	}
	return out, nil
}

// PGHeartbeats keeps them in the health database.
type PGHeartbeats struct{ Pool *pgxpool.Pool }

func (s *PGHeartbeats) Put(ctx context.Context, h Heartbeat) error {
	_, err := s.Pool.Exec(ctx, `INSERT INTO health_heartbeats (service, instance, release, commit, inputs, started_at, heard_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7)
		ON CONFLICT (service, instance) DO UPDATE SET release = $3, commit = $4, inputs = $5, started_at = $6, heard_at = $7`,
		h.Service, h.Instance, h.Release, h.Commit, h.Inputs, h.StartedAt, h.HeardAt)
	if err != nil {
		return err
	}
	_, err = s.Pool.Exec(ctx, `DELETE FROM health_heartbeats WHERE service = $1 AND heard_at < $2`, h.Service, h.HeardAt.Add(-heartbeatForget))
	return err
}

func (s *PGHeartbeats) List(ctx context.Context) ([]Heartbeat, error) {
	rows, err := s.Pool.Query(ctx, heartbeatsSelect)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Heartbeat
	for rows.Next() {
		var h Heartbeat
		if err := rows.Scan(&h.Service, &h.Instance, &h.Release, &h.Commit, &h.Inputs, &h.StartedAt, &h.HeardAt); err != nil {
			return nil, err
		}
		out = append(out, h)
	}
	return out, rows.Err()
}

// heartbeatBuilds is each service's build from its heartbeats: of the instances heard within HeartbeatWindow, the
// one started last (the newest pod of a rollout); with none, the one heard last, as not answering.
func heartbeatBuilds(hs []Heartbeat, now time.Time) map[string]Build {
	sort.Slice(hs, func(i, j int) bool {
		if !hs[i].StartedAt.Equal(hs[j].StartedAt) {
			return hs[i].StartedAt.Before(hs[j].StartedAt)
		}
		return hs[i].HeardAt.Before(hs[j].HeardAt)
	})
	out := map[string]Build{}
	for _, h := range hs {
		fresh := now.Sub(h.HeardAt) <= HeartbeatWindow
		b, seen := out[h.Service]
		if seen && b.Answered && !fresh || seen && !b.Answered && !fresh && h.HeardAt.Before(b.ReadAt) {
			continue
		}
		out[h.Service] = Build{Release: h.Release, Commit: h.Commit, Inputs: h.Inputs, ReadAt: h.HeardAt, Answered: fresh}
	}
	return out
}
