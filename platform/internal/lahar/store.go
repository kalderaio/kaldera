package lahar

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"sort"
	"sync"
	"time"
)

// A kind is one collection of whole documents; cols are copies of fields it is found and ordered by.
type kind struct {
	table string
	cols  []string
	// order, when set, sorts a list newest first.
	order string
	index func(v any) map[string]string
}

func noIndex(any) map[string]string { return nil }

var (
	kRivers = kind{table: "lahar_rivers", cols: []string{"volcano_id"}, index: func(v any) map[string]string {
		return map[string]string{"volcano_id": v.(*River).VolcanoID}
	}}
	kPoints = kind{table: "lahar_points", cols: []string{"river_id"}, index: func(v any) map[string]string {
		return map[string]string{"river_id": v.(*Point).RiverID}
	}}
	kGauges    = kind{table: "lahar_gauges", index: noIndex}
	kDetectors = kind{table: "lahar_detectors", cols: []string{"river_id"}, index: func(v any) map[string]string {
		return map[string]string{"river_id": v.(*Detector).RiverID}
	}}
	kFlowEvents = kind{table: "lahar_flow_events", cols: []string{"river_id", "sort_at"}, order: "sort_at", index: func(v any) map[string]string {
		e := v.(*FlowEvent)
		return map[string]string{"river_id": e.RiverID, "sort_at": stamp(e.DetectedAt) + " " + e.ID}
	}}
	kLahars = kind{table: "lahar_lahars", cols: []string{"river_id", "sort_at"}, order: "sort_at", index: func(v any) map[string]string {
		l := v.(*Lahar)
		return map[string]string{"river_id": l.RiverID, "sort_at": stamp(l.StartedAt) + " " + l.ID}
	}}
	kAlarms   = kind{table: "lahar_alarms", index: noIndex}
	kSettings = kind{table: "lahar_settings", index: noIndex}
)

func stamp(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05.000000Z") }

type reading struct {
	At    time.Time
	Value float64
}

// tx is one transaction. Its methods panic with a storeError when storage fails.
type tx interface {
	get(k kind, id string, out any) bool
	list(k kind, where map[string]string, out any)
	put(k kind, id string, v any)
	del(k kind, ids ...string)
	// addReadings keeps readings of a source (gauge:<id>, detector:<id>); a reading at the same time replaces it.
	addReadings(source string, rs []reading)
	// bucketed sums (rain) or takes the maximum (amplitude) of a source's readings per step in [from, to), keyed by
	// the step's start in Unix seconds.
	bucketed(source string, from, to time.Time, step time.Duration, useMax bool) map[int64]float64
	dropReadings(source string)
	hasReadings(source string) bool
}

// Store runs transactions. Writes are serialised among the replicas (an advisory lock in PostgreSQL), which also
// keeps the detection job from running twice at once.
type Store interface {
	Read(ctx context.Context, fn func(tx) error) error
	Write(ctx context.Context, fn func(tx) error) error
	Ping(ctx context.Context) error
}

type storeError struct{ err error }

func (e storeError) Error() string { return "lahar: storage: " + e.err.Error() }

func mustUnmarshal(b []byte, out any) {
	if err := json.Unmarshal(b, out); err != nil {
		panic(storeError{fmt.Errorf("decode: %w", err)})
	}
}

// MemoryStore keeps everything in memory, for tests and running without a database.
type MemoryStore struct {
	mu       sync.RWMutex
	data     map[string]map[string]memDoc
	readings map[string]map[int64]float64
}

type memDoc struct {
	doc   []byte
	index map[string]string
}

func NewMemoryStore() *MemoryStore {
	return &MemoryStore{data: map[string]map[string]memDoc{}, readings: map[string]map[int64]float64{}}
}

func (m *MemoryStore) Ping(context.Context) error { return nil }

func (m *MemoryStore) Read(_ context.Context, fn func(tx) error) error {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return fn(&memTx{m: m})
}

// Write applies changes as they are made and undoes them if fn fails or panics.
func (m *MemoryStore) Write(_ context.Context, fn func(tx) error) (err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	t := &memTx{m: m, write: true}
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
}

type memTx struct {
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
		panic(storeError{errors.New("write in a read transaction")})
	}
}

func (t *memTx) get(k kind, id string, out any) bool {
	d, ok := t.m.data[k.table][id]
	if !ok {
		return false
	}
	mustUnmarshal(d.doc, out)
	return true
}

func (t *memTx) list(k kind, where map[string]string, out any) {
	var docs []memDoc
	for _, d := range t.m.data[k.table] {
		ok := true
		for c, v := range where {
			if d.index[c] != v {
				ok = false
			}
		}
		if ok {
			docs = append(docs, d)
		}
	}
	sort.Slice(docs, func(i, j int) bool {
		if k.order != "" {
			return docs[i].index[k.order] > docs[j].index[k.order]
		}
		return string(docs[i].doc) < string(docs[j].doc)
	})
	raw := make([]json.RawMessage, len(docs))
	for i, d := range docs {
		raw[i] = d.doc
	}
	b, _ := json.Marshal(raw)
	mustUnmarshal(b, out)
}

func (t *memTx) set(table, id string, d *memDoc) {
	if t.m.data[table] == nil {
		t.m.data[table] = map[string]memDoc{}
	}
	prev, had := t.m.data[table][id]
	t.undos = append(t.undos, func() {
		if had {
			t.m.data[table][id] = prev
		} else {
			delete(t.m.data[table], id)
		}
	})
	if d == nil {
		delete(t.m.data[table], id)
	} else {
		t.m.data[table][id] = *d
	}
}

func (t *memTx) put(k kind, id string, v any) {
	t.mustWrite()
	b, err := json.Marshal(v)
	if err != nil {
		panic(storeError{err})
	}
	t.set(k.table, id, &memDoc{doc: b, index: k.index(v)})
}

func (t *memTx) del(k kind, ids ...string) {
	t.mustWrite()
	for _, id := range ids {
		t.set(k.table, id, nil)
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
