package lahar

import (
	"context"
	"errors"
	"math"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

var (
	kRivers = docstore.Kind{Table: "lahar_rivers", Cols: []string{"volcano_id"}, Index: func(v any) map[string]string {
		return map[string]string{"volcano_id": v.(*River).VolcanoID}
	}}
	kPoints = docstore.Kind{Table: "lahar_points", Cols: []string{"river_id"}, Index: func(v any) map[string]string {
		return map[string]string{"river_id": v.(*Point).RiverID}
	}}
	kGauges    = docstore.Kind{Table: "lahar_gauges"}
	kDetectors = docstore.Kind{Table: "lahar_detectors", Cols: []string{"river_id"}, Index: func(v any) map[string]string {
		return map[string]string{"river_id": v.(*Detector).RiverID}
	}}
	kFlowEvents = docstore.Kind{Table: "lahar_flow_events", Cols: []string{"river_id", "sort_at"}, Order: "sort_at", Index: func(v any) map[string]string {
		e := v.(*FlowEvent)
		return map[string]string{"river_id": e.RiverID, "sort_at": docstore.Stamp(e.DetectedAt) + " " + e.ID}
	}}
	kLahars = docstore.Kind{Table: "lahar_lahars", Cols: []string{"river_id", "sort_at"}, Order: "sort_at", Index: func(v any) map[string]string {
		l := v.(*Lahar)
		return map[string]string{"river_id": l.RiverID, "sort_at": docstore.Stamp(l.StartedAt) + " " + l.ID}
	}}
	kAlarms   = docstore.Kind{Table: "lahar_alarms"}
	kSettings = docstore.Kind{Table: "lahar_settings"}
)

type reading struct {
	At    time.Time
	Value float64
}

// tx is one transaction over the documents and the readings.
type tx interface {
	docstore.Tx
	// addReadings keeps readings of a source (gauge:<id>, detector:<id>); a reading at the same time replaces it.
	addReadings(source string, rs []reading)
	// bucketed sums (rain) or takes the maximum (amplitude) of a source's readings per step in [from, to), keyed by
	// the step's start in Unix seconds.
	bucketed(source string, from, to time.Time, step time.Duration, useMax bool) map[int64]float64
	dropReadings(source string)
	hasReadings(source string) bool
}

type Store interface {
	Read(ctx context.Context, fn func(tx) error) error
	Write(ctx context.Context, fn func(tx) error) error
	Ping(ctx context.Context) error
}

// MemoryStore keeps the documents and the readings in memory. The documents' lock covers the readings too.
type MemoryStore struct {
	*docstore.Memory
	readings map[string]map[int64]float64
}

func NewMemoryStore() *MemoryStore {
	return &MemoryStore{Memory: docstore.NewMemory(), readings: map[string]map[int64]float64{}}
}

func (m *MemoryStore) Read(ctx context.Context, fn func(tx) error) error {
	return m.Memory.Read(ctx, func(t docstore.Tx) error { return fn(&memTx{Tx: t, m: m}) })
}

// Write undoes the changes to the readings if fn fails or panics, as the documents' store does for its own.
func (m *MemoryStore) Write(ctx context.Context, fn func(tx) error) error {
	return m.Memory.Write(ctx, func(docs docstore.Tx) error {
		t := &memTx{Tx: docs, m: m, write: true}
		done := false
		defer func() {
			if !done {
				t.undo()
			}
		}()
		if err := fn(t); err != nil {
			return err
		}
		done = true
		return nil
	})
}

type memTx struct {
	docstore.Tx
	m     *MemoryStore
	write bool
	undos []func()
}

func (t *memTx) undo() {
	for i := len(t.undos) - 1; i >= 0; i-- {
		t.undos[i]()
	}
}

func (t *memTx) mustWrite() {
	if !t.write {
		docstore.Fail(errors.New("write in a read transaction"))
	}
}

func (t *memTx) addReadings(source string, rs []reading) {
	t.mustWrite()
	if t.m.readings[source] == nil {
		t.m.readings[source] = map[int64]float64{}
	}
	m := t.m.readings[source]
	for _, r := range rs {
		key := r.At.UnixMilli()
		prev, had := m[key]
		t.undos = append(t.undos, func() {
			if had {
				m[key] = prev
			} else {
				delete(m, key)
			}
		})
		m[key] = r.Value
	}
}

func (t *memTx) bucketed(source string, from, to time.Time, step time.Duration, useMax bool) map[int64]float64 {
	out := map[int64]float64{}
	lo, hi := from.UnixMilli(), to.UnixMilli()
	stepMs := step.Milliseconds()
	for at, v := range t.m.readings[source] {
		if at < lo || at >= hi {
			continue
		}
		b := (at / stepMs) * stepMs / 1000
		if cur, ok := out[b]; ok {
			if useMax {
				out[b] = math.Max(cur, v)
			} else {
				out[b] = cur + v
			}
		} else {
			out[b] = v
		}
	}
	return out
}

func (t *memTx) dropReadings(source string) {
	t.mustWrite()
	prev := t.m.readings[source]
	t.undos = append(t.undos, func() { t.m.readings[source] = prev })
	delete(t.m.readings, source)
}

func (t *memTx) hasReadings(source string) bool { return len(t.m.readings[source]) > 0 }
