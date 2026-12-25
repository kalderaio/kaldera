package gas

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"sync"
	"time"
)

// A kind is one collection of whole documents; cols are copies of fields it is found by. Kinds with a time keep
// sort_at (the time and the id) to be listed newest first and by a time range.
type kind struct {
	table string
	cols  []string
	timed bool
	index func(v any) map[string]string
}

func sortAt(t time.Time, id string) string { return stamp(t) + " " + id }

var (
	kInstruments = kind{table: "gas_instruments", cols: []string{"volcano_id"}, index: func(v any) map[string]string {
		return map[string]string{"volcano_id": v.(*Instrument).VolcanoID}
	}}
	kScans = kind{table: "gas_scans", cols: []string{"volcano_id", "instrument_id"}, timed: true, index: func(v any) map[string]string {
		x := v.(*Scan)
		return map[string]string{"volcano_id": x.VolcanoID, "instrument_id": x.InstrumentID, "sort_at": sortAt(x.StartedAt, x.ID)}
	}}
	kProfiles  = kind{table: "gas_scan_profiles", index: func(any) map[string]string { return nil }}
	kTraverses = kind{table: "gas_traverses", cols: []string{"volcano_id"}, timed: true, index: func(v any) map[string]string {
		x := v.(*Traverse)
		return map[string]string{"volcano_id": x.VolcanoID, "sort_at": sortAt(x.StartedAt, x.ID)}
	}}
	kReadings = kind{table: "gas_readings", cols: []string{"volcano_id", "instrument_id"}, timed: true, index: func(v any) map[string]string {
		x := v.(*Reading)
		return map[string]string{"volcano_id": x.VolcanoID, "instrument_id": x.InstrumentID, "sort_at": sortAt(x.At, x.ID)}
	}}
	kFumaroles = kind{table: "gas_fumaroles", cols: []string{"volcano_id"}, index: func(v any) map[string]string {
		return map[string]string{"volcano_id": v.(*Fumarole).VolcanoID}
	}}
	kCampaigns = kind{table: "gas_campaigns", cols: []string{"volcano_id"}, timed: true, index: func(v any) map[string]string {
		x := v.(*Campaign)
		return map[string]string{"volcano_id": x.VolcanoID, "sort_at": x.StartedOn + " " + x.ID}
	}}
	kSamples = kind{table: "gas_samples", cols: []string{"campaign_id", "fumarole_id"}, timed: true, index: func(v any) map[string]string {
		x := v.(*Sample)
		return map[string]string{"campaign_id": x.CampaignID, "fumarole_id": x.FumaroleID, "sort_at": sortAt(x.CollectedAt, x.ID)}
	}}
	kThresholds = kind{table: "gas_thresholds", index: func(any) map[string]string { return nil }}
	kAlarms     = kind{table: "gas_alarms", cols: []string{"volcano_id"}, timed: true, index: func(v any) map[string]string {
		x := v.(*AlarmRecord)
		return map[string]string{"volcano_id": x.VolcanoID, "sort_at": sortAt(x.Since, x.ID)}
	}}
)

var allKinds = []kind{kInstruments, kScans, kProfiles, kTraverses, kReadings, kFumaroles, kCampaigns, kSamples, kThresholds, kAlarms}

func stamp(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05.000000Z") }

// filter picks documents: eq on the kind's columns, and for timed kinds sort_at in [from, to) and at most limit
// (newest first; 0 is no limit).
type filter struct {
	eq       map[string]string
	from, to string
	limit    int
}

func eq(kv ...string) filter {
	f := filter{eq: map[string]string{}}
	for i := 0; i+1 < len(kv); i += 2 {
		if kv[i+1] != "" {
			f.eq[kv[i]] = kv[i+1]
		}
	}
	return f
}

func (f filter) between(from, to time.Time) filter {
	f.from, f.to = stamp(from), stamp(to)
	return f
}

func (f filter) top(n int) filter {
	f.limit = n
	return f
}

// tx is one transaction. Its methods panic with a storeError when storage fails.
type tx interface {
	get(k kind, id string, out any) bool
	list(k kind, f filter, out any)
	put(k kind, id string, v any)
	del(k kind, ids ...string)
}

// Store runs transactions. Writes are serialised among the replicas (an advisory lock in PostgreSQL), which also
// keeps the alarm evaluation from running twice at once.
type Store interface {
	Read(ctx context.Context, fn func(tx) error) error
	Write(ctx context.Context, fn func(tx) error) error
	Ping(ctx context.Context) error
}

type storeError struct{ err error }

func (e storeError) Error() string { return "gas: storage: " + e.err.Error() }

func mustUnmarshal(b []byte, out any) {
	if err := json.Unmarshal(b, out); err != nil {
		panic(storeError{fmt.Errorf("decode: %w", err)})
	}
}

// MemoryStore keeps everything in memory, for tests and running without a database.
type MemoryStore struct {
	mu   sync.RWMutex
	data map[string]map[string]memDoc
}

type memDoc struct {
	id    string
	doc   []byte
	index map[string]string
}

func NewMemoryStore() *MemoryStore { return &MemoryStore{data: map[string]map[string]memDoc{}} }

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

func (t *memTx) get(k kind, id string, out any) bool {
	d, ok := t.m.data[k.table][id]
	if !ok {
		return false
	}
	mustUnmarshal(d.doc, out)
	return true
}

func (t *memTx) list(k kind, f filter, out any) {
	var docs []memDoc
	for _, d := range t.m.data[k.table] {
		ok := true
		for c, v := range f.eq {
			if d.index[c] != v {
				ok = false
			}
		}
		if k.timed && f.from != "" && (d.index["sort_at"] < f.from || d.index["sort_at"] >= f.to) {
			ok = false
		}
		if ok {
			docs = append(docs, d)
		}
	}
	sort.Slice(docs, func(i, j int) bool {
		if k.timed {
			return docs[i].index["sort_at"] > docs[j].index["sort_at"]
		}
		return docs[i].id < docs[j].id
	})
	if f.limit > 0 && len(docs) > f.limit {
		docs = docs[:f.limit]
	}
	raw := make([]json.RawMessage, len(docs))
	for i, d := range docs {
		raw[i] = d.doc
	}
	b, _ := json.Marshal(raw)
	mustUnmarshal(b, out)
}

func (t *memTx) set(table, id string, d *memDoc) {
	if !t.write {
		panic(storeError{errors.New("write in a read transaction")})
	}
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
	b, err := json.Marshal(v)
	if err != nil {
		panic(storeError{err})
	}
	t.set(k.table, id, &memDoc{id: id, doc: b, index: k.index(v)})
}

func (t *memTx) del(k kind, ids ...string) {
	for _, id := range ids {
		t.set(k.table, id, nil)
	}
}
