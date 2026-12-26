package docstore

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"sync"
)

// Memory is a Store that keeps everything in memory.
type Memory struct {
	mu   sync.RWMutex
	data map[string]map[string]memDoc
}

type memDoc struct {
	id   string
	doc  []byte
	cols map[string]string
}

func NewMemory() *Memory { return &Memory{data: map[string]map[string]memDoc{}} }

func (m *Memory) Ping(context.Context) error { return nil }

func (m *Memory) Read(_ context.Context, fn func(Tx) error) error {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return call(fn, &memTx{base: m.data})
}

// Write keeps the changes aside until fn returns, so an error or a panic leaves nothing behind.
func (m *Memory) Write(_ context.Context, fn func(Tx) error) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	t := &memTx{base: m.data, changes: map[string]map[string]*memDoc{}}
	if err := call(fn, t); err != nil {
		return err
	}
	for table, docs := range t.changes {
		if m.data[table] == nil {
			m.data[table] = map[string]memDoc{}
		}
		for id, d := range docs {
			if d == nil {
				delete(m.data[table], id)
			} else {
				m.data[table][id] = *d
			}
		}
	}
	return nil
}

// memTx reads through its own changes (nil marks a deletion) to the committed data. A read has no changes map.
type memTx struct {
	base    map[string]map[string]memDoc
	changes map[string]map[string]*memDoc
}

func (t *memTx) lookup(table, id string) (memDoc, bool) {
	if c, ok := t.changes[table][id]; ok {
		if c == nil {
			return memDoc{}, false
		}
		return *c, true
	}
	d, ok := t.base[table][id]
	return d, ok
}

func (t *memTx) Get(k Kind, id string, out any) bool {
	d, ok := t.lookup(k.Table, id)
	if ok {
		decode(d.doc, out)
	}
	return ok
}

func (t *memTx) List(k Kind, q Query, out any) {
	var found []memDoc
	keep := func(d memDoc) {
		if matches(k, q, d.cols) {
			found = append(found, d)
		}
	}
	for id, d := range t.base[k.Table] {
		if _, changed := t.changes[k.Table][id]; !changed {
			keep(d)
		}
	}
	for _, d := range t.changes[k.Table] {
		if d != nil {
			keep(*d)
		}
	}
	slices.SortFunc(found, func(a, b memDoc) int {
		switch {
		case q.Due != nil:
			return cmp.Or(cmp.Compare(a.cols[q.Due.Col], b.cols[q.Due.Col]), cmp.Compare(a.cols[k.Order], b.cols[k.Order]), cmp.Compare(a.id, b.id))
		case k.Order != "":
			return cmp.Or(cmp.Compare(b.cols[k.Order], a.cols[k.Order]), cmp.Compare(a.id, b.id))
		}
		return cmp.Compare(a.id, b.id)
	})
	if q.Limit > 0 && len(found) > q.Limit {
		found = found[:q.Limit]
	}
	docs := make([]json.RawMessage, len(found))
	for i, d := range found {
		docs[i] = d.doc
	}
	decodeList(docs, out)
}

func matches(k Kind, q Query, cols map[string]string) bool {
	for c, v := range q.Where {
		if cols[c] != v {
			return false
		}
	}
	at := cols[k.Order]
	if k.Order != "" && ((q.Before != "" && at >= q.Before) || (q.From != "" && at < q.From) || (q.To != "" && at >= q.To)) {
		return false
	}
	return q.Due == nil || (cols[q.Due.Col] != "" && cols[q.Due.Col] <= q.Due.By)
}

func (t *memTx) Put(k Kind, id string, v any) {
	b, err := json.Marshal(v)
	Fail(err)
	t.set(k, id, &memDoc{id: id, doc: b, cols: k.index(v)})
}

func (t *memTx) Del(k Kind, ids ...string) {
	for _, id := range ids {
		t.set(k, id, nil)
	}
}

func (t *memTx) set(k Kind, id string, d *memDoc) {
	if t.changes == nil {
		Fail(errors.New("write in a read transaction"))
	}
	if k.Frozen != nil {
		if old, ok := t.lookup(k.Table, id); ok && k.Frozen(old.cols) {
			Fail(fmt.Errorf("%s %s: %w", k.Table, id, ErrFrozen))
		}
	}
	if t.changes[k.Table] == nil {
		t.changes[k.Table] = map[string]*memDoc{}
	}
	t.changes[k.Table][id] = d
}
