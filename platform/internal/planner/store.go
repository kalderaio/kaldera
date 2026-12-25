package planner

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
}

var (
	kTasks = kind{table: "planner_tasks", cols: []string{"plan_id", "schedule_id", "parent_id", "status"}, index: func(v any) map[string]string {
		t := v.(*Task)
		return map[string]string{"plan_id": t.PlanID, "schedule_id": t.ScheduleID, "parent_id": t.ParentID, "status": t.Status}
	}}
	kPlans = kind{table: "planner_plans", cols: []string{"status"}, index: func(v any) map[string]string {
		return map[string]string{"status": v.(*Plan).Status}
	}}
	kSchedules = kind{table: "planner_schedules", cols: []string{"site_id"}, index: func(v any) map[string]string {
		return map[string]string{"site_id": v.(*Schedule).SiteID}
	}}
	kPeople = kind{table: "planner_people", index: func(any) map[string]string { return nil }}
	kViews  = kind{table: "planner_views", cols: []string{"owner"}, index: func(v any) map[string]string {
		return map[string]string{"owner": v.(*View).Owner}
	}}
	kNotifications = kind{table: "planner_notifications", cols: []string{"recipient", "sort_at"}, order: "sort_at", index: func(v any) map[string]string {
		n := v.(*Notification)
		return map[string]string{"recipient": n.To, "sort_at": stamp(n.At) + " " + n.ID}
	}}
	kDocs = kind{table: "planner_docs", cols: []string{"plan_id"}, index: func(v any) map[string]string {
		return map[string]string{"plan_id": v.(*Doc).PlanID}
	}}
	kTaskTemplates = kind{table: "planner_task_templates", index: func(any) map[string]string { return nil }}
	kFeed          = kind{table: "planner_feed", cols: []string{"plan_id", "sort_at"}, order: "sort_at", index: func(v any) map[string]string {
		e := v.(*FeedEntry)
		return map[string]string{"plan_id": e.PlanID, "sort_at": feedKey(e)}
	}}
)

func feedKey(e *FeedEntry) string { return stamp(e.At) + " " + e.ID }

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

// Store runs transactions. Writes are serialised: the planner's rules span many documents (a dependency cycle, a
// schedule's open task), and the volume of changes is small.
type Store interface {
	Read(ctx context.Context, fn func(tx) error) error
	Write(ctx context.Context, fn func(tx) error) error
	Ping(ctx context.Context) error
}

type storeError struct{ err error }

func (e storeError) Error() string { return "planner: storage: " + e.err.Error() }

var errNotFound = errors.New("not found")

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
		t.changes[k.table][id] = nil
	}
}

func mustUnmarshal(b []byte, out any) {
	if err := json.Unmarshal(b, out); err != nil {
		panic(storeError{fmt.Errorf("decode: %w", err)})
	}
}

// Typed access over a transaction.

func getTask(t tx, id string) (*Task, bool) {
	var x Task
	if id == "" || !t.get(kTasks, id, &x) {
		return nil, false
	}
	return &x, true
}

func allTasks(t tx, where map[string]string) []*Task {
	var out []*Task
	t.list(kTasks, query{where: where}, &out)
	slices.SortFunc(out, func(a, b *Task) int { return a.CreatedAt.Compare(b.CreatedAt) })
	return out
}

func putTask(t tx, x *Task) { t.put(kTasks, x.ID, x) }

func getPlan(t tx, id string) (*Plan, bool) {
	var x Plan
	if id == "" || !t.get(kPlans, id, &x) {
		return nil, false
	}
	return &x, true
}

func allPlans(t tx) []*Plan {
	var out []*Plan
	t.list(kPlans, query{}, &out)
	slices.SortFunc(out, func(a, b *Plan) int { return a.CreatedAt.Compare(b.CreatedAt) })
	return out
}

func putPlan(t tx, x *Plan) {
	x.Progress = nil
	t.put(kPlans, x.ID, x)
}

func getSchedule(t tx, id string) (*Schedule, bool) {
	var x Schedule
	if id == "" || !t.get(kSchedules, id, &x) {
		return nil, false
	}
	return &x, true
}

func allSchedules(t tx) []*Schedule {
	var out []*Schedule
	t.list(kSchedules, query{}, &out)
	slices.SortFunc(out, func(a, b *Schedule) int { return a.CreatedAt.Compare(b.CreatedAt) })
	return out
}

func putSchedule(t tx, x *Schedule) {
	x.NextDue, x.State = nil, ""
	t.put(kSchedules, x.ID, x)
}

func getPerson(t tx, email string) (*Person, bool) {
	var x Person
	if email == "" || !t.get(kPeople, email, &x) {
		return nil, false
	}
	return &x, true
}

func allPeople(t tx) []*Person {
	var out []*Person
	t.list(kPeople, query{}, &out)
	slices.SortFunc(out, func(a, b *Person) int { return compareText(a.DisplayName, b.DisplayName) })
	return out
}

func compareText(a, b string) int {
	switch {
	case a < b:
		return -1
	case a > b:
		return 1
	}
	return 0
}

func getDoc(t tx, id string) (*Doc, bool) {
	var x Doc
	if id == "" || !t.get(kDocs, id, &x) {
		return nil, false
	}
	return &x, true
}
