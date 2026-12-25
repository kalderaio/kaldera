package twin

import (
	"context"
	"errors"
	"sort"
	"sync"
	"time"
)

// StateChange is a node's whole state from a time on.
type StateChange struct {
	At    time.Time
	State NodeState
}

// MetricSample is one hour's worst value of a measure the sources keep no history of (link loss, storage).
type MetricSample struct {
	NodeID, Metric string
	Hour           time.Time
	V              float64
}

// Store keeps what the twin derives: the state changes and a snapshot per node per day, hourly conditions, the
// merged change log, its own samples, forecasts, predictions and scenarios.
type Store interface {
	Ping(ctx context.Context) error
	// Current is the last recorded state of every node.
	Current(ctx context.Context) (map[string]NodeState, error)
	// Record writes the changed states (and drops removed nodes from the current state) at a time.
	Record(ctx context.Context, at time.Time, changed []NodeState, removed []string) error
	HasSnapshot(ctx context.Context, day time.Time) (bool, error)
	PutSnapshot(ctx context.Context, day, at time.Time, states []NodeState) error
	// SnapshotBefore is the latest snapshot taken at or before t.
	SnapshotBefore(ctx context.Context, t time.Time) (time.Time, []NodeState, bool, error)
	// StateChanges are those after from and up to to, oldest first.
	StateChanges(ctx context.Context, from, to time.Time) ([]StateChange, error)
	// PutHours records each node's condition in an hour, keeping the worst seen.
	PutHours(ctx context.Context, hour time.Time, conds map[string]byte) error
	Hours(ctx context.Context, from, to time.Time) (map[string]map[time.Time]byte, error)
	PutChanges(ctx context.Context, cs []Change) error
	Changes(ctx context.Context, from, to time.Time) ([]Change, error)
	// PutSamples keeps the largest value per node, metric and hour.
	PutSamples(ctx context.Context, ss []MetricSample) error
	Samples(ctx context.Context, metric string, from time.Time) ([]MetricSample, error)
	Prune(ctx context.Context, before time.Time) error
	Meta(ctx context.Context, key string) (string, error)
	PutMeta(ctx context.Context, key, value string) error

	PutForecasts(ctx context.Context, fs []Forecast) error
	Forecasts(ctx context.Context) ([]Forecast, error)
	Predictions(ctx context.Context) ([]Prediction, error)
	PutPrediction(ctx context.Context, p Prediction) error
	// UpdatePrediction changes one prediction under a lock, so concurrent dismissals and records do not race.
	UpdatePrediction(ctx context.Context, id string, fn func(p *Prediction) error) (Prediction, error)

	Scenarios(ctx context.Context) ([]Scenario, error)
	Scenario(ctx context.Context, id string) (Scenario, bool, error)
	PutScenario(ctx context.Context, s Scenario) error
	DeleteScenario(ctx context.Context, id string) (bool, error)

	ForwardRuns(ctx context.Context, volcano string) ([]ForwardRun, error)
	ForwardRun(ctx context.Context, id string) (ForwardRun, bool, error)
	PutForwardRun(ctx context.Context, r ForwardRun) error
	DeleteForwardRun(ctx context.Context, id string) (bool, error)
}

var errNotFound = errors.New("not found")

type MemoryStore struct {
	mu          sync.Mutex
	current     map[string]NodeState
	changes     []StateChange
	snapshots   map[time.Time]memSnap
	hours       map[time.Time]map[string]byte
	log         map[string]Change
	samples     map[string]MetricSample
	meta        map[string]string
	forecasts   []Forecast
	predictions map[string]Prediction
	scenarios   map[string]Scenario
	runs        map[string]ForwardRun
}

type memSnap struct {
	at     time.Time
	states []NodeState
}

func NewMemoryStore() *MemoryStore {
	return &MemoryStore{current: map[string]NodeState{}, snapshots: map[time.Time]memSnap{}, hours: map[time.Time]map[string]byte{},
		log: map[string]Change{}, samples: map[string]MetricSample{}, meta: map[string]string{}, predictions: map[string]Prediction{},
		scenarios: map[string]Scenario{}, runs: map[string]ForwardRun{}}
}

func (m *MemoryStore) Ping(context.Context) error { return nil }

func (m *MemoryStore) Current(context.Context) (map[string]NodeState, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make(map[string]NodeState, len(m.current))
	for k, v := range m.current {
		out[k] = v
	}
	return out, nil
}

func (m *MemoryStore) Record(_ context.Context, at time.Time, changed []NodeState, removed []string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, s := range changed {
		m.current[s.ID] = s
		m.changes = append(m.changes, StateChange{At: at, State: s})
	}
	for _, id := range removed {
		delete(m.current, id)
	}
	return nil
}

func (m *MemoryStore) HasSnapshot(_ context.Context, day time.Time) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	_, ok := m.snapshots[day]
	return ok, nil
}

func (m *MemoryStore) PutSnapshot(_ context.Context, day, at time.Time, states []NodeState) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.snapshots[day]; !ok {
		m.snapshots[day] = memSnap{at, append([]NodeState(nil), states...)}
	}
	return nil
}

func (m *MemoryStore) SnapshotBefore(_ context.Context, t time.Time) (time.Time, []NodeState, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var best *memSnap
	for _, s := range m.snapshots {
		if !s.at.After(t) && (best == nil || s.at.After(best.at)) {
			s := s
			best = &s
		}
	}
	if best == nil {
		return time.Time{}, nil, false, nil
	}
	return best.at, append([]NodeState(nil), best.states...), true, nil
}

func (m *MemoryStore) StateChanges(_ context.Context, from, to time.Time) ([]StateChange, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []StateChange
	for _, c := range m.changes {
		if c.At.After(from) && !c.At.After(to) {
			out = append(out, c)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].At.Before(out[j].At) })
	return out, nil
}

func (m *MemoryStore) PutHours(_ context.Context, hour time.Time, conds map[string]byte) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	h := m.hours[hour]
	if h == nil {
		h = map[string]byte{}
		m.hours[hour] = h
	}
	for id, c := range conds {
		if prev, ok := h[id]; !ok || charRank[c] > charRank[prev] {
			h[id] = c
		}
	}
	return nil
}

func (m *MemoryStore) Hours(_ context.Context, from, to time.Time) (map[string]map[time.Time]byte, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := map[string]map[time.Time]byte{}
	for hour, conds := range m.hours {
		if hour.Before(from) || hour.After(to) {
			continue
		}
		for id, c := range conds {
			if out[id] == nil {
				out[id] = map[time.Time]byte{}
			}
			out[id][hour] = c
		}
	}
	return out, nil
}

func (m *MemoryStore) PutChanges(_ context.Context, cs []Change) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, c := range cs {
		m.log[c.ID] = c
	}
	return nil
}

func (m *MemoryStore) Changes(_ context.Context, from, to time.Time) ([]Change, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []Change
	for _, c := range m.log {
		if !c.At.Before(from) && !c.At.After(to) {
			out = append(out, c)
		}
	}
	return out, nil
}

func (m *MemoryStore) PutSamples(_ context.Context, ss []MetricSample) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, s := range ss {
		k := s.NodeID + "\x00" + s.Metric + "\x00" + s.Hour.String()
		if prev, ok := m.samples[k]; !ok || s.V > prev.V {
			m.samples[k] = s
		}
	}
	return nil
}

func (m *MemoryStore) Samples(_ context.Context, metric string, from time.Time) ([]MetricSample, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []MetricSample
	for _, s := range m.samples {
		if s.Metric == metric && !s.Hour.Before(from) {
			out = append(out, s)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Hour.Before(out[j].Hour) })
	return out, nil
}

func (m *MemoryStore) Prune(_ context.Context, before time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	var keep []StateChange
	for _, c := range m.changes {
		if !c.At.Before(before) {
			keep = append(keep, c)
		}
	}
	m.changes = keep
	for d, s := range m.snapshots {
		if s.at.Before(before) {
			delete(m.snapshots, d)
		}
	}
	for h := range m.hours {
		if h.Before(before) {
			delete(m.hours, h)
		}
	}
	for id, c := range m.log {
		if c.At.Before(before) {
			delete(m.log, id)
		}
	}
	for k, s := range m.samples {
		if s.Hour.Before(before) {
			delete(m.samples, k)
		}
	}
	return nil
}

func (m *MemoryStore) Meta(_ context.Context, key string) (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.meta[key], nil
}

func (m *MemoryStore) PutMeta(_ context.Context, key, value string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.meta[key] = value
	return nil
}

func (m *MemoryStore) PutForecasts(_ context.Context, fs []Forecast) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.forecasts = append([]Forecast(nil), fs...)
	return nil
}

func (m *MemoryStore) Forecasts(context.Context) ([]Forecast, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]Forecast(nil), m.forecasts...), nil
}

func (m *MemoryStore) Predictions(context.Context) ([]Prediction, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]Prediction, 0, len(m.predictions))
	for _, p := range m.predictions {
		out = append(out, p)
	}
	return out, nil
}

func (m *MemoryStore) PutPrediction(_ context.Context, p Prediction) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.predictions[p.ID] = p
	return nil
}

func (m *MemoryStore) UpdatePrediction(_ context.Context, id string, fn func(p *Prediction) error) (Prediction, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	p, ok := m.predictions[id]
	if !ok {
		return Prediction{}, errNotFound
	}
	if err := fn(&p); err != nil {
		return Prediction{}, err
	}
	m.predictions[id] = p
	return p, nil
}

func (m *MemoryStore) Scenarios(context.Context) ([]Scenario, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]Scenario, 0, len(m.scenarios))
	for _, s := range m.scenarios {
		out = append(out, s)
	}
	return out, nil
}

func (m *MemoryStore) Scenario(_ context.Context, id string) (Scenario, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s, ok := m.scenarios[id]
	return s, ok, nil
}

func (m *MemoryStore) PutScenario(_ context.Context, s Scenario) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.scenarios[s.ID] = s
	return nil
}

func (m *MemoryStore) DeleteScenario(_ context.Context, id string) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	_, ok := m.scenarios[id]
	delete(m.scenarios, id)
	return ok, nil
}

func (m *MemoryStore) ForwardRuns(_ context.Context, volcano string) ([]ForwardRun, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := []ForwardRun{}
	for _, r := range m.runs {
		if r.Volcano == volcano {
			out = append(out, r)
		}
	}
	return out, nil
}

func (m *MemoryStore) ForwardRun(_ context.Context, id string) (ForwardRun, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	r, ok := m.runs[id]
	return r, ok, nil
}

func (m *MemoryStore) PutForwardRun(_ context.Context, r ForwardRun) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.runs[r.ID] = r
	return nil
}

func (m *MemoryStore) DeleteForwardRun(_ context.Context, id string) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	_, ok := m.runs[id]
	delete(m.runs, id)
	return ok, nil
}
