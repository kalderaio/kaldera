package recordings

import (
	"context"
	"errors"
	"slices"
	"sort"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

var ErrNotFound = errors.New("recordings: not found")

// ClipQuery selects clips; From and To, when set, keep those whose window overlaps [From, To).
type ClipQuery struct {
	SIDs     []string
	States   []string
	From, To time.Time
	Limit    int
}

func (q ClipQuery) overlaps(c Clip) bool {
	return (q.From.IsZero() || c.To.After(q.From)) && (q.To.IsZero() || c.From.Before(q.To))
}

type Store interface {
	Overrides(ctx context.Context) ([]Override, error)
	PutOverride(ctx context.Context, o Override) error
	DeleteOverride(ctx context.Context, sid string) (bool, error)

	Rules(ctx context.Context) (RuleSet, error)
	PutRules(ctx context.Context, rs RuleSet) error

	// AddClip stores c unless a clip with the same sid, reason and a non-empty ref exists; it returns the stored one.
	AddClip(ctx context.Context, c Clip) (Clip, bool, error)
	Clip(ctx context.Context, id string) (Clip, error)
	Clips(ctx context.Context, q ClipQuery) ([]Clip, error)
	PutClip(ctx context.Context, c Clip) error
	// KeptWindows are the windows of a stream's kept clips that were not cancelled.
	KeptWindows(ctx context.Context, sid string) ([]wire.TimeSpan, error)

	// AddDeletion schedules d unless the same file already has a pending or finished deletion.
	AddDeletion(ctx context.Context, d Deletion) (bool, error)
	Deletion(ctx context.Context, id int64) (Deletion, error)
	Deletions(ctx context.Context, state string, limit int) ([]Deletion, error)
	DueDeletions(ctx context.Context, now time.Time, limit int) ([]Deletion, error)
	PutDeletion(ctx context.Context, d Deletion) error

	// Mark is how far a stream's sweep for action has gone; zero when never.
	Mark(ctx context.Context, sid, action string) (time.Time, error)
	SetMark(ctx context.Context, sid, action string, through time.Time) error

	// Exclusive runs fn only if no other replica runs the same name now.
	Exclusive(ctx context.Context, name string, fn func(context.Context) error) (bool, error)
}

// Memory is for development without a database, and tests. One replica only.
type Memory struct {
	mu        sync.Mutex
	overrides map[string]Override
	rules     RuleSet
	clips     map[string]Clip
	deletions []Deletion
	marks     map[string]time.Time
	running   map[string]bool
}

func NewMemory() *Memory {
	return &Memory{overrides: map[string]Override{}, clips: map[string]Clip{}, marks: map[string]time.Time{}, running: map[string]bool{}}
}

func (m *Memory) Overrides(context.Context) ([]Override, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]Override, 0, len(m.overrides))
	for _, o := range m.overrides {
		out = append(out, o)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].SID < out[j].SID })
	return out, nil
}

func (m *Memory) PutOverride(_ context.Context, o Override) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.overrides[o.SID] = o
	return nil
}

func (m *Memory) DeleteOverride(_ context.Context, sid string) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	_, ok := m.overrides[sid]
	delete(m.overrides, sid)
	return ok, nil
}

func (m *Memory) Rules(context.Context) (RuleSet, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	rs := m.rules
	rs.Rules = slices.Clone(rs.Rules)
	if rs.Rules == nil {
		rs.Rules = []Rule{}
	}
	return rs, nil
}

func (m *Memory) PutRules(_ context.Context, rs RuleSet) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.rules = rs
	return nil
}

func (m *Memory) AddClip(_ context.Context, c Clip) (Clip, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if c.Ref != "" {
		for _, o := range m.clips {
			if o.SID == c.SID && o.Reason == c.Reason && o.Ref == c.Ref {
				return o, false, nil
			}
		}
	}
	m.clips[c.ID] = c
	return c, true, nil
}

func (m *Memory) Clip(_ context.Context, id string) (Clip, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	c, ok := m.clips[id]
	if !ok {
		return Clip{}, ErrNotFound
	}
	return c, nil
}

func (m *Memory) Clips(_ context.Context, q ClipQuery) ([]Clip, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := []Clip{}
	for _, c := range m.clips {
		if (len(q.SIDs) == 0 || slices.Contains(q.SIDs, c.SID)) && (len(q.States) == 0 || slices.Contains(q.States, c.State)) && q.overlaps(c) {
			out = append(out, c)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].RequestedAt.Equal(out[j].RequestedAt) {
			return out[i].RequestedAt.After(out[j].RequestedAt)
		}
		return out[i].ID > out[j].ID
	})
	if q.Limit > 0 && len(out) > q.Limit {
		out = out[:q.Limit]
	}
	return out, nil
}

func (m *Memory) PutClip(_ context.Context, c Clip) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.clips[c.ID]; !ok {
		return ErrNotFound
	}
	m.clips[c.ID] = c
	return nil
}

func (m *Memory) KeptWindows(_ context.Context, sid string) ([]wire.TimeSpan, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []wire.TimeSpan
	for _, c := range m.clips {
		if c.SID == sid && c.Keep && c.State != ClipCancelled {
			out = append(out, wire.TimeSpan{From: c.From, To: c.To})
		}
	}
	return out, nil
}

func (m *Memory) AddDeletion(_ context.Context, d Deletion) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, o := range m.deletions {
		if o.SID == d.SID && o.SHA256 == d.SHA256 && o.Start.Equal(d.Start) && (o.State == "pending" || o.State == "done") {
			return false, nil
		}
	}
	d.ID = int64(len(m.deletions) + 1)
	m.deletions = append(m.deletions, d)
	return true, nil
}

func (m *Memory) Deletion(_ context.Context, id int64) (Deletion, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if id < 1 || int(id) > len(m.deletions) {
		return Deletion{}, ErrNotFound
	}
	return m.deletions[id-1], nil
}

func (m *Memory) Deletions(_ context.Context, state string, limit int) ([]Deletion, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := []Deletion{}
	for i := len(m.deletions) - 1; i >= 0 && (limit <= 0 || len(out) < limit); i-- {
		if state == "all" || m.deletions[i].State == state {
			out = append(out, m.deletions[i])
		}
	}
	return out, nil
}

func (m *Memory) DueDeletions(_ context.Context, now time.Time, limit int) ([]Deletion, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []Deletion
	for _, d := range m.deletions {
		if d.State == "pending" && !d.DueAt.After(now) && (limit <= 0 || len(out) < limit) {
			out = append(out, d)
		}
	}
	return out, nil
}

func (m *Memory) PutDeletion(_ context.Context, d Deletion) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if d.ID < 1 || int(d.ID) > len(m.deletions) {
		return ErrNotFound
	}
	m.deletions[d.ID-1] = d
	return nil
}

func (m *Memory) Mark(_ context.Context, sid, action string) (time.Time, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.marks[sid+"|"+action], nil
}

func (m *Memory) SetMark(_ context.Context, sid, action string, through time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.marks[sid+"|"+action] = through
	return nil
}

func (m *Memory) Exclusive(ctx context.Context, name string, fn func(context.Context) error) (bool, error) {
	m.mu.Lock()
	if m.running[name] {
		m.mu.Unlock()
		return false, nil
	}
	m.running[name] = true
	m.mu.Unlock()
	defer func() {
		m.mu.Lock()
		delete(m.running, name)
		m.mu.Unlock()
	}()
	return true, fn(ctx)
}
