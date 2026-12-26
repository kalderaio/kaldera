package obslog

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"sort"
	"sync"
	"time"
)

// A kind is one collection: its table and the columns a stored document is found by. Every collection keeps whole
// documents; the columns are copies of fields, for lookups and order.
type kind struct {
	table string
	cols  []string
	// order, when set, is the column a list is sorted by, newest first.
	order string
	index func(v any) map[string]string
	// frozen tells whether a stored row may no longer be changed or deleted. The database enforces the same with
	// triggers; the memory store mirrors it so tests see the same refusal.
	frozen func(index map[string]string) bool
}

func str(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

var (
	kPosts = kind{table: "obslog_posts", cols: []string{"volcano"}, index: func(v any) map[string]string {
		return map[string]string{"volcano": v.(*Post).Volcano}
	}}
	kShifts = kind{table: "obslog_shifts", cols: []string{"post_id", "volcano", "status", "sort_at"}, order: "sort_at",
		index: func(v any) map[string]string {
			s := v.(*Shift)
			return map[string]string{"post_id": s.PostID, "volcano": s.Volcano, "status": s.Status, "sort_at": stamp(s.Start) + " " + s.ID}
		},
		frozen: func(idx map[string]string) bool { return idx["status"] == "signed" }}
	kEntries = kind{table: "obslog_entries", cols: []string{"post_id", "shift_id", "volcano", "signed", "sort_at"}, order: "sort_at",
		index: func(v any) map[string]string {
			e := v.(*Entry)
			return map[string]string{"post_id": e.PostID, "shift_id": e.ShiftID, "volcano": e.Volcano, "signed": boolText(e.Signed), "sort_at": stamp(e.ObservedAt) + " " + e.ID}
		},
		frozen: func(idx map[string]string) bool { return idx["signed"] == "true" }}
	kReports = kind{table: "obslog_reports", cols: []string{"volcano", "kind", "status", "period_key", "corrects", "sort_at"}, order: "sort_at",
		index: func(v any) map[string]string {
			r := v.(*Report)
			return map[string]string{"volcano": r.Volcano, "kind": r.Kind, "status": r.Status, "period_key": periodKey(r), "corrects": str(r.Corrects),
				"sort_at": fmt.Sprintf("%s %04d %s", stamp(r.PeriodStart), r.Version, r.ID)}
		},
		frozen: func(idx map[string]string) bool { return idx["status"] == "signed" }}
	kHistory = kind{table: "obslog_report_history", cols: []string{"report_id", "sort_at"}, order: "sort_at", index: func(v any) map[string]string {
		h := v.(*historyDoc)
		return map[string]string{"report_id": h.ReportID, "sort_at": fmt.Sprintf("%s %019d", stamp(h.At), h.Seq)}
	}, frozen: func(map[string]string) bool { return true }}
	kPublications = kind{table: "obslog_publications", index: func(any) map[string]string { return nil }}
	kSettings     = kind{table: "obslog_settings", index: func(any) map[string]string { return nil }}
	kTemplates    = kind{table: "obslog_report_templates", index: func(any) map[string]string { return nil }}
	kBoards       = kind{table: "obslog_boards", cols: []string{"volcano", "kind", "sort_at"}, order: "sort_at", index: boardIndex}
	kPictures     = kind{table: "obslog_report_pictures", index: func(any) map[string]string { return nil }, frozen: func(map[string]string) bool { return true }}
)

func boolText(b bool) string {
	if b {
		return "true"
	}
	return ""
}

// periodKey makes the first version of a report unique per volcano, kind and period; corrections share the period.
func periodKey(r *Report) string {
	if r.Corrects != nil {
		return ""
	}
	return r.Volcano + "|" + r.Kind + "|" + stamp(r.PeriodStart)
}

// stamp is a time that sorts as text.
func stamp(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05.000000Z") }

// query selects documents: where holds column values that must match; before (on the kind's order column) and
// limit page through newest first.
type query struct {
	where  map[string]string
	before string
	limit  int
}

// tx is one transaction. Its methods panic with a storeError when storage fails, which the request handler turns
// into a 500 after the transaction is rolled back.
type tx interface {
	get(k kind, id string, out any) bool
	list(k kind, q query, out any)
	put(k kind, id string, v any)
	del(k kind, ids ...string)
}

// Store runs transactions. Writes are serialised: a shift's signature and a report's version chain span many
// documents, and the volume of changes is small.
type Store interface {
	Read(ctx context.Context, fn func(tx) error) error
	Write(ctx context.Context, fn func(tx) error) error
	Ping(ctx context.Context) error
}

type storeError struct{ err error }

func (e storeError) Error() string { return "obslog: storage: " + e.err.Error() }

func (e storeError) Unwrap() error { return e.err }

// MemoryStore keeps everything in memory, for tests and for running without a database.
type MemoryStore struct {
	mu   sync.RWMutex
	data map[string]map[string]memDoc
}

type memDoc struct {
	doc   []byte
	index map[string]string
}

func NewMemoryStore() *MemoryStore { return &MemoryStore{data: map[string]map[string]memDoc{}} }

func (m *MemoryStore) Ping(context.Context) error { return nil }

func (m *MemoryStore) Read(_ context.Context, fn func(tx) error) error {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return fn(&memTx{base: m.data})
}

func (m *MemoryStore) Write(_ context.Context, fn func(tx) error) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	t := &memTx{base: m.data, changes: map[string]map[string]*memDoc{}}
	if err := fn(t); err != nil {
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

// memTx reads through its own uncommitted changes (nil marks a deletion) to the committed data.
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

func (t *memTx) get(k kind, id string, out any) bool {
	d, ok := t.lookup(k.table, id)
	if !ok {
		return false
	}
	mustUnmarshal(d.doc, out)
	return true
}

func (t *memTx) list(k kind, q query, out any) {
	ids := map[string]bool{}
	for id := range t.base[k.table] {
		ids[id] = true
	}
	for id := range t.changes[k.table] {
		ids[id] = true
	}
	var docs []memDoc
	for id := range ids {
		d, ok := t.lookup(k.table, id)
		if !ok || !matchIndex(d.index, q.where) || (q.before != "" && d.index[k.order] >= q.before) {
			continue
		}
		docs = append(docs, d)
	}
	sort.Slice(docs, func(i, j int) bool {
		if k.order != "" {
			return docs[i].index[k.order] > docs[j].index[k.order]
		}
		return string(docs[i].doc) < string(docs[j].doc)
	})
	if q.limit > 0 && len(docs) > q.limit {
		docs = docs[:q.limit]
	}
	raw := make([]json.RawMessage, len(docs))
	for i, d := range docs {
		raw[i] = d.doc
	}
	b, _ := json.Marshal(raw)
	mustUnmarshal(b, out)
}

func matchIndex(have, want map[string]string) bool {
	for k, v := range want {
		if have[k] != v {
			return false
		}
	}
	return true
}

func (t *memTx) put(k kind, id string, v any) {
	if t.changes == nil {
		panic(storeError{errors.New("write in a read transaction")})
	}
	b, err := json.Marshal(v)
	if err != nil {
		panic(storeError{err})
	}
	t.guard(k, id)
	if t.changes[k.table] == nil {
		t.changes[k.table] = map[string]*memDoc{}
	}
	t.changes[k.table][id] = &memDoc{doc: b, index: k.index(v)}
}

func (t *memTx) del(k kind, ids ...string) {
	if t.changes == nil {
		panic(storeError{errors.New("write in a read transaction")})
	}
	if t.changes[k.table] == nil {
		t.changes[k.table] = map[string]*memDoc{}
	}
	for _, id := range ids {
		t.guard(k, id)
		t.changes[k.table][id] = nil
	}
}

func mustUnmarshal(b []byte, out any) {
	if err := json.Unmarshal(b, out); err != nil {
		panic(storeError{fmt.Errorf("decode: %w", err)})
	}
}

var errFrozen = errors.New("the row is immutable")

func (t *memTx) guard(k kind, id string) {
	if k.frozen == nil {
		return
	}
	if d, ok := t.lookup(k.table, id); ok && k.frozen(d.index) {
		panic(storeError{fmt.Errorf("%s %s: %w", k.table, id, errFrozen)})
	}
}

// Typed access over a transaction.

func getPost(t tx, id string) (*Post, bool) {
	var x Post
	if id == "" || !t.get(kPosts, id, &x) {
		return nil, false
	}
	return &x, true
}

func allPosts(t tx, volcano string) []*Post {
	var out []*Post
	where := map[string]string{}
	if volcano != "" {
		where["volcano"] = volcano
	}
	t.list(kPosts, query{where: where}, &out)
	sort.SliceStable(out, func(i, j int) bool { return out[i].DisplayName < out[j].DisplayName })
	return out
}

func getShift(t tx, id string) (*Shift, bool) {
	var x Shift
	if id == "" || !t.get(kShifts, id, &x) {
		return nil, false
	}
	return &x, true
}

func shiftsWhere(t tx, where map[string]string, limit int) []*Shift {
	var out []*Shift
	t.list(kShifts, query{where: where, limit: limit}, &out)
	return out
}

func getEntry(t tx, id string) (*Entry, bool) {
	var x Entry
	if id == "" || !t.get(kEntries, id, &x) {
		return nil, false
	}
	return &x, true
}

func entriesWhere(t tx, where map[string]string, before string, limit int) []*Entry {
	var out []*Entry
	t.list(kEntries, query{where: where, before: before, limit: limit}, &out)
	return out
}

func getReport(t tx, id string) (*Report, bool) {
	var x Report
	if id == "" || !t.get(kReports, id, &x) {
		return nil, false
	}
	return &x, true
}

func reportsWhere(t tx, where map[string]string) []*Report {
	var out []*Report
	t.list(kReports, query{where: where}, &out)
	return out
}

func historyOf(t tx, reportID string) []HistoryEntry {
	var docs []historyDoc
	t.list(kHistory, query{where: map[string]string{"report_id": reportID}}, &docs)
	slices.Reverse(docs)
	out := make([]HistoryEntry, len(docs))
	for i, d := range docs {
		out[i] = HistoryEntry{At: d.At, By: d.By, Action: d.Action, Comment: d.Comment}
	}
	return out
}

func getPublication(t tx, reportID string) (*Publication, bool) {
	var x Publication
	if !t.get(kPublications, reportID, &x) {
		return nil, false
	}
	return &x, true
}

func getSettings(t tx) *Settings {
	s := defaultSettings()
	t.get(kSettings, "settings", s)
	if s.BroadcastGroups == nil {
		s.BroadcastGroups = []string{}
	}
	return s
}
